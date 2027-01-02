import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import {
  DIFFS_SERVER_PAGE_SIZE,
  ENTITIES_MAX_CLIENT_ROWS,
  ENTITIES_PAGE_SIZE,
  diffsCollection,
  ensureDiffsLoaded,
  ensureEntitiesLoaded,
  entitiesCollection,
  fleetStore,
  isEntitiesTruncated,
  loadMoreDiffs,
  refreshCore,
  updateSessionToken,
} from "./fleetStore";
import { fleetApi } from "../lib/api";
import { collectDiffHosts, collectDiffKinds } from "../routes/DiffsPage";
import type { EntityRecord, HealthResponse, TransitionRecord } from "../lib/types";

function makeEntity(index: number, overrides: Partial<EntityRecord> = {}): EntityRecord {
  const host = `node-${(index % 4) + 1}`;
  return {
    host,
    entity_key: `service:svc-${index}`,
    source_id: `services@${host}`,
    kind: "service",
    payload_json: `{"index":${index}}`,
    payload_hash: `hash-${index}`,
    first_seen_at: 1700000000 + index,
    last_seen_at: 1700000100 + index,
    updated_at: 1700000100 + index,
    ...overrides,
  };
}

function makeEntityPage(offset: number, count: number): EntityRecord[] {
  return Array.from({ length: count }, (_, i) => makeEntity(offset + i));
}

