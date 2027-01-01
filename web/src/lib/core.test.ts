import { describe, expect, test } from "vite-plus/test";
import { createCollection, createLiveQueryCollection, eq, localOnlyCollectionOptions } from "@tanstack/db";
import {
  CLOCK_TICK_MS,
  OPEN_ANOMALIES_LIMIT,
  computeStaleSourceKey,
  isHeartbeatOnlyIngest,
  isOpenAnomaliesTruncated,
  sortSourceKeys,
  type SourceKeyedRecord,
} from "../db/fleetStore";
import { domainForCategory, domainForKind, severityRank } from "./domains";
import { computeJsonDiff, formatBytes, formatDuration } from "./format";
import { SseStreamParser } from "./sse";
import type { HealthResponse, SseDeltaEvent } from "./types";

describe("SseStreamParser", () => {
  test("parses multi-chunk frames, CRLF endings, comments, and event IDs", () => {
    const parser = new SseStreamParser();
    const f1 = parser.feed(": keepalive\r\nevent: hello\r\nid: 41\r\ndata: {\"seq\":41");
    expect(f1).toEqual([]);
    const f2 = parser.feed("}\r\n\r\nevent: fleet_delta\nid: 42\ndata: line1\ndata: line2\n\n");
    expect(f2).toEqual([
      { event: "hello", id: "41", data: "{\"seq\":41}" },
      { event: "fleet_delta", id: "42", data: "line1\nline2" },
    ]);
  });
});

describe("computeJsonDiff", () => {
  test("identifies initial snapshots and field-level added/changed/removed entries", () => {
    expect(computeJsonDiff("", "{\"a\":1}").initial).toBe(true);
    const diff = computeJsonDiff(
      JSON.stringify({ status: "running", cpu: 12, extra: true }),
      JSON.stringify({ status: "failed", cpu: 12, exit_code: 1 }),
    );
    expect(diff.initial).toBe(false);
    expect(diff.entries).toEqual([
      { op: "added", path: "exit_code", after: 1 },
      { op: "removed", path: "extra", before: true },
      { op: "changed", path: "status", before: "running", after: "failed" },
    ]);
  });
});

describe("domains and formatting", () => {
  test("maps collector kinds and categories to operational domains", () => {
    expect(domainForCategory("security")).toBe("security");
    expect(domainForCategory("hardware")).toBe("host");
    expect(domainForKind("security_advisory")).toBe("security");
    expect(domainForKind("backup_status")).toBe("storage");
    expect(domainForKind("budget_ai_quota")).toBe("budget");
    expect(severityRank("critical")).toBeGreaterThan(severityRank("warn"));
    expect(formatBytes(1536)).toBe("1.5 KiB");
    expect(formatDuration(3600)).toBe("1h");
  });
});

describe("TanStack DB reactive collections", () => {
  test("updates live differential-dataflow views synchronously on mutations", async () => {
    const col = createCollection(
      localOnlyCollectionOptions<{ id: number; state: string; host: string }>({
        id: "test-anoms",
        getKey: (a) => a.id,
      }),
    );
    col.insert({ id: 1, state: "active", host: "node-a" });
    col.insert({ id: 2, state: "acked", host: "node-b" });

    const active = createLiveQueryCollection((q) =>
      q.from({ a: col }).where(({ a }) => eq(a.state, "active")),
    );
    await active.preload();
    expect(active.toArray.map((r) => r.id)).toEqual([1]);

    col.update(1, (draft) => {
      draft.state = "acked";
    });
    expect(active.toArray.length).toBe(0);
  });
});

