import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/solid-router";
import {
  ANOMALY_STATE_PAGE_SIZE,
  DIFFS_SERVER_PAGE_SIZE,
  ENTITIES_MAX_CLIENT_ROWS,
  ENTITIES_PAGE_SIZE,
  anomaliesCollection,
  buildEntitiesSearch,
  diffsCollection,
  ensureAnomalyStateLoaded,
  ensureDiffsLoaded,
  ensureEntitiesLoaded,
  ensureEntitiesQueryLoaded,
  entitiesCollection,
  entitiesQueryCollection,
  fleetStore,
  isEntitiesTruncated,
  loadMoreAnomalyState,
  loadMoreDiffs,
  loadMoreEntitiesQuery,
  refreshCore,
  registerViewConsumer,
  resetEntitiesQuery,
  updateSessionToken,
  validateEntitiesSearch,
  type EntitiesSearch,
} from "./fleetStore";
import { fleetApi } from "../lib/api";
import { collectDiffHosts, collectDiffKinds } from "../routes/DiffsPage";
import {
  ENTITIES_QUERY_DEBOUNCE_MS,
  collectEntityHosts,
  collectEntityKinds,
  createEntitiesSearchSync,
} from "../routes/EntitiesPage";
import type { AnomalyRecord, EntityRecord, HealthResponse, TransitionRecord } from "../lib/types";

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

describe("EntitiesSearch validation, URL history sync, and dropdown helpers", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  test("validateEntitiesSearch trims valid strings and omits empty or non-string params", () => {
    expect(
      validateEntitiesSearch({
        host: " node-a ",
        kind: "service",
        q: "  nginx ",
      }),
    ).toEqual({ host: "node-a", kind: "service", q: "nginx" });

    expect(
      validateEntitiesSearch({
        host: "   ",
        kind: 42,
        q: null,
        extra: "ignored",
      }),
    ).toEqual({ host: undefined, kind: undefined, q: undefined });
    expect(validateEntitiesSearch({})).toEqual({});
  });

  test("buildEntitiesSearch merges patches cleanly and deletes cleared fields", () => {
    expect(
      buildEntitiesSearch({ host: "node-a", kind: "service" }, { q: "  nginx " }),
    ).toEqual({ host: "node-a", kind: "service", q: "nginx" });

    expect(
      buildEntitiesSearch({ host: "node-a", kind: "service", q: "nginx" }, { kind: undefined }),
    ).toEqual({ host: "node-a", q: "nginx" });

    expect(
      buildEntitiesSearch({ host: "node-a", q: "nginx" }, { host: " ", q: "" }),
    ).toEqual({});
  });

  test("TanStack Router entitiesRoute validates search across deep links, in-route navigation, and Back/Forward", async () => {
    const rootRoute = createRootRoute({});
    const entitiesRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/entities",
      validateSearch: validateEntitiesSearch,
    });
    const history = createMemoryHistory({
      initialEntries: ["/entities?host=%20node-a%20&kind=service&q=nginx"],
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([entitiesRoute]),
      history,
    });

    const validatedSearch = () => {
      const parsed = router.parseLocation(history.location);
      const matches = router.matchRoutes(parsed);
      return matches.at(-1)?.search;
    };

    expect(validatedSearch()).toEqual({
      host: "node-a",
      kind: "service",
      q: "nginx",
    });

    // In-route navigation updates active search params
    history.push("/entities?host=node-b&q=disk");
    expect(validatedSearch()).toEqual({
      host: "node-b",
      q: "disk",
    });

    // Browser Back restores previous search params
    history.back();
    expect(validatedSearch()).toEqual({
      host: "node-a",
      kind: "service",
      q: "nginx",
    });

    // Browser Forward restores next search params
    history.forward();
    expect(validatedSearch()).toEqual({
      host: "node-b",
      q: "disk",
    });

    // Whitespace/empty params clear to undefined even when merged over parentSearch
    history.push("/entities?host=%20%20&kind=&q=%20");
    expect(validatedSearch()).toEqual({
      host: undefined,
      kind: undefined,
      q: undefined,
    });
  });

  test("createEntitiesSearchSync debounces q input, flushes on host/kind change, and reacts to external Back/Forward", () => {
    vi.useFakeTimers();

    let urlSearch: EntitiesSearch = {};
    let queryInput = "";
    const navigations: EntitiesSearch[] = [];

    const sync = createEntitiesSearchSync({
      getUrlSearch: () => urlSearch,
      getQueryInput: () => queryInput,
      setQueryInput: (v) => {
        queryInput = v;
      },
      navigateSearch: (next) => {
        navigations.push(next);
        urlSearch = next;
        sync.onExternalUrlQueryChange(next.q || "");
      },
    });

    // Rapid keystrokes coalesce to a single debounced URL navigation
    sync.onQueryInput("ng");
    sync.onQueryInput("ngi");
    sync.onQueryInput("nginx");
    expect(navigations).toEqual([]);
    expect(queryInput).toBe("nginx");

    vi.advanceTimersByTime(ENTITIES_QUERY_DEBOUNCE_MS);
    expect(navigations).toEqual([{ q: "nginx" }]);
    expect(queryInput).toBe("nginx");

    // Selecting host before debounce completes flushes current draft q alongside host
    sync.onQueryInput("redis");
    sync.updateFilter({ host: "node-b" });
    expect(navigations).toEqual([{ q: "nginx" }, { host: "node-b", q: "redis" }]);

    // External URL change (Back/Forward or in-route navigation) cancels pending debounce and updates input
    sync.onQueryInput("unsaved-draft");
    urlSearch = { host: "node-a", kind: "service", q: "postgres" };
    sync.onExternalUrlQueryChange("postgres");
    vi.advanceTimersByTime(ENTITIES_QUERY_DEBOUNCE_MS * 2);
    expect(queryInput).toBe("postgres");
    expect(navigations).toHaveLength(2);

    // Clear resets input and URL params immediately
    sync.clearAll();
    expect(queryInput).toBe("");
    expect(urlSearch).toEqual({});
    expect(navigations).toHaveLength(3);

    // Calling clearAll when already empty skips redundant navigation
    sync.clearAll();
    expect(navigations).toHaveLength(3);

    sync.dispose();
  });

  test("createEntitiesSearchSync does not clobber newer keystrokes when own debounced navigation echoes back", () => {
    vi.useFakeTimers();

    let urlSearch: EntitiesSearch = {};
    let queryInput = "";
    let pendingCommit: (() => void) | null = null;

    const sync = createEntitiesSearchSync({
      getUrlSearch: () => urlSearch,
      getQueryInput: () => queryInput,
      setQueryInput: (v) => {
        queryInput = v;
      },
      navigateSearch: (next) => {
        pendingCommit = () => {
          urlSearch = next;
          sync.onExternalUrlQueryChange(next.q || "");
        };
      },
    });

    sync.onQueryInput("ngi");
    vi.advanceTimersByTime(ENTITIES_QUERY_DEBOUNCE_MS);
    expect(pendingCommit).not.toBeNull();

    // User types another character before router finishes committing "ngi"
    sync.onQueryInput("nginx");
    pendingCommit!();
    expect(queryInput).toBe("nginx");

    vi.advanceTimersByTime(ENTITIES_QUERY_DEBOUNCE_MS);
    pendingCommit!();
    expect(urlSearch).toEqual({ q: "nginx" });

    sync.dispose();
  });

  test("collectEntityHosts and collectEntityKinds union all sources, cached rows, query rows, known kinds, and active URL params", () => {
    expect(
      collectEntityHosts(
        [{ host: "node-z" }, { host: "node-a" }],
        [{ host: "node-b" }],
        [{ host: "node-c" }],
        "deep-link-node",
      ),
    ).toEqual(["deep-link-node", "node-a", "node-b", "node-c", "node-z"]);

    expect(
      collectEntityKinds(
        [{ kind: "service" }],
        [{ kind: "disk_smart" }],
        ["host_resources", "service"],
        "cert_expiry",
      ),
    ).toEqual(["cert_expiry", "disk_smart", "host_resources", "service"]);
  });
});