function makeHealth(entitiesCount: number): HealthResponse {
  return {
    ok: true,
    version: "0.3.0",
    sources_count: 4,
    entities_count: entitiesCount,
    active_anomalies: 0,
    critical_anomalies: 0,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("fleetApi.entities offset serialization", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("omits offset when unset and serializes non-negative integer offset when provided", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response("[]", {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    await fleetApi.entities();
    await fleetApi.entities({ limit: 1000, offset: 0 });
    await fleetApi.entities({ host: "node-a", kind: "service", limit: 1000, offset: 2000 });
    await fleetApi.entities({ limit: 500, offset: -25 });

    const urls = fetchMock.mock.calls.map((call) => String(call[0]));
    expect(urls).toEqual([
      "/v1/entities?limit=1000",
      "/v1/entities?limit=1000&offset=0",
      "/v1/entities?host=node-a&kind=service&limit=1000&offset=2000",
      "/v1/entities?limit=500&offset=0",
    ]);
  });
});

describe("isEntitiesTruncated", () => {
  test("distinguishes short terminal pages, exact cap matches, and true cap truncation", () => {
    expect(isEntitiesTruncated(450, false, 450)).toBe(false);
    expect(isEntitiesTruncated(2500, false, 2505)).toBe(false);
    expect(isEntitiesTruncated(ENTITIES_MAX_CLIENT_ROWS, true, ENTITIES_MAX_CLIENT_ROWS)).toBe(false);
    expect(isEntitiesTruncated(ENTITIES_MAX_CLIENT_ROWS, true, ENTITIES_MAX_CLIENT_ROWS + 1)).toBe(true);
    expect(isEntitiesTruncated(ENTITIES_MAX_CLIENT_ROWS, true, null)).toBe(true);
    expect(isEntitiesTruncated(ENTITIES_MAX_CLIENT_ROWS, true, undefined)).toBe(true);
  });
});

describe("ensureEntitiesLoaded pagination, truncation, and stale-request cancellation", () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    vi.spyOn(fleetApi, "healthz").mockResolvedValue(makeHealth(0));
    vi.spyOn(fleetApi, "anomalies").mockResolvedValue([]);
    vi.spyOn(fleetApi, "sources").mockResolvedValue([]);
    updateSessionToken("");
    await refreshCore();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("paginates 1000-row pages until a short page is returned and keeps entitiesTruncated false", async () => {
    const total = 2350;
    const entitiesSpy = vi.spyOn(fleetApi, "entities").mockImplementation(async (params) => {
      const offset = params?.offset ?? 0;
      const limit = params?.limit ?? ENTITIES_PAGE_SIZE;
      const remaining = Math.max(0, total - offset);
      return makeEntityPage(offset, Math.min(limit, remaining));
    });
    vi.spyOn(fleetApi, "healthz").mockResolvedValue(makeHealth(total));
    await refreshCore();

    await ensureEntitiesLoaded(true);

    expect(entitiesSpy.mock.calls.map(([p]) => ({ limit: p?.limit, offset: p?.offset }))).toEqual([
      { limit: 1000, offset: 0 },
      { limit: 1000, offset: 1000 },
      { limit: 1000, offset: 2000 },
    ]);
    expect(entitiesCollection.toArray.length).toBe(total);
    expect(fleetStore.entitiesLoaded()).toBe(true);
    expect(fleetStore.entitiesTruncated()).toBe(false);
  });

  test("stops cleanly on an empty page after an exact page-size multiple below the client cap", async () => {
    const total = 2000;
    const entitiesSpy = vi.spyOn(fleetApi, "entities").mockImplementation(async (params) => {
      const offset = params?.offset ?? 0;
      const limit = params?.limit ?? ENTITIES_PAGE_SIZE;
      const remaining = Math.max(0, total - offset);
      return makeEntityPage(offset, Math.min(limit, remaining));
    });
    vi.spyOn(fleetApi, "healthz").mockResolvedValue(makeHealth(total));
    await refreshCore();

    await ensureEntitiesLoaded(true);

    expect(entitiesSpy.mock.calls.map(([p]) => ({ limit: p?.limit, offset: p?.offset }))).toEqual([
      { limit: 1000, offset: 0 },
      { limit: 1000, offset: 1000 },
      { limit: 1000, offset: 2000 },
    ]);
    expect(entitiesCollection.toArray.length).toBe(total);
    expect(fleetStore.entitiesTruncated()).toBe(false);
  });

  test("deduplicates entities that shift across page boundaries during live ingestion", async () => {
    const page0 = makeEntityPage(0, ENTITIES_PAGE_SIZE);
    const shiftedDup = makeEntity(999, { updated_at: 1700999999, payload_json: '{"fresh":true}' });
    const page1 = [shiftedDup, ...makeEntityPage(1000, 10)];

    vi.spyOn(fleetApi, "entities").mockImplementation(async (params) => {
      if ((params?.offset ?? 0) === 0) return page0;
      return page1;
    });

    await ensureEntitiesLoaded(true);

    expect(entitiesCollection.toArray.length).toBe(1010);
    const row = entitiesCollection.get("node-4::services@node-4::service:svc-999");
    expect(row?.updated_at).toBe(1700999999);
    expect(row?.payload_json).toBe('{"fresh":true}');
    expect(fleetStore.entitiesTruncated()).toBe(false);
  });

  test("caps pagination at ENTITIES_MAX_CLIENT_ROWS and tracks entitiesTruncated against health.entities_count", async () => {
    const total = ENTITIES_MAX_CLIENT_ROWS + 420;
    const entitiesSpy = vi.spyOn(fleetApi, "entities").mockImplementation(async (params) => {
      const offset = params?.offset ?? 0;
      const limit = params?.limit ?? ENTITIES_PAGE_SIZE;
      const remaining = Math.max(0, total - offset);
      return makeEntityPage(offset, Math.min(limit, remaining));
    });
    vi.spyOn(fleetApi, "healthz").mockResolvedValue(makeHealth(total));
    await refreshCore();

    await ensureEntitiesLoaded(true);

    expect(entitiesSpy.mock.calls.map(([p]) => ({ limit: p?.limit, offset: p?.offset }))).toEqual([
      { limit: 1000, offset: 0 },
      { limit: 1000, offset: 1000 },
      { limit: 1000, offset: 2000 },
      { limit: 1000, offset: 3000 },
      { limit: 1000, offset: 4000 },
    ]);
    expect(entitiesCollection.toArray.length).toBe(ENTITIES_MAX_CLIENT_ROWS);
    expect(fleetStore.entitiesTruncated()).toBe(true);

    // When health reports the exact cap count, truncation clears.
    vi.spyOn(fleetApi, "healthz").mockResolvedValue(makeHealth(ENTITIES_MAX_CLIENT_ROWS));
    await refreshCore();
    expect(fleetStore.entitiesTruncated()).toBe(false);

    // When a subsequent fetch returns fewer rows than the cap, truncation stays false.
    vi.spyOn(fleetApi, "entities").mockResolvedValue(makeEntityPage(0, 120));
    vi.spyOn(fleetApi, "healthz").mockResolvedValue(makeHealth(120));
    await refreshCore();
    await ensureEntitiesLoaded(true);
    expect(entitiesCollection.toArray.length).toBe(120);
    expect(fleetStore.entitiesTruncated()).toBe(false);
  });

  test("cancels stale overlapping pagination mid-load when a newer request starts", async () => {
    const firstPage0 = deferred<EntityRecord[]>();
    let callIndex = 0;

    const entitiesSpy = vi.spyOn(fleetApi, "entities").mockImplementation(async (params) => {
      callIndex += 1;
      if (callIndex === 1) {
        expect(params).toEqual({ limit: 1000, offset: 0 });
        return firstPage0.promise;
      }
      expect(params).toEqual({ limit: 1000, offset: 0 });
      return makeEntityPage(50000, 15);
    });

    const firstLoad = ensureEntitiesLoaded(true);
    const secondLoad = ensureEntitiesLoaded(true);

    await secondLoad;
    expect(entitiesCollection.toArray.length).toBe(15);

    // Resolving the superseded page 0 must neither fetch page 1 nor clobber newer data.
    firstPage0.resolve(makeEntityPage(0, ENTITIES_PAGE_SIZE));
    await firstLoad;

    expect(entitiesSpy).toHaveBeenCalledTimes(2);
    expect(entitiesCollection.toArray.length).toBe(15);
    expect(entitiesCollection.get("node-1::services@node-1::service:svc-50000")).toBeDefined();
    expect(entitiesCollection.get("node-1::services@node-1::service:svc-0")).toBeUndefined();
  });

  test("aborts in-flight pagination cleanly when authEpoch changes via updateSessionToken", async () => {
    const page0 = deferred<EntityRecord[]>();
    const entitiesSpy = vi.spyOn(fleetApi, "entities").mockImplementation(async () => page0.promise);

    const loadPromise = ensureEntitiesLoaded(true);
    updateSessionToken("fresh-session-token");

    page0.resolve(makeEntityPage(0, ENTITIES_PAGE_SIZE));
    await loadPromise;

    expect(entitiesSpy).toHaveBeenCalledTimes(1);
    expect(fleetStore.entitiesLoaded()).toBe(false);
    expect(fleetStore.entitiesTruncated()).toBe(false);
    expect(entitiesCollection.toArray.length).toBe(0);
  });
});

function makeTransition(id: number, overrides: Partial<TransitionRecord> = {}): TransitionRecord {
  const host = `node-${(id % 3) + 1}`;
  return {
    id,
    host,
    source_id: `services@${host}`,
    entity_key: `service:svc-${id}`,
    kind: id % 2 === 0 ? "service" : "host_resources",
    prev_hash: `prev-${id}`,
    next_hash: `next-${id}`,
    prev_payload_json: `{"id":${id},"state":"running"}`,
    next_payload_json: `{"id":${id},"state":"degraded"}`,
    changed_at: 1700000000 + id,
    ...overrides,
  };
}

function makeTransitionPage(
  startIdDesc: number,
  count: number,
  overrides: Partial<TransitionRecord> = {},
): TransitionRecord[] {
  return Array.from({ length: count }, (_, i) => makeTransition(startIdDesc - i, overrides));
}

describe("fleetApi.diffs filter and offset serialization", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("omits offset when unset and encodes non-negative integer offsets alongside filters", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response("[]", {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    await fleetApi.diffs();
    await fleetApi.diffs({ limit: 150, offset: 0 });
    await fleetApi.diffs({
      host: "node-a",
      kind: "service",
      source_id: "services@node-a",
      key: "service:nginx",
      since_ts: 1700000000,
      limit: 150,
      offset: 300,
    });
    await fleetApi.diffs({ limit: 150, offset: -40 });
    await fleetApi.diffs({ limit: 150, offset: 150.9 });
    await fleetApi.diffs({ limit: 150, offset: Number.NaN });
    await fleetApi.diffs({ limit: 150, offset: Number.POSITIVE_INFINITY });

    const urls = fetchMock.mock.calls.map((call) => String(call[0]));
    expect(urls).toEqual([
      "/v1/diffs?limit=100",
      "/v1/diffs?limit=150&offset=0",
      "/v1/diffs?host=node-a&kind=service&source_id=services%40node-a&key=service%3Anginx&since_ts=1700000000&limit=150&offset=300",
      "/v1/diffs?limit=150&offset=0",
      "/v1/diffs?limit=150&offset=150",
      "/v1/diffs?limit=150",
      "/v1/diffs?limit=150",
    ]);
  });
});

describe("ensureDiffsLoaded and loadMoreDiffs server-filtered pagination", () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    vi.spyOn(fleetApi, "healthz").mockResolvedValue(makeHealth(0));
    vi.spyOn(fleetApi, "anomalies").mockResolvedValue([]);
    vi.spyOn(fleetApi, "sources").mockResolvedValue([]);
    updateSessionToken("");
    await refreshCore();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("queries /v1/diffs with active host/kind filters and paginates older diffs with offset deduplication", async () => {
    const diffsSpy = vi.spyOn(fleetApi, "diffs").mockImplementation(async (params) => {
      const offset = params?.offset ?? 0;
      if (offset === 0) {
        return makeTransitionPage(500, DIFFS_SERVER_PAGE_SIZE, { host: "node-b", kind: "service" });
      }
      if (offset === DIFFS_SERVER_PAGE_SIZE) {
        // Simulate 2 newly inserted server rows causing a 2-row overlap at page boundary
        return [
          makeTransition(352, { host: "node-b", kind: "service" }),
          makeTransition(351, { host: "node-b", kind: "service" }),
          ...makeTransitionPage(350, DIFFS_SERVER_PAGE_SIZE - 2, { host: "node-b", kind: "service" }),
        ];
      }
      return makeTransitionPage(202, 20, { host: "node-b", kind: "service" });
    });

    await ensureDiffsLoaded({ host: "node-b", kind: "service" });
    expect(fleetStore.diffsLoaded()).toBe(true);
    expect(fleetStore.diffsHasMore()).toBe(true);
    expect(diffsCollection.toArray.length).toBe(DIFFS_SERVER_PAGE_SIZE);

    await loadMoreDiffs();
    expect(fleetStore.diffsHasMore()).toBe(true);
    expect(diffsCollection.toArray.length).toBe(DIFFS_SERVER_PAGE_SIZE * 2 - 2);

    await loadMoreDiffs();
    expect(fleetStore.diffsHasMore()).toBe(false);
    expect(diffsCollection.toArray.length).toBe(DIFFS_SERVER_PAGE_SIZE * 2 - 2 + 20);

    // Further loadMoreDiffs calls are no-ops once exhausted
    await loadMoreDiffs();

    expect(diffsSpy.mock.calls.map(([p]) => p)).toEqual([
      { host: "node-b", kind: "service", limit: DIFFS_SERVER_PAGE_SIZE, offset: 0 },
      { host: "node-b", kind: "service", limit: DIFFS_SERVER_PAGE_SIZE, offset: DIFFS_SERVER_PAGE_SIZE },
      { host: "node-b", kind: "service", limit: DIFFS_SERVER_PAGE_SIZE, offset: DIFFS_SERVER_PAGE_SIZE * 2 },
    ]);
  });

  test("handles exact page-size multiple by clearing diffsHasMore on empty follow-up page", async () => {
    const diffsSpy = vi.spyOn(fleetApi, "diffs").mockImplementation(async (params) => {
      if ((params?.offset ?? 0) === 0) {
        return makeTransitionPage(150, DIFFS_SERVER_PAGE_SIZE, { host: "node-a", kind: "service" });
      }
      return [];
    });

    await ensureDiffsLoaded({ host: "node-a" });
    expect(fleetStore.diffsHasMore()).toBe(true);

    await loadMoreDiffs();
    expect(fleetStore.diffsHasMore()).toBe(false);
    expect(diffsCollection.toArray.length).toBe(DIFFS_SERVER_PAGE_SIZE);
    expect(diffsSpy).toHaveBeenCalledTimes(2);
  });

  test("resets pagination and replaces rows on filter switch while retaining knownDiffKinds", async () => {
    const diffsSpy = vi.spyOn(fleetApi, "diffs").mockImplementation(async (params) => {
      if (!params?.host && !params?.kind) {
        return [
          makeTransition(10, { host: "node-a", kind: "service" }),
          makeTransition(9, { host: "node-b", kind: "disk_smart" }),
        ];
      }
      if (!params?.host && params?.kind === "service") {
        return makeTransitionPage(200, DIFFS_SERVER_PAGE_SIZE, { host: "node-a", kind: "service" });
      }
      return [];
    });

    await ensureDiffsLoaded({ host: "", kind: "" });
    expect(fleetStore.knownDiffKinds()).toEqual(["disk_smart", "service"]);
    expect(fleetStore.diffsHasMore()).toBe(false);

    await ensureDiffsLoaded({ host: "", kind: "service" });
    expect(diffsCollection.toArray.length).toBe(DIFFS_SERVER_PAGE_SIZE);
    expect(fleetStore.diffsHasMore()).toBe(true);
    expect(fleetStore.knownDiffKinds()).toEqual(["disk_smart", "service"]);

    await ensureDiffsLoaded({ host: "node-c", kind: "service" });
    expect(diffsCollection.toArray.length).toBe(0);
    expect(fleetStore.diffsHasMore()).toBe(false);
    expect(fleetStore.knownDiffKinds()).toEqual(["disk_smart", "service"]);
    expect(diffsSpy).toHaveBeenCalledTimes(3);
  });

  test("discards stale out-of-order responses when filter changes supersede in-flight initial or pagination requests", async () => {
    const slowHostA = deferred<TransitionRecord[]>();
    const slowPage1 = deferred<TransitionRecord[]>();

    vi.spyOn(fleetApi, "diffs").mockImplementation(async (params) => {
      if (params?.host === "node-a" && (params?.offset ?? 0) === 0) {
        return slowHostA.promise;
      }
      if (params?.host === "node-b" && (params?.offset ?? 0) === 0) {
        return makeTransitionPage(400, DIFFS_SERVER_PAGE_SIZE, { host: "node-b", kind: "service" });
      }
      if (params?.host === "node-b" && params?.offset === DIFFS_SERVER_PAGE_SIZE) {
        return slowPage1.promise;
      }
      return [makeTransition(999, { host: "node-c", kind: "storage_pool" })];
    });

    const staleInitial = ensureDiffsLoaded({ host: "node-a" });
    const freshInitial = ensureDiffsLoaded({ host: "node-b" });
    await freshInitial;

    // Resolving superseded node-a request must not clobber node-b rows
    slowHostA.resolve([makeTransition(1, { host: "node-a", kind: "service" })]);
    await staleInitial;
    expect(diffsCollection.toArray.length).toBe(DIFFS_SERVER_PAGE_SIZE);
    expect(diffsCollection.get(1)).toBeUndefined();
    expect(diffsCollection.get(400)?.host).toBe("node-b");

    // Start loadMoreDiffs for node-b, then switch to node-c before page 1 returns
    const staleLoadMore = loadMoreDiffs();
    const switchToC = ensureDiffsLoaded({ host: "node-c" });
    await switchToC;

    slowPage1.resolve(makeTransitionPage(250, 40, { host: "node-b", kind: "service" }));
    await staleLoadMore;

    expect(diffsCollection.toArray.map((r) => r.id)).toEqual([999]);
    expect(fleetStore.diffsHasMore()).toBe(false);
    expect(fleetStore.diffsLoadingMore()).toBe(false);
  });

  test("preserves multi-page history on forced same-filter refresh and shifts offset by newly arrived rows", async () => {
    let call = 0;
    const diffsSpy = vi.spyOn(fleetApi, "diffs").mockImplementation(async (params) => {
      call += 1;
      if (call === 1) {
        // Initial page 0: ids 300..151
        return makeTransitionPage(300, DIFFS_SERVER_PAGE_SIZE, { host: "node-a", kind: "service" });
      }
      if (call === 2) {
        // Page 1 (offset 150): ids 150..1
        return makeTransitionPage(150, DIFFS_SERVER_PAGE_SIZE, { host: "node-a", kind: "service" });
      }
      if (call === 3) {
        // Forced refresh (e.g. SSE): 2 brand-new transitions 302, 301 + 148 existing 300..153
        return makeTransitionPage(302, DIFFS_SERVER_PAGE_SIZE, { host: "node-a", kind: "service" });
      }
      // Next loadMoreDiffs should request offset 302
      expect(params?.offset).toBe(DIFFS_SERVER_PAGE_SIZE * 2 + 2);
      return [makeTransition(0, { host: "node-a", kind: "service" })];
    });

    await ensureDiffsLoaded({ host: "node-a", kind: "service" });
    await loadMoreDiffs();
    expect(diffsCollection.toArray.length).toBe(300);

    // Same-filter forced refresh (like SSE delta)
    await ensureDiffsLoaded(undefined, true);
    expect(diffsCollection.toArray.length).toBe(302);
    expect(diffsCollection.get(302)).toBeDefined();
    expect(diffsCollection.get(1)).toBeDefined();

    await loadMoreDiffs();
    expect(diffsCollection.toArray.length).toBe(303);
    expect(fleetStore.diffsHasMore()).toBe(false);
    expect(diffsSpy).toHaveBeenCalledTimes(4);
  });

  test("resets to page 0 on forced refresh when a full page of brand-new transitions arrives", async () => {
    let call = 0;
    vi.spyOn(fleetApi, "diffs").mockImplementation(async () => {
      call += 1;
      if (call === 1) return makeTransitionPage(300, DIFFS_SERVER_PAGE_SIZE, { host: "node-a", kind: "service" });
      if (call === 2) return makeTransitionPage(150, 25, { host: "node-a", kind: "service" });
      // Burst of 150 brand-new transitions (ids 1000..851), zero overlap with previous cache
      return makeTransitionPage(1000, DIFFS_SERVER_PAGE_SIZE, { host: "node-a", kind: "service" });
    });

    await ensureDiffsLoaded({ host: "node-a", kind: "service" });
    await loadMoreDiffs();
    expect(diffsCollection.toArray.length).toBe(175);
    expect(fleetStore.diffsHasMore()).toBe(false);

    await ensureDiffsLoaded(undefined, true);
    expect(diffsCollection.toArray.length).toBe(DIFFS_SERVER_PAGE_SIZE);
    expect(diffsCollection.get(1000)).toBeDefined();
    expect(diffsCollection.get(150)).toBeUndefined();
    expect(fleetStore.diffsHasMore()).toBe(true);
  });

  test("deduplicates concurrent non-forced ensureDiffsLoaded calls for the same filter", async () => {
    const pending = deferred<TransitionRecord[]>();
    const diffsSpy = vi.spyOn(fleetApi, "diffs").mockImplementation(async () => pending.promise);

    const p1 = ensureDiffsLoaded({ host: "node-a", kind: "service" });
    const p2 = ensureDiffsLoaded({ host: "node-a", kind: "service" });
    expect(diffsSpy).toHaveBeenCalledTimes(1);

    pending.resolve([makeTransition(42, { host: "node-a", kind: "service" })]);
    await Promise.all([p1, p2]);
    expect(diffsCollection.toArray.map((r) => r.id)).toEqual([42]);
  });

  test("aborts in-flight diff request cleanly when authEpoch changes via updateSessionToken", async () => {
    const pending = deferred<TransitionRecord[]>();
    vi.spyOn(fleetApi, "diffs").mockImplementation(async () => pending.promise);

    const loadPromise = ensureDiffsLoaded({ host: "node-a" });
    updateSessionToken("new-token");

    pending.resolve([makeTransition(77, { host: "node-a", kind: "service" })]);
    await loadPromise;

    expect(fleetStore.diffsLoaded()).toBe(false);
    expect(fleetStore.diffsHasMore()).toBe(false);
    expect(fleetStore.knownDiffKinds()).toEqual([]);
    expect(diffsCollection.toArray.length).toBe(0);
  });
});