describe("fleetStore SSE heartbeat classification & idle clock", () => {
  const baseHealth: HealthResponse = {
    ok: true,
    version: "0.3.0",
    sources_count: 4,
    entities_count: 20,
    active_anomalies: 3,
    critical_anomalies: 1,
  };

  const baseDelta: SseDeltaEvent = {
    seq: 10,
    kind: "ingest",
    host: "node-a",
    source_id: "host@node-a",
    transitions: 0,
    active_anomalies: 3,
    critical_anomalies: 1,
    sources_count: 4,
    entities_count: 20,
    ts: 1700000100,
  };

  test("identifies pure heartbeat ingests with unchanged counts and known source", () => {
    expect(isHeartbeatOnlyIngest(baseDelta, baseHealth, true, 3, false)).toBe(true);
    expect(CLOCK_TICK_MS).toBeGreaterThanOrEqual(5_000);
  });

  test("requires full refresh when loaded active anomalies diverge from SSE event count", () => {
    expect(isHeartbeatOnlyIngest(baseDelta, baseHealth, true, 2, false)).toBe(false);
    // When legitimately truncated at the open-anomalies page limit, allow heartbeat fast-path.
    expect(isHeartbeatOnlyIngest(baseDelta, baseHealth, true, 2, true)).toBe(true);
  });

  test("only flags open-anomalies truncation when active rows themselves hit the fetch cap", () => {
    expect(isOpenAnomaliesTruncated(54, 54, 55, OPEN_ANOMALIES_LIMIT)).toBe(false);
    expect(isOpenAnomaliesTruncated(1000, 50, 51, OPEN_ANOMALIES_LIMIT)).toBe(false);
    expect(isOpenAnomaliesTruncated(1000, 1000, 1000, OPEN_ANOMALIES_LIMIT)).toBe(false);
    expect(isOpenAnomaliesTruncated(1000, 1000, 1001, OPEN_ANOMALIES_LIMIT)).toBe(true);
  });

  test("requires full refresh when transitions, counts, kind, or source membership change", () => {
    expect(isHeartbeatOnlyIngest({ ...baseDelta, transitions: 1 }, baseHealth, true)).toBe(false);
    expect(isHeartbeatOnlyIngest({ ...baseDelta, active_anomalies: 4 }, baseHealth, true)).toBe(false);
    expect(isHeartbeatOnlyIngest({ ...baseDelta, critical_anomalies: 0 }, baseHealth, true)).toBe(false);
    expect(isHeartbeatOnlyIngest({ ...baseDelta, sources_count: 5 }, baseHealth, true)).toBe(false);
    expect(isHeartbeatOnlyIngest({ ...baseDelta, entities_count: 21 }, baseHealth, true)).toBe(false);
    expect(isHeartbeatOnlyIngest({ ...baseDelta, kind: "tick" }, baseHealth, true)).toBe(false);
    expect(isHeartbeatOnlyIngest({ ...baseDelta, kind: "anomaly_mutated" }, baseHealth, true)).toBe(false);
    expect(isHeartbeatOnlyIngest(baseDelta, baseHealth, false)).toBe(false);
    expect(isHeartbeatOnlyIngest(baseDelta, null, true)).toBe(false);
  });

  test("stale-key gating stays constant across idle ticks and promotes stale sources when thresholds cross", () => {
    const sources: SourceKeyedRecord[] = [
      {
        _pk: "node-a::s1",
        host: "node-a",
        source_id: "s1",
        expected_interval_secs: 60,
        last_seen_at: 995,
        last_status: "ok",
        meta_json: "{}",
      },
      {
        _pk: "node-b::s2",
        host: "node-b",
        source_id: "s2",
        expected_interval_secs: 60,
        last_seen_at: 990,
        last_status: "ok",
        meta_json: "{}",
      },
    ];

    const keyAt1000 = computeStaleSourceKey(sources, 1000);
    const keyAt1005 = computeStaleSourceKey(sources, 1005);
    const keyAt1080 = computeStaleSourceKey(sources, 1080);
    expect(keyAt1000).toBe("");
    expect(keyAt1005).toBe(keyAt1000);
    expect(keyAt1080).toBe(keyAt1000);
    expect(sortSourceKeys(sources, keyAt1000)).toEqual(["node-a::s1", "node-b::s2"]);

    // Once node-b::s2 crosses 990 + 60 + 30 = 1080, stale key changes and s2 bubbles first.
    const keyAt1081 = computeStaleSourceKey(sources, 1081);
    expect(keyAt1081).toBe("node-b::s2");
    expect(sortSourceKeys(sources, keyAt1081)).toEqual(["node-b::s2", "node-a::s1"]);
  });
});
