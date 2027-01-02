import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import commandPaletteSource from "./CommandPalette.tsx?raw";
import {
  COMMAND_PALETTE_ENTITY_DEBOUNCE_MS,
  COMMAND_PALETTE_ENTITY_LIMIT,
  COMMAND_PALETTE_GROUP_LIMITS,
  buildCommandItems,
  createCommandEntitySearch,
} from "./CommandPalette";
import { fleetApi } from "../lib/api";
import type { AnomalyRecord, EntityRecord, SourceRecord } from "../lib/types";

function makeAnomaly(index: number, overrides: Partial<AnomalyRecord> = {}): AnomalyRecord {
  return {
    id: index + 1,
    dedup_key: `dedup-${index}`,
    severity: index % 2 === 0 ? "critical" : "warn",
    category: "outage",
    host: "node-a",
    entity_key: `service:worker-${index}`,
    title: `worker-${index} down on node-a`,
    summary: `service worker-${index} failed health check`,
    evidence_json: "{}",
    state: "active",
    first_seen_at: 1700000000 + index,
    last_seen_at: 1700000100 + index,
    resolved_at: 0,
    acked_at: 0,
    snoozed_until: 0,
    ...overrides,
  };
}

function makeEntity(index: number, overrides: Partial<EntityRecord> = {}): EntityRecord {
  return {
    host: "node-a",
    entity_key: `service:entity-${index}`,
    source_id: "services@node-a",
    kind: "service",
    payload_json: `{"index":${index}}`,
    payload_hash: `hash-${index}`,
    first_seen_at: 1700000000 + index,
    last_seen_at: 1700000100 + index,
    updated_at: 1700000100 + index,
    ...overrides,
  };
}

