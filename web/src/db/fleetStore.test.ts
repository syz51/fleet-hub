import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import {
  ENTITIES_MAX_CLIENT_ROWS,
  ENTITIES_PAGE_SIZE,
  ensureEntitiesLoaded,
  entitiesCollection,
  fleetStore,
  isEntitiesTruncated,
  refreshCore,
  updateSessionToken,
} from "./fleetStore";
import { fleetApi } from "../lib/api";
import type { EntityRecord, HealthResponse } from "../lib/types";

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