describe("ensureEntitiesQueryLoaded and loadMoreEntitiesQuery server-filtered pagination", () => {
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

  test("queries /v1/entities server-side for host/kind/q filters and reaches rows beyond the 5,000-row client cap without touching entitiesCollection", async () => {
    // Populate unfiltered cache capped at 5,000 rows (indices 0..4999)
    const totalFleet = ENTITIES_MAX_CLIENT_ROWS + 750;
    const beyondCapMatch = makeEntity(5600, {
      host: "node-z",
      kind: "cert_expiry",
      entity_key: "cert:deep-beyond-cap",
      source_id: "tls@node-z",
      payload_json: '{"cn":"beyond-cap.example"}',
    });

    const entitiesSpy = vi.spyOn(fleetApi, "entities").mockImplementation(async (params) => {
      if (params?.host === "node-z" && params?.kind === "cert_expiry" && params?.q === "beyond-cap") {
        return (params.offset ?? 0) === 0 ? [beyondCapMatch] : [];
      }
      const offset = params?.offset ?? 0;
      const limit = params?.limit ?? ENTITIES_PAGE_SIZE;
      const remaining = Math.max(0, totalFleet - offset);
      return makeEntityPage(offset, Math.min(limit, remaining));
    });
    vi.spyOn(fleetApi, "healthz").mockResolvedValue(makeHealth(totalFleet));
    await refreshCore();
    await ensureEntitiesLoaded(true);

    expect(entitiesCollection.toArray.length).toBe(ENTITIES_MAX_CLIENT_ROWS);
    expect(fleetStore.entitiesTruncated()).toBe(true);
    expect(entitiesCollection.get("node-z::tls@node-z::cert:deep-beyond-cap")).toBeUndefined();

    // Filtered query reaches row 5600 directly via GET /v1/entities
    await ensureEntitiesQueryLoaded({
      host: "node-z",
      kind: "cert_expiry",
      q: "beyond-cap",
    });

    expect(fleetStore.entitiesQueryLoaded()).toBe(true);
    expect(fleetStore.entitiesQueryHasMore()).toBe(false);
    expect(entitiesQueryCollection.toArray.map((e) => e.entity_key)).toEqual([
      "cert:deep-beyond-cap",
    ]);
    // Unfiltered entitiesCollection for FleetPage & CommandPalette remains untouched
    expect(entitiesCollection.toArray.length).toBe(ENTITIES_MAX_CLIENT_ROWS);
    expect(entitiesSpy).toHaveBeenLastCalledWith({
      host: "node-z",
      kind: "cert_expiry",
      q: "beyond-cap",
      limit: ENTITIES_PAGE_SIZE,
      offset: 0,
    });
  });

  test("paginates filtered results past 5,000 rows with offset deduplication and stops cleanly on short/empty pages", async () => {
    const totalMatches = 2150;
    const entitiesSpy = vi.spyOn(fleetApi, "entities").mockImplementation(async (params) => {
      const offset = params?.offset ?? 0;
      if (offset === 0) {
        return Array.from({ length: ENTITIES_PAGE_SIZE }, (_, i) =>
          makeEntity(i, { host: "node-a", kind: "service" }),
        );
      }
      if (offset === ENTITIES_PAGE_SIZE) {
        // Boundary shift: entity 999 repeats with fresher updated_at
        return [
          makeEntity(999, {
            host: "node-a",
            kind: "service",
            updated_at: 1700999999,
            payload_json: '{"fresh":true}',
          }),
          ...Array.from({ length: ENTITIES_PAGE_SIZE - 1 }, (_, i) =>
            makeEntity(1000 + i, { host: "node-a", kind: "service" }),
          ),
        ];
      }
      const remaining = Math.max(0, totalMatches - offset);
      return Array.from({ length: Math.min(ENTITIES_PAGE_SIZE, remaining) }, (_, i) =>
        makeEntity(offset + i, { host: "node-a", kind: "service" }),
      );
    });

    await ensureEntitiesQueryLoaded({ host: "node-a", kind: "service" });
    expect(entitiesQueryCollection.toArray.length).toBe(1000);
    expect(fleetStore.entitiesQueryHasMore()).toBe(true);

    await loadMoreEntitiesQuery();
    expect(entitiesQueryCollection.toArray.length).toBe(1999);
    expect(
      entitiesQueryCollection.get("node-a::services@node-4::service:svc-999")?.updated_at,
    ).toBe(1700999999);
    expect(fleetStore.entitiesQueryHasMore()).toBe(true);

    await loadMoreEntitiesQuery();
    expect(entitiesQueryCollection.toArray.length).toBe(2149);
    expect(fleetStore.entitiesQueryHasMore()).toBe(false);

    // Exhausted loadMoreEntitiesQuery is a no-op
    await loadMoreEntitiesQuery();

    expect(entitiesSpy.mock.calls.map(([p]) => p)).toEqual([
      { host: "node-a", kind: "service", q: undefined, limit: 1000, offset: 0 },
      { host: "node-a", kind: "service", q: undefined, limit: 1000, offset: 1000 },
      { host: "node-a", kind: "service", q: undefined, limit: 1000, offset: 2000 },
    ]);
  });

  test("handles exact page-size multiple by clearing entitiesQueryHasMore on empty follow-up page", async () => {
    const entitiesSpy = vi.spyOn(fleetApi, "entities").mockImplementation(async (params) => {
      if ((params?.offset ?? 0) === 0) {
        return makeEntityPage(0, ENTITIES_PAGE_SIZE);
      }
      return [];
    });

    await ensureEntitiesQueryLoaded({ q: "svc" });
    expect(fleetStore.entitiesQueryHasMore()).toBe(true);

    await loadMoreEntitiesQuery();
    expect(fleetStore.entitiesQueryHasMore()).toBe(false);
    expect(entitiesQueryCollection.toArray.length).toBe(ENTITIES_PAGE_SIZE);
    expect(entitiesSpy).toHaveBeenCalledTimes(2);
  });

  test("allows unfiltered Load more past ENTITIES_MAX_CLIENT_ROWS while keeping entitiesCollection capped at 5,000", async () => {
    const total = ENTITIES_MAX_CLIENT_ROWS + 1350;
    const entitiesSpy = vi.spyOn(fleetApi, "entities").mockImplementation(async (params) => {
      const offset = params?.offset ?? 0;
      const limit = params?.limit ?? ENTITIES_PAGE_SIZE;
      const remaining = Math.max(0, total - offset);
      return makeEntityPage(offset, Math.min(limit, remaining));
    });
    vi.spyOn(fleetApi, "healthz").mockResolvedValue(makeHealth(total));
    await refreshCore();
    await ensureEntitiesLoaded(true);

    expect(entitiesCollection.toArray.length).toBe(ENTITIES_MAX_CLIENT_ROWS);
    expect(fleetStore.entitiesTruncated()).toBe(true);
    expect(fleetStore.entitiesQueryExpandedUnfiltered()).toBe(false);

    // First Load more seeds 5,000 rows and fetches offset=5000 (1,000 rows)
    await loadMoreEntitiesQuery();
    expect(fleetStore.entitiesQueryExpandedUnfiltered()).toBe(true);
    expect(fleetStore.entitiesQueryHasMore()).toBe(true);
    expect(entitiesQueryCollection.toArray.length).toBe(ENTITIES_MAX_CLIENT_ROWS + 1000);
    // Shared unfiltered entitiesCollection stays strictly capped at 5,000
    expect(entitiesCollection.toArray.length).toBe(ENTITIES_MAX_CLIENT_ROWS);

    // Second Load more fetches remaining 350 rows at offset=6000
    await loadMoreEntitiesQuery();
    expect(fleetStore.entitiesQueryHasMore()).toBe(false);
    expect(entitiesQueryCollection.toArray.length).toBe(total);
    expect(entitiesCollection.toArray.length).toBe(ENTITIES_MAX_CLIENT_ROWS);

    expect(entitiesSpy.mock.calls.slice(-2).map(([p]) => p)).toEqual([
      { limit: 1000, offset: 5000 },
      { host: undefined, kind: undefined, q: undefined, limit: 1000, offset: 6000 },
    ]);
  });

  test("resets pagination and retains knownEntityKinds across filter switches", async () => {
    vi.spyOn(fleetApi, "entities").mockImplementation(async (params) => {
      if (params?.host === "node-a") {
        return [
          makeEntity(1, { host: "node-a", kind: "service" }),
          makeEntity(2, { host: "node-a", kind: "disk_smart" }),
        ];
      }
      if (params?.host === "node-b") {
        return [makeEntity(3, { host: "node-b", kind: "cert_expiry" })];
      }
      return [];
    });

    await ensureEntitiesQueryLoaded({ host: "node-a" });
    expect(fleetStore.knownEntityKinds()).toEqual(["disk_smart", "service"]);
    expect(entitiesQueryCollection.toArray.length).toBe(2);

    await ensureEntitiesQueryLoaded({ host: "node-b" });
    expect(entitiesQueryCollection.toArray.length).toBe(1);
    expect(fleetStore.knownEntityKinds()).toEqual(["cert_expiry", "disk_smart", "service"]);

    await ensureEntitiesQueryLoaded({ host: "node-c" });
    expect(entitiesQueryCollection.toArray.length).toBe(0);
    expect(fleetStore.knownEntityKinds()).toEqual(["cert_expiry", "disk_smart", "service"]);
  });

  test("discards stale out-of-order responses when filter switches or resetEntitiesQuery supersede in-flight requests", async () => {
    const slowHostA = deferred<EntityRecord[]>();
    const slowPage1 = deferred<EntityRecord[]>();
    const slowHostD = deferred<EntityRecord[]>();

    vi.spyOn(fleetApi, "entities").mockImplementation(async (params) => {
      if (params?.host === "node-a") return slowHostA.promise;
      if (params?.host === "node-b" && (params?.offset ?? 0) === 0) {
        return makeEntityPage(0, ENTITIES_PAGE_SIZE);
      }
      if (params?.host === "node-b" && params?.offset === ENTITIES_PAGE_SIZE) {
        return slowPage1.promise;
      }
      if (params?.host === "node-d") return slowHostD.promise;
      return [makeEntity(999, { host: "node-c", kind: "storage_pool" })];
    });

    // Newer filter supersedes in-flight initial query
    const staleA = ensureEntitiesQueryLoaded({ host: "node-a" });
    const freshB = ensureEntitiesQueryLoaded({ host: "node-b" });
    await freshB;

    slowHostA.resolve([makeEntity(1, { host: "node-a", kind: "service" })]);
    await staleA;
    expect(entitiesQueryCollection.toArray.length).toBe(ENTITIES_PAGE_SIZE);
    expect(entitiesQueryCollection.get("node-a::services@node-2::service:svc-1")).toBeUndefined();

    // Filter switch supersedes in-flight loadMoreEntitiesQuery
    const staleMore = loadMoreEntitiesQuery();
    const freshC = ensureEntitiesQueryLoaded({ host: "node-c" });
    await freshC;

    slowPage1.resolve(makeEntityPage(1000, 50));
    await staleMore;
    expect(entitiesQueryCollection.toArray.map((e) => e.entity_key)).toEqual(["service:svc-999"]);
    expect(fleetStore.entitiesQueryHasMore()).toBe(false);
    expect(fleetStore.entitiesQueryLoadingMore()).toBe(false);

    // resetEntitiesQuery cancels in-flight query cleanly
    const canceledD = ensureEntitiesQueryLoaded({ host: "node-d" });
    resetEntitiesQuery();
    slowHostD.resolve([makeEntity(77, { host: "node-d", kind: "service" })]);
    await canceledD;
    expect(fleetStore.entitiesQueryLoaded()).toBe(false);
    expect(entitiesQueryCollection.toArray.length).toBe(0);
  });

  test("refreshes all loaded pages on forced same-filter refresh and deduplicates concurrent non-forced calls", async () => {
    const pending = deferred<EntityRecord[]>();
    let call = 0;
    const entitiesSpy = vi.spyOn(fleetApi, "entities").mockImplementation(async (params) => {
      call += 1;
      if (call === 1) return pending.promise;
      if (call === 2) return makeEntityPage(1000, 200);
      // Forced refresh re-fetches both loaded pages
      if ((params?.offset ?? 0) === 0) return makeEntityPage(0, ENTITIES_PAGE_SIZE);
      return makeEntityPage(1000, 150);
    });

    const p1 = ensureEntitiesQueryLoaded({ host: "node-a" });
    const p2 = ensureEntitiesQueryLoaded({ host: "node-a" });
    expect(entitiesSpy).toHaveBeenCalledTimes(1);

    pending.resolve(makeEntityPage(0, ENTITIES_PAGE_SIZE));
    await Promise.all([p1, p2]);
    expect(entitiesQueryCollection.toArray.length).toBe(1000);

    await loadMoreEntitiesQuery();
    expect(entitiesQueryCollection.toArray.length).toBe(1200);
    expect(fleetStore.entitiesQueryHasMore()).toBe(false);

    // Forced same-filter refresh re-fetches both pages and reflects pruned rows
    await ensureEntitiesQueryLoaded(undefined, true);
    expect(entitiesQueryCollection.toArray.length).toBe(1150);
    expect(entitiesSpy).toHaveBeenCalledTimes(4);
  });

  test("aborts in-flight entities query cleanly when authEpoch changes via updateSessionToken", async () => {
    const pending = deferred<EntityRecord[]>();
    vi.spyOn(fleetApi, "entities").mockImplementation(async () => pending.promise);

    const loadPromise = ensureEntitiesQueryLoaded({ host: "node-a" });
    updateSessionToken("rotated-token");

    pending.resolve([makeEntity(42, { host: "node-a", kind: "service" })]);
    await loadPromise;

    expect(fleetStore.entitiesQueryLoaded()).toBe(false);
    expect(fleetStore.entitiesQueryHasMore()).toBe(false);
    expect(fleetStore.knownEntityKinds()).toEqual([]);
    expect(entitiesQueryCollection.toArray.length).toBe(0);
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

function makeAnomaly(
  id: number,
  overrides: Partial<AnomalyRecord> = {},
): AnomalyRecord {
  const host = `node-${(id % 3) + 1}`;
  return {
    id,
    dedup_key: `dedup:${id}`,
    severity: id % 2 === 0 ? "warn" : "critical",
    category: id % 2 === 0 ? "resource" : "outage",
    host,
    entity_key: `service:svc-${id}`,
    title: `Anomaly #${id}`,
    summary: `Summary for #${id}`,
    evidence_json: "{}",
    state: "resolved",
    first_seen_at: 1700000000 + id,
    last_seen_at: 1700000100 + id,
    resolved_at: 1700000200 + id,
    acked_at: 0,
    snoozed_until: 0,
    ...overrides,
  };
}

function makeAnomalyPage(
  startId: number,
  count: number,
  overrides: Partial<AnomalyRecord> = {},
): AnomalyRecord[] {
  return Array.from({ length: count }, (_, i) => makeAnomaly(startId + i, overrides));
}

describe("fleetApi.anomalies filter and offset serialization", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("preserves backwards-compatible defaults and forwards optional filters and offset", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response("[]", {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    await fleetApi.anomalies("open");
    await fleetApi.anomalies("resolved", 200);
    await fleetApi.anomalies("resolved", 200, { offset: 0 });
    await fleetApi.anomalies("suppressed", 200, {
      severity: "critical",
      category: "outage",
      host: "node-a",
      offset: 400,
    });
    await fleetApi.anomalies("resolved", 200, { offset: -15 });
    await fleetApi.anomalies("resolved", 200, { offset: 200.8 });
    await fleetApi.anomalies("resolved", 200, { offset: Number.NaN });
    await fleetApi.anomalies("resolved", 200, { offset: Number.POSITIVE_INFINITY });

    const urls = fetchMock.mock.calls.map((call) => String(call[0]));
    expect(urls).toEqual([
      "/v1/anomalies?state=open&limit=1000",
      "/v1/anomalies?state=resolved&limit=200",
      "/v1/anomalies?state=resolved&limit=200&offset=0",
      "/v1/anomalies?state=suppressed&severity=critical&category=outage&host=node-a&limit=200&offset=400",
      "/v1/anomalies?state=resolved&limit=200&offset=0",
      "/v1/anomalies?state=resolved&limit=200&offset=200",
      "/v1/anomalies?state=resolved&limit=200",
      "/v1/anomalies?state=resolved&limit=200",
    ]);
  });
});

describe("ensureAnomalyStateLoaded and loadMoreAnomalyState server-filtered pagination", () => {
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

  test("forwards server-side filters and paginates resolved anomalies past 200 rows with deduplication", async () => {
    const activeOpen = makeAnomaly(1, { state: "active", host: "node-a", severity: "critical" });
    const anomaliesSpy = vi.spyOn(fleetApi, "anomalies").mockImplementation(async (state, _limit, params) => {
      if (state === "open") return [activeOpen];
      const offset = params?.offset ?? 0;
      if (offset === 0) {
        return makeAnomalyPage(1000, ANOMALY_STATE_PAGE_SIZE, {
          state: "resolved",
          host: "node-b",
          severity: "warn",
          category: "resource",
        });
      }
      if (offset === ANOMALY_STATE_PAGE_SIZE) {
        // Boundary shift: 2 IDs overlap with page 0
        return [
          makeAnomaly(1198, { state: "resolved", host: "node-b", severity: "warn", category: "resource" }),
          makeAnomaly(1199, { state: "resolved", host: "node-b", severity: "warn", category: "resource" }),
          ...makeAnomalyPage(1200, ANOMALY_STATE_PAGE_SIZE - 2, {
            state: "resolved",
            host: "node-b",
            severity: "warn",
            category: "resource",
          }),
        ];
      }
      return makeAnomalyPage(1398, 25, {
        state: "resolved",
        host: "node-b",
        severity: "warn",
        category: "resource",
      });
    });

    vi.spyOn(fleetApi, "healthz").mockResolvedValue({
      ...makeHealth(4),
      active_anomalies: 1,
      critical_anomalies: 1,
    });
    await refreshCore();

    await ensureAnomalyStateLoaded("resolved", {
      host: "node-b",
      severity: "warn",
      category: "resource",
    });
    expect(fleetStore.resolvedLoaded()).toBe(true);
    expect(fleetStore.resolvedHasMore()).toBe(true);
    expect(anomaliesCollection.toArray.filter((a) => a.state === "resolved").length).toBe(
      ANOMALY_STATE_PAGE_SIZE,
    );
    expect(anomaliesCollection.get(1)?.state).toBe("active");

    await loadMoreAnomalyState("resolved");
    expect(fleetStore.resolvedHasMore()).toBe(true);
    expect(anomaliesCollection.toArray.filter((a) => a.state === "resolved").length).toBe(
      ANOMALY_STATE_PAGE_SIZE * 2 - 2,
    );

    await loadMoreAnomalyState("resolved");
    expect(fleetStore.resolvedHasMore()).toBe(false);
    expect(anomaliesCollection.toArray.filter((a) => a.state === "resolved").length).toBe(
      ANOMALY_STATE_PAGE_SIZE * 2 - 2 + 25,
    );

    // Exhausted loadMoreAnomalyState is a no-op
    await loadMoreAnomalyState("resolved");

    const resolvedCalls = anomaliesSpy.mock.calls.filter(([state]) => state === "resolved");
    expect(resolvedCalls).toEqual([
      [
        "resolved",
        ANOMALY_STATE_PAGE_SIZE,
        { severity: "warn", category: "resource", host: "node-b", offset: 0 },
      ],
      [
        "resolved",
        ANOMALY_STATE_PAGE_SIZE,
        {
          severity: "warn",
          category: "resource",
          host: "node-b",
          offset: ANOMALY_STATE_PAGE_SIZE,
        },
      ],
      [
        "resolved",
        ANOMALY_STATE_PAGE_SIZE,
        {
          severity: "warn",
          category: "resource",
          host: "node-b",
          offset: ANOMALY_STATE_PAGE_SIZE * 2,
        },
      ],
    ]);
    // Open anomalies remain intact throughout resolved pagination
    expect(anomaliesCollection.get(1)?.state).toBe("active");
  });

  test("handles exact page-size multiple on suppressed tab by clearing hasMore on empty follow-up page", async () => {
    const anomaliesSpy = vi.spyOn(fleetApi, "anomalies").mockImplementation(async (state, _limit, params) => {
      if (state !== "suppressed") return [];
      if ((params?.offset ?? 0) === 0) {
        return makeAnomalyPage(2000, ANOMALY_STATE_PAGE_SIZE, {
          state: "suppressed",
          host: "node-a",
          category: "outage",
          suppressed_by: "maint-window",
        });
      }
      return [];
    });

    await ensureAnomalyStateLoaded("suppressed", { host: "node-a" });
    expect(fleetStore.suppressedLoaded()).toBe(true);
    expect(fleetStore.suppressedHasMore()).toBe(true);
    expect(anomaliesCollection.toArray.filter((a) => a.state === "suppressed").length).toBe(
      ANOMALY_STATE_PAGE_SIZE,
    );

    await loadMoreAnomalyState("suppressed");
    expect(fleetStore.suppressedHasMore()).toBe(false);
    expect(anomaliesCollection.toArray.filter((a) => a.state === "suppressed").length).toBe(
      ANOMALY_STATE_PAGE_SIZE,
    );
    expect(anomaliesSpy.mock.calls.filter(([s]) => s === "suppressed")).toHaveLength(2);
  });

  test("resets pagination on filter switch, preserves other states, and retains known facets", async () => {
    vi.spyOn(fleetApi, "anomalies").mockImplementation(async (state, _limit, params) => {
      if (state === "suppressed") {
        return [makeAnomaly(50, { state: "suppressed", host: "node-s", category: "security" })];
      }
      if (state === "resolved") {
        if (!params?.host && !params?.category) {
          return [
            makeAnomaly(101, { state: "resolved", host: "node-a", category: "outage" }),
            makeAnomaly(102, { state: "resolved", host: "node-b", category: "storage" }),
          ];
        }
        if (params?.host === "node-a") {
          return makeAnomalyPage(500, ANOMALY_STATE_PAGE_SIZE, {
            state: "resolved",
            host: "node-a",
            category: "outage",
          });
        }
        return [];
      }
      return [];
    });

    await ensureAnomalyStateLoaded("suppressed", {});
    await ensureAnomalyStateLoaded("resolved", {});
    expect(fleetStore.knownResolvedCategories()).toEqual(["outage", "storage"]);
    expect(fleetStore.knownResolvedHosts()).toEqual(["node-a", "node-b"]);
    expect(fleetStore.resolvedHasMore()).toBe(false);

    // Switching resolved filter replaces only resolved rows and preserves suppressed rows
    await ensureAnomalyStateLoaded("resolved", { host: "node-a" });
    expect(anomaliesCollection.toArray.filter((a) => a.state === "resolved").length).toBe(
      ANOMALY_STATE_PAGE_SIZE,
    );
    expect(anomaliesCollection.get(102)).toBeUndefined();
    expect(anomaliesCollection.get(50)?.state).toBe("suppressed");
    expect(fleetStore.resolvedHasMore()).toBe(true);
    expect(fleetStore.knownResolvedCategories()).toEqual(["outage", "storage"]);
    expect(fleetStore.knownResolvedHosts()).toEqual(["node-a", "node-b"]);

    await ensureAnomalyStateLoaded("resolved", { host: "node-c" });
    expect(anomaliesCollection.toArray.filter((a) => a.state === "resolved").length).toBe(0);
    expect(anomaliesCollection.get(50)?.state).toBe("suppressed");
    expect(fleetStore.resolvedHasMore()).toBe(false);
    expect(fleetStore.knownResolvedHosts()).toEqual(["node-a", "node-b"]);
  });

  test("discards stale out-of-order responses when filter switches supersede initial or pagination requests", async () => {
    const slowHostA = deferred<AnomalyRecord[]>();
    const slowPage1 = deferred<AnomalyRecord[]>();

    vi.spyOn(fleetApi, "anomalies").mockImplementation(async (state, _limit, params) => {
      if (state !== "resolved") return [];
      if (params?.host === "node-a" && (params?.offset ?? 0) === 0) {
        return slowHostA.promise;
      }
      if (params?.host === "node-b" && (params?.offset ?? 0) === 0) {
        return makeAnomalyPage(3000, ANOMALY_STATE_PAGE_SIZE, {
          state: "resolved",
          host: "node-b",
        });
      }
      if (params?.host === "node-b" && params?.offset === ANOMALY_STATE_PAGE_SIZE) {
        return slowPage1.promise;
      }
      return [makeAnomaly(9999, { state: "resolved", host: "node-c", category: "network" })];
    });

    const staleInitial = ensureAnomalyStateLoaded("resolved", { host: "node-a" });
    const freshInitial = ensureAnomalyStateLoaded("resolved", { host: "node-b" });
    await freshInitial;

    slowHostA.resolve([makeAnomaly(111, { state: "resolved", host: "node-a" })]);
    await staleInitial;
    expect(anomaliesCollection.toArray.filter((a) => a.state === "resolved").length).toBe(
      ANOMALY_STATE_PAGE_SIZE,
    );
    expect(anomaliesCollection.get(111)).toBeUndefined();
    expect(anomaliesCollection.get(3000)?.host).toBe("node-b");

    // Start loadMoreAnomalyState for node-b, then switch to node-c before page 1 resolves
    const staleMore = loadMoreAnomalyState("resolved");
    const switchToC = ensureAnomalyStateLoaded("resolved", { host: "node-c" });
    await switchToC;

    slowPage1.resolve(makeAnomalyPage(3200, 40, { state: "resolved", host: "node-b" }));
    await staleMore;

    expect(
      anomaliesCollection.toArray.filter((a) => a.state === "resolved").map((a) => a.id),
    ).toEqual([9999]);
    expect(fleetStore.resolvedHasMore()).toBe(false);
    expect(fleetStore.resolvedLoadingMore()).toBe(false);
  });

  test("reconciles multi-page active filter on refreshCore and protects open anomalies from stale pagination", async () => {
    const release = registerViewConsumer("resolved");
    try {
      let openRows: AnomalyRecord[] = [];
      let refreshPhase = 0;
      const slowPage2 = deferred<AnomalyRecord[]>();
      const resolvedRequests: Array<{ host?: string; offset?: number }> = [];

      vi.spyOn(fleetApi, "anomalies").mockImplementation(async (state, _limit, params) => {
        if (state === "open") return openRows;
        if (state !== "resolved") return [];
        resolvedRequests.push({ host: params?.host, offset: params?.offset });

        if (refreshPhase === 0) {
          if ((params?.offset ?? 0) === 0) {
            return makeAnomalyPage(4000, ANOMALY_STATE_PAGE_SIZE, {
              state: "resolved",
              host: "node-a",
            });
          }
          return makeAnomalyPage(4200, ANOMALY_STATE_PAGE_SIZE, {
            state: "resolved",
            host: "node-a",
          });
        }
        if (refreshPhase === 1) {
          // Page 2 in flight while refreshCore lands
          if (params?.offset === ANOMALY_STATE_PAGE_SIZE * 2) {
            return slowPage2.promise;
          }
        }
        // Post-refresh phase: anomaly 4401 re-opened, total resolved shrank to 410 rows
        if ((params?.offset ?? 0) === 0) {
          return makeAnomalyPage(4000, ANOMALY_STATE_PAGE_SIZE, {
            state: "resolved",
            host: "node-a",
          });
        }
        if (params?.offset === ANOMALY_STATE_PAGE_SIZE) {
          return makeAnomalyPage(4200, ANOMALY_STATE_PAGE_SIZE, {
            state: "resolved",
            host: "node-a",
          });
        }
        return makeAnomalyPage(4402, 10, {
          state: "resolved",
          host: "node-a",
        });
      });

      await ensureAnomalyStateLoaded("resolved", { host: "node-a" });
      await loadMoreAnomalyState("resolved");
      expect(anomaliesCollection.toArray.filter((a) => a.state === "resolved").length).toBe(400);
      expect(fleetStore.resolvedHasMore()).toBe(true);

      // Start loading page 2 while a core refresh lands and re-opens anomaly 4401
      refreshPhase = 1;
      const inFlightPage2 = loadMoreAnomalyState("resolved");

      openRows = [makeAnomaly(4401, { state: "active", host: "node-a", severity: "critical" })];
      vi.spyOn(fleetApi, "healthz").mockResolvedValue({
        ...makeHealth(4),
        active_anomalies: 1,
        critical_anomalies: 1,
      });
      await refreshCore();

      // refreshCore must not clobber in-flight loadMoreAnomalyState; anomaly 4401 is active
      expect(fleetStore.resolvedLoadingMore()).toBe(true);
      expect(anomaliesCollection.get(4401)?.state).toBe("active");

      // Now page 2 returns containing stale resolved 4401; it must not overwrite active 4401
      refreshPhase = 2;
      slowPage2.resolve([
        makeAnomaly(4401, { state: "resolved", host: "node-a" }),
        ...makeAnomalyPage(4402, 10, { state: "resolved", host: "node-a" }),
      ]);
      await inFlightPage2;

      // Wait for the stale post-loadMore refresh microtasks to settle
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();

      expect(anomaliesCollection.get(4401)?.state).toBe("active");
      expect(anomaliesCollection.toArray.filter((a) => a.state === "resolved").length).toBe(410);
      expect(fleetStore.resolvedHasMore()).toBe(false);
      // Every resolved request forwarded host=node-a
      expect(resolvedRequests.every((r) => r.host === "node-a")).toBe(true);
    } finally {
      release();
    }
  });

  test("cancels stale ensureAnomalyStateLoaded when a newer refreshCore lands mid-flight", async () => {
    const staleSuppressed = deferred<AnomalyRecord[]>();
    let openRows: AnomalyRecord[] = [];

    vi.spyOn(fleetApi, "anomalies").mockImplementation(async (state) => {
      if (state === "open") return openRows;
      if (state === "suppressed") return staleSuppressed.promise;
      return [];
    });

    const slowFetch = ensureAnomalyStateLoaded("suppressed", { host: "node-a" });

    // Core refresh runs mid-flight and re-opens anomaly 88 as active
    openRows = [makeAnomaly(88, { state: "active", host: "node-a", severity: "critical" })];
    vi.spyOn(fleetApi, "healthz").mockResolvedValue({
      ...makeHealth(2),
      active_anomalies: 1,
      critical_anomalies: 1,
    });
    await refreshCore();
    expect(anomaliesCollection.get(88)?.state).toBe("active");

    // Stale suppressed response containing 88 must be discarded without overwriting active state
    staleSuppressed.resolve([makeAnomaly(88, { state: "suppressed", host: "node-a" })]);
    await slowFetch;

    expect(anomaliesCollection.get(88)?.state).toBe("active");
    expect(fleetStore.suppressedLoaded()).toBe(false);
    expect(fleetStore.suppressedLoading()).toBe(false);
  });

  test("deduplicates concurrent non-forced calls and aborts cleanly on authEpoch change", async () => {
    const pending = deferred<AnomalyRecord[]>();
    const anomaliesSpy = vi.spyOn(fleetApi, "anomalies").mockImplementation(async (state) => {
      if (state === "suppressed") return pending.promise;
      return [];
    });

    const p1 = ensureAnomalyStateLoaded("suppressed", { category: "security" });
    const p2 = ensureAnomalyStateLoaded("suppressed", { category: "security" });
    expect(anomaliesSpy.mock.calls.filter(([s]) => s === "suppressed")).toHaveLength(1);

    updateSessionToken("rotated-token");
    pending.resolve([makeAnomaly(77, { state: "suppressed", category: "security" })]);
    await Promise.all([p1, p2]);

    expect(fleetStore.suppressedLoaded()).toBe(false);
    expect(fleetStore.suppressedHasMore()).toBe(false);
    expect(fleetStore.knownSuppressedCategories()).toEqual([]);
    expect(anomaliesCollection.toArray.filter((a) => a.state === "suppressed").length).toBe(0);
  });
});
