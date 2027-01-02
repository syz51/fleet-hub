import { describe, expect, test } from "vite-plus/test";
import { createCollection, createLiveQueryCollection, eq, localOnlyCollectionOptions } from "@tanstack/db";
import {
  CLOCK_TICK_MS,
  DEFAULT_STALE_GRACE_SECS,
  OPEN_ANOMALIES_LIMIT,
  computeStaleSourceKey,
  isHeartbeatOnlyIngest,
  isOpenAnomaliesTruncated,
  isSourceStale,
  resolveStaleGraceSecs,
  sortSourceKeys,
  type SourceKeyedRecord,
} from "../db/fleetStore";
import engineBloodSource from "../../../pkg/hub/src/engine.blood?raw";
import { FLEET_DOMAINS, domainForCategory, domainForKind, severityRank } from "./domains";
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
  test("maps every real Blood entity kind to its expected operational domain", () => {
    const expectedByDomain: Record<string, readonly string[]> = {
      host: [
        "host_resources",
        "thermal_health",
        "disk_smart",
        "btrfs_health",
        "clock_sync",
        "kernel_health",
        "cgroup_pressure",
        "block_scheduler",
        "docker_disk_usage",
        "journald_usage",
        "sqlite_state",
        "state_dir",
      ],
      services: [
        "service",
        "service_state",
        "vm_state",
        "schedule_run",
        "health_hook",
        "notification_health",
        "alert",
      ],
      storage: ["storage_pool", "backup_status", "postgres_health"],
      network: [
        "tailscale_status",
        "tailscale_peer",
        "link_quality",
        "http_probe",
        "dns_probe",
        "cloudflared_probe",
        "proxy_probe",
        "domain_expiry",
      ],
      security: [
        "security_advisory",
        "security_audit_summary",
        "container_image_drift",
        "os_updates",
        "security_logs",
        "firewall_drops",
        "homebrew_outdated",
        "macos_security_posture",
        "config_integrity",
        "github_security_alerts",
        "cert_expiry",
        "auth_probe",
        "secret_delivery",
      ],
      agents: [
        "profiler_finding",
        "repo_state",
        "ci_velocity",
        "deploy_target",
        "deploy_drift",
        "tool_version",
        "runner_parity_tools",
        "runner_parity_skills",
        "config_sync",
        "runner_parity_projects",
        "meta_process_compliance",
        "terraform_drift",
        "agent_board_board",
        "agent_board_health",
        "agent_board_run",
        "agent_board_ask",
        "agent_board_lease",
        "agent_board_device",
        "agent_board_broken_blocker",
        "agent_board_watch_log",
        "agent_board_deploy_train",
      ],
      budget: [
        "token_burn",
        "ai_quota",
        "ci_quota",
        "cloud_budget",
        "cloud_spend",
        "static_expiry",
      ],
    };

    for (const [domain, kinds] of Object.entries(expectedByDomain)) {
      for (const kind of kinds) {
        expect(domainForKind(kind), `kind=${kind}`).toBe(domain);
      }
    }

    // Legacy/custom fallback names still resolve sensibly
    expect(domainForKind("budget_ai_quota")).toBe("budget");
    expect(severityRank("critical")).toBeGreaterThan(severityRank("warn"));
    expect(formatBytes(1536)).toBe("1.5 KiB");
    expect(formatDuration(3600)).toBe("1h");
  });

  test("maps every emitted Blood anomaly category and maintains entity/anomaly domain parity", () => {
    const expectedCategoryDomain: Record<string, string> = {
      resource: "host",
      hardware: "host",
      stability: "host",
      outage: "services",
      schedule: "services",
      vm: "services",
      health: "services",
      alert: "services",
      storage: "storage",
      backup: "storage",
      database: "storage",
      network: "network",
      availability: "network",
      stale: "network",
      security: "security",
      agent: "agents",
      ci: "agents",
      hygiene: "agents",
      drift: "agents",
      deploy: "agents",
      parity: "agents",
      compliance: "agents",
      budget: "budget",
    };

    for (const [category, domain] of Object.entries(expectedCategoryDomain)) {
      expect(domainForCategory(category), `category=${category}`).toBe(domain);
    }

    // Primary entity -> emitted anomaly category parity pairs
    const parityPairs: ReadonlyArray<readonly [string, string]> = [
      ["host_resources", "resource"],
      ["host_resources", "hardware"],
      ["host_resources", "stability"],
      ["thermal_health", "hardware"],
      ["disk_smart", "hardware"],
      ["btrfs_health", "hardware"],
      ["btrfs_health", "resource"],
      ["clock_sync", "hardware"],
      ["kernel_health", "stability"],
      ["cgroup_pressure", "resource"],
      ["docker_disk_usage", "resource"],
      ["journald_usage", "resource"],
      ["sqlite_state", "resource"],
      ["state_dir", "resource"],
      ["service", "outage"],
      ["service_state", "outage"],
      ["vm_state", "vm"],
      ["schedule_run", "schedule"],
      ["health_hook", "health"],
      ["alert", "alert"],
      ["storage_pool", "storage"],
      ["backup_status", "backup"],
      ["postgres_health", "database"],
      ["tailscale_status", "network"],
      ["tailscale_peer", "network"],
      ["link_quality", "network"],
      ["http_probe", "availability"],
      ["dns_probe", "availability"],
      ["cloudflared_probe", "availability"],
      ["proxy_probe", "availability"],
      ["domain_expiry", "availability"],
      ["security_advisory", "security"],
      ["container_image_drift", "security"],
      ["os_updates", "security"],
      ["security_logs", "security"],
      ["firewall_drops", "security"],
      ["homebrew_outdated", "security"],
      ["macos_security_posture", "security"],
      ["config_integrity", "security"],
      ["github_security_alerts", "security"],
      ["cert_expiry", "security"],
      ["auth_probe", "security"],
      ["secret_delivery", "security"],
      ["profiler_finding", "agent"],
      ["repo_state", "ci"],
      ["repo_state", "hygiene"],
      ["ci_velocity", "ci"],
      ["deploy_target", "drift"],
      ["deploy_drift", "drift"],
      ["tool_version", "drift"],
      ["runner_parity_tools", "parity"],
      ["runner_parity_skills", "parity"],
      ["config_sync", "parity"],
      ["runner_parity_projects", "parity"],
      ["meta_process_compliance", "compliance"],
      ["terraform_drift", "drift"],
      ["agent_board_run", "agent"],
      ["agent_board_ask", "agent"],
      ["agent_board_lease", "agent"],
      ["agent_board_device", "agent"],
      ["agent_board_broken_blocker", "agent"],
      ["agent_board_watch_log", "agent"],
      ["agent_board_deploy_train", "deploy"],
      ["token_burn", "budget"],
      ["ai_quota", "budget"],
      ["ci_quota", "budget"],
      ["cloud_budget", "budget"],
      ["cloud_spend", "budget"],
      ["static_expiry", "budget"],
    ];

    for (const [kind, category] of parityPairs) {
      expect(domainForKind(kind), `parity kind=${kind} category=${category}`).toBe(
        domainForCategory(category),
      );
    }
  });

  test("stays in sync with every entity kind and anomaly category in pkg/hub/src/engine.blood", () => {
    const explicitKinds = new Set(FLEET_DOMAINS.flatMap((d) => d.kinds));
    const explicitCategories = new Set(FLEET_DOMAINS.flatMap((d) => d.categories));

    // Extract every kind matched in `pub fn evaluate_anomalies`
    const evalIdx = engineBloodSource.indexOf("pub fn evaluate_anomalies");
    expect(evalIdx).toBeGreaterThan(-1);
    const evalSection = engineBloodSource.slice(evalIdx);
    const matchedKinds = new Set<string>();
    for (const line of evalSection.split("\n")) {
      const arrowIdx = line.indexOf("=>");
      if (arrowIdx === -1) continue;
      const lhs = line.slice(0, arrowIdx);
      for (const m of lhs.matchAll(/"([a-z0-9_]+)"/g)) {
        matchedKinds.add(m[1]);
      }
    }
    expect(matchedKinds.size).toBeGreaterThan(50);

    const missingKinds = [...matchedKinds].filter((k) => !explicitKinds.has(k)).sort();
    expect(missingKinds).toEqual([]);

    // Extract every literal anomaly category emitted in engine.blood
    const emittedCategories = new Set<string>();
    for (const m of engineBloodSource.matchAll(/category:\s*"([a-z0-9_]+)"/g)) {
      emittedCategories.add(m[1]);
    }
    // Also cover helper defaults (`health` in eval_health_hook, `alert` in eval_external_alert,
    // and `security`/`budget` in static_expiry_category).
    emittedCategories.add("health");
    emittedCategories.add("alert");
    expect(emittedCategories.size).toBeGreaterThan(15);

    const missingCategories = [...emittedCategories]
      .filter((c) => !explicitCategories.has(c))
      .sort();
    expect(missingCategories).toEqual([]);

    // Ensure no duplicate kinds or categories across domains
    const allKinds = FLEET_DOMAINS.flatMap((d) => d.kinds);
    expect(new Set(allKinds).size).toBe(allKinds.length);
    const allCategories = FLEET_DOMAINS.flatMap((d) => d.categories);
    expect(new Set(allCategories).size).toBe(allCategories.length);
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

    // Configured stale_grace_secs=0 marks s2 stale at 990 + 60 + 1 = 1051 (and fresh at 1050).
    expect(computeStaleSourceKey(sources, 1050, 0)).toBe("");
    expect(computeStaleSourceKey(sources, 1051, 0)).toBe("node-b::s2");
    expect(isSourceStale(sources[1], 1050, 0)).toBe(false);
    expect(isSourceStale(sources[1], 1051, 0)).toBe(true);

    // Configured stale_grace_secs=120 keeps s2 fresh past 1081 and marks stale at 990 + 60 + 121 = 1171.
    expect(computeStaleSourceKey(sources, 1081, 120)).toBe("");
    expect(computeStaleSourceKey(sources, 1170, 120)).toBe("");
    expect(computeStaleSourceKey(sources, 1171, 120)).toBe("node-b::s2");
    expect(isSourceStale(sources[1], 1170, 120)).toBe(false);
    expect(isSourceStale(sources[1], 1171, 120)).toBe(true);
  });

  test("resolveStaleGraceSecs honors 0 and custom values, clamps bounds, and falls back to 30 on older hubs", () => {
    expect(resolveStaleGraceSecs(null)).toBe(DEFAULT_STALE_GRACE_SECS);
    expect(resolveStaleGraceSecs(undefined)).toBe(DEFAULT_STALE_GRACE_SECS);
    expect(resolveStaleGraceSecs(baseHealth)).toBe(DEFAULT_STALE_GRACE_SECS);
    expect(resolveStaleGraceSecs({ stale_grace_secs: 0 })).toBe(0);
    expect(resolveStaleGraceSecs({ stale_grace_secs: 120 })).toBe(120);
    expect(resolveStaleGraceSecs({ stale_grace_secs: -15 })).toBe(0);
    expect(resolveStaleGraceSecs({ stale_grace_secs: 999_999 })).toBe(86_400);
    expect(resolveStaleGraceSecs({ stale_grace_secs: Number.NaN })).toBe(DEFAULT_STALE_GRACE_SECS);
  });
});
