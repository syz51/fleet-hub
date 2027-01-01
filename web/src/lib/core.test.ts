import { describe, expect, test } from "vite-plus/test";
import { createCollection, createLiveQueryCollection, eq, localOnlyCollectionOptions } from "@tanstack/db";
import { domainForCategory, domainForKind, severityRank } from "./domains";
import { computeJsonDiff, formatBytes, formatDuration } from "./format";
import { SseStreamParser } from "./sse";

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