describe("DiffsPage host and kind dropdown derivation helpers", () => {
  test("collectDiffHosts unions sourcesCollection hosts, loaded diffs hosts, and active URL host", () => {
    const hosts = collectDiffHosts(
      [{ host: "node-z" }, { host: "node-a" }, { host: "node-b" }],
      [{ host: "node-a" }, { host: "retired-node" }],
      "deep-link-node",
    );
    expect(hosts).toEqual(["deep-link-node", "node-a", "node-b", "node-z", "retired-node"]);
  });

  test("collectDiffKinds unions known kinds, loaded diffs, loaded entities, and active URL kind", () => {
    const kinds = collectDiffKinds(
      [{ kind: "service" }],
      [{ kind: "host_resources" }, { kind: "service" }],
      ["disk_smart", "service"],
      "cert_expiry",
    );
    expect(kinds).toEqual(["cert_expiry", "disk_smart", "host_resources", "service"]);
  });
});

describe("fleetStore.staleGraceSecs integration with /v1/healthz", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(fleetApi, "anomalies").mockResolvedValue([]);
    vi.spyOn(fleetApi, "sources").mockResolvedValue([]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("tracks configured stale_grace_secs (0 and 120), clamps extremes, and falls back to 30 on older hubs", async () => {
    const hzSpy = vi.spyOn(fleetApi, "healthz");

    // Older hub omitting stale_grace_secs falls back to 30.
    hzSpy.mockResolvedValueOnce(makeHealth(1));
    await refreshCore();
    expect(fleetStore.staleGraceSecs()).toBe(30);

    // Explicit 0 is preserved (not treated as falsy).
    hzSpy.mockResolvedValueOnce({ ...makeHealth(1), stale_grace_secs: 0 });
    await refreshCore();
    expect(fleetStore.staleGraceSecs()).toBe(0);

    // Non-default 120 is propagated.
    hzSpy.mockResolvedValueOnce({ ...makeHealth(1), stale_grace_secs: 120 });
    await refreshCore();
    expect(fleetStore.staleGraceSecs()).toBe(120);

    // Out-of-range values are clamped.
    hzSpy.mockResolvedValueOnce({ ...makeHealth(1), stale_grace_secs: -10 });
    await refreshCore();
    expect(fleetStore.staleGraceSecs()).toBe(0);

    hzSpy.mockResolvedValueOnce({ ...makeHealth(1), stale_grace_secs: 100_000 });
    await refreshCore();
    expect(fleetStore.staleGraceSecs()).toBe(86_400);
  });
});