function makeSource(host: string): Pick<SourceRecord, "host"> {
  return { host };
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

function noopHandlers() {
  return {
    navigateTo: vi.fn(),
    refreshCore: vi.fn(),
    openAuthDialog: vi.fn(),
    toggleTheme: vi.fn(),
    openInspector: vi.fn(),
  };
}

describe("CommandPalette eager preload removal", () => {
  test("does not import or call ensureEntitiesLoaded", () => {
    expect(commandPaletteSource).not.toContain("ensureEntitiesLoaded");
  });
});

describe("buildCommandItems per-group budgeting and entity merging", () => {
  test("does not starve matching entities when >=32 anomalies match the same query", () => {
    const anomalies = Array.from({ length: 50 }, (_, i) =>
      makeAnomaly(i, { host: "node-a", entity_key: `service:node-a-svc-${i}` }),
    );
    const remoteEntities = Array.from({ length: 6 }, (_, i) =>
      makeEntity(5001 + i, {
        host: "node-a",
        entity_key: `service:deep-row-${5001 + i}`,
      }),
    );

    const items = buildCommandItems({
      query: "node-a",
      theme: "dark",
      sources: [makeSource("node-a"), makeSource("node-b")],
      anomalies,
      cachedEntities: [],
      remoteEntities,
      ...noopHandlers(),
    });

    const hostItems = items.filter((i) => i.group === "Hosts");
    const anomalyItems = items.filter((i) => i.group === "Anomalies");
    const entityItems = items.filter((i) => i.group === "Entities");

    expect(hostItems.map((i) => i.title)).toEqual(["node-a"]);
    expect(anomalyItems).toHaveLength(COMMAND_PALETTE_GROUP_LIMITS.anomalies);
    expect(entityItems).toHaveLength(6);
    expect(entityItems.map((i) => i.title)).toEqual(
      remoteEntities.map((e) => e.entity_key),
    );
  });

  test("caps hosts and anomalies independently so large host fleets cannot starve anomalies or entities", () => {
    const sources = Array.from({ length: 25 }, (_, i) =>
      makeSource(`node-${String(i + 1).padStart(2, "0")}`),
    );
    const anomalies = Array.from({ length: 40 }, (_, i) =>
      makeAnomaly(i, { host: "node-01", title: `node issue ${i}` }),
    );
    const cachedEntities = Array.from({ length: 20 }, (_, i) =>
      makeEntity(i, { host: "node-01", entity_key: `service:node-worker-${i}` }),
    );

    const items = buildCommandItems({
      query: "node",
      theme: "dark",
      sources,
      anomalies,
      cachedEntities,
      remoteEntities: [],
      ...noopHandlers(),
    });

    expect(items.filter((i) => i.group === "Hosts")).toHaveLength(
      COMMAND_PALETTE_GROUP_LIMITS.hosts,
    );
    expect(items.filter((i) => i.group === "Anomalies")).toHaveLength(
      COMMAND_PALETTE_GROUP_LIMITS.anomalies,
    );
    expect(items.filter((i) => i.group === "Entities")).toHaveLength(
      COMMAND_PALETTE_GROUP_LIMITS.entities,
    );
  });

  test("skips entities for <2-char queries and omits resolved anomalies", () => {
    const anomalies = [
      makeAnomaly(0, { state: "resolved", title: "resolved alert" }),
      makeAnomaly(1, { state: "active", title: "active alert" }),
    ];
    const cachedEntities = [makeEntity(0, { entity_key: "service:alert-daemon" })];

    const emptyQueryItems = buildCommandItems({
      query: "",
      theme: "light",
      sources: [makeSource("node-a")],
      anomalies,
      cachedEntities,
      remoteEntities: cachedEntities,
      ...noopHandlers(),
    });
    expect(emptyQueryItems.filter((i) => i.group === "Anomalies")).toHaveLength(1);
    expect(emptyQueryItems.filter((i) => i.group === "Entities")).toHaveLength(0);

    const singleCharItems = buildCommandItems({
      query: "a",
      theme: "light",
      sources: [makeSource("node-a")],
      anomalies,
      cachedEntities,
      remoteEntities: cachedEntities,
      ...noopHandlers(),
    });
    expect(singleCharItems.filter((i) => i.group === "Entities")).toHaveLength(0);
  });

  test("prefers server results (including payload matches beyond row 5000), deduplicates, and supplements with cached hits", () => {
    const shared = makeEntity(1, {
      host: "node-a",
      entity_key: "service:postgres-primary",
      source_id: "services@node-a",
    });
    const remotePayloadHit = makeEntity(5400, {
      host: "node-z",
      entity_key: "database:wal-archive",
      source_id: "postgres@node-z",
      payload_json: '{"detail":"postgres-primary replica lag"}',
    });
    const cachedOnlyHit = makeEntity(2, {
      host: "node-b",
      entity_key: "service:postgres-backup",
      source_id: "services@node-b",
    });
    const handlers = noopHandlers();

    const items = buildCommandItems({
      query: "postgres",
      theme: "dark",
      sources: [],
      anomalies: [],
      cachedEntities: [shared, cachedOnlyHit],
      remoteEntities: [remotePayloadHit, shared],
      ...handlers,
    });

    const entityItems = items.filter((i) => i.group === "Entities");
    expect(entityItems.map((i) => i.title)).toEqual([
      "database:wal-archive",
      "service:postgres-primary",
      "service:postgres-backup",
    ]);

    entityItems[0].run();
    expect(handlers.openInspector).toHaveBeenCalledWith({
      host: "node-z",
      key: "database:wal-archive",
      sourceId: "postgres@node-z",
    });
  });

  test("caps merged server + cached entities at COMMAND_PALETTE_ENTITY_LIMIT", () => {
    const remote = Array.from({ length: 15 }, (_, i) =>
      makeEntity(5000 + i, { entity_key: `service:remote-db-${i}` }),
    );
    const cached = Array.from({ length: 10 }, (_, i) =>
      makeEntity(i, { entity_key: `service:cached-db-${i}` }),
    );

    const items = buildCommandItems({
      query: "db",
      theme: "dark",
      sources: [],
      anomalies: [],
      cachedEntities: cached,
      remoteEntities: remote,
      ...noopHandlers(),
    });

    const entityItems = items.filter((i) => i.group === "Entities");
    expect(entityItems).toHaveLength(COMMAND_PALETTE_ENTITY_LIMIT);
    expect(entityItems[0].title).toBe("service:remote-db-0");
    expect(entityItems[COMMAND_PALETTE_ENTITY_LIMIT - 1].title).toBe(
      `service:remote-db-${COMMAND_PALETTE_ENTITY_LIMIT - 1}`,
    );
  });
});

describe("createCommandEntitySearch debouncing and stale-response suppression", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  test("does not query on reset or <2-char input, and debounces rapid typing into one /v1/entities lookup", async () => {
    vi.useFakeTimers();
    const fetchEntities = vi.fn(async () => [
      makeEntity(5005, { entity_key: "service:nginx-5005" }),
    ]);
    const results: Array<{ rows: EntityRecord[]; query: string }> = [];
    const loadingStates: boolean[] = [];

    const ctrl = createCommandEntitySearch({
      fetchEntities,
      onResults: (rows, query) => results.push({ rows, query }),
      onLoadingChange: (loading) => loadingStates.push(loading),
    });

    ctrl.reset();
    ctrl.search("");
    ctrl.search("n");
    await vi.advanceTimersByTimeAsync(COMMAND_PALETTE_ENTITY_DEBOUNCE_MS * 2);
    expect(fetchEntities).not.toHaveBeenCalled();

    ctrl.search("ng");
    await vi.advanceTimersByTimeAsync(COMMAND_PALETTE_ENTITY_DEBOUNCE_MS - 50);
    ctrl.search("ngi");
    await vi.advanceTimersByTimeAsync(COMMAND_PALETTE_ENTITY_DEBOUNCE_MS - 50);
    ctrl.search("nginx");
    expect(fetchEntities).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(COMMAND_PALETTE_ENTITY_DEBOUNCE_MS);
    await Promise.resolve();

    expect(fetchEntities).toHaveBeenCalledTimes(1);
    expect(fetchEntities).toHaveBeenCalledWith(
      { q: "nginx", limit: COMMAND_PALETTE_ENTITY_LIMIT },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(results.at(-1)).toEqual({
      query: "nginx",
      rows: [expect.objectContaining({ entity_key: "service:nginx-5005" })],
    });
    expect(loadingStates.at(-1)).toBe(false);

    // Trailing whitespace produces the same trimmed query and does not refetch.
    ctrl.search("nginx  ");
    await vi.advanceTimersByTimeAsync(COMMAND_PALETTE_ENTITY_DEBOUNCE_MS);
    expect(fetchEntities).toHaveBeenCalledTimes(1);

    ctrl.dispose();
  });

  test("suppresses stale out-of-order responses and aborts superseded requests", async () => {
    vi.useFakeTimers();
    const first = deferred<EntityRecord[]>();
    const second = deferred<EntityRecord[]>();
    const signals: Array<AbortSignal | undefined> = [];

    const fetchEntities = vi.fn(
      (params: { q: string; limit: number }, init?: { signal?: AbortSignal }) => {
        signals.push(init?.signal);
        return params.q === "alpha" ? first.promise : second.promise;
      },
    );

    let latestRows: EntityRecord[] = [];
    let latestQuery = "";
    let loading = false;

    const ctrl = createCommandEntitySearch({
      fetchEntities,
      onResults: (rows, query) => {
        latestRows = rows;
        latestQuery = query;
      },
      onLoadingChange: (v) => {
        loading = v;
      },
    });

    ctrl.search("alpha");
    await vi.advanceTimersByTimeAsync(COMMAND_PALETTE_ENTITY_DEBOUNCE_MS);
    expect(fetchEntities).toHaveBeenCalledTimes(1);
    expect(signals[0]?.aborted).toBe(false);
    expect(loading).toBe(true);

    // Supersede with a newer query before the first response arrives.
    ctrl.search("beta");
    expect(signals[0]?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(COMMAND_PALETTE_ENTITY_DEBOUNCE_MS);
    expect(fetchEntities).toHaveBeenCalledTimes(2);
    expect(signals[1]?.aborted).toBe(false);

    // Newer query resolves first.
    second.resolve([makeEntity(5010, { entity_key: "service:beta-5010" })]);
    await Promise.resolve();
    await Promise.resolve();
    expect(latestQuery).toBe("beta");
    expect(latestRows.map((r) => r.entity_key)).toEqual(["service:beta-5010"]);
    expect(loading).toBe(false);

    // Stale first query resolves late (ignoring AbortSignal) and must be discarded.
    first.resolve([makeEntity(1, { entity_key: "service:alpha-stale" })]);
    await Promise.resolve();
    await Promise.resolve();
    expect(latestQuery).toBe("beta");
    expect(latestRows.map((r) => r.entity_key)).toEqual(["service:beta-5010"]);
    expect(loading).toBe(false);

    ctrl.dispose();
  });

  test("cancels in-flight search on reset (palette close) and ignores late resolution", async () => {
    vi.useFakeTimers();
    const pending = deferred<EntityRecord[]>();
    let capturedSignal: AbortSignal | undefined;

    const ctrl = createCommandEntitySearch({
      fetchEntities: (_params, init) => {
        capturedSignal = init?.signal;
        return pending.promise;
      },
      onResults: (rows, query) => {
        latest = { rows, query };
      },
      onLoadingChange: (v) => {
        loading = v;
      },
    });

    let latest: { rows: EntityRecord[]; query: string } = { rows: [], query: "" };
    let loading = false;

    ctrl.search("worker");
    await vi.advanceTimersByTimeAsync(COMMAND_PALETTE_ENTITY_DEBOUNCE_MS);
    expect(capturedSignal?.aborted).toBe(false);
    expect(loading).toBe(true);

    // Closing the palette resets the controller.
    ctrl.reset();
    expect(capturedSignal?.aborted).toBe(true);
    expect(loading).toBe(false);
    expect(latest).toEqual({ rows: [], query: "" });

    // Late resolution must not repopulate closed palette state.
    pending.resolve([makeEntity(5020, { entity_key: "service:worker-5020" })]);
    await Promise.resolve();
    await Promise.resolve();
    expect(latest).toEqual({ rows: [], query: "" });
    expect(loading).toBe(false);

    ctrl.dispose();
  });

  test("clears loading state cleanly on fetch errors and passes query + signal through fleetApi.entities", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response(JSON.stringify([makeEntity(5999, { entity_key: "service:beyond-5000" })]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    let latest: { rows: EntityRecord[]; query: string } = { rows: [], query: "" };
    let loading = false;

    const ctrl = createCommandEntitySearch({
      fetchEntities: (params, init) => fleetApi.entities(params, init),
      onResults: (rows, query) => {
        latest = { rows, query };
      },
      onLoadingChange: (v) => {
        loading = v;
      },
    });

    ctrl.search("beyond-5000");
    await vi.advanceTimersByTimeAsync(COMMAND_PALETTE_ENTITY_DEBOUNCE_MS);
    await Promise.resolve();
    await Promise.resolve();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toBe("/v1/entities?q=beyond-5000&limit=12");
    expect((fetchMock.mock.calls[0][1] as RequestInit | undefined)?.signal).toBeInstanceOf(
      AbortSignal,
    );
    expect(latest.query).toBe("beyond-5000");
    expect(latest.rows.map((r) => r.entity_key)).toEqual(["service:beyond-5000"]);
    expect(loading).toBe(false);

    fetchMock.mockImplementationOnce(async () => new Response("server error", { status: 500 }));
    ctrl.search("failing-query");
    await vi.advanceTimersByTimeAsync(COMMAND_PALETTE_ENTITY_DEBOUNCE_MS);
    await Promise.resolve();
    await Promise.resolve();

    expect(latest).toEqual({ rows: [], query: "failing-query" });
    expect(loading).toBe(false);

    ctrl.dispose();
  });
});
