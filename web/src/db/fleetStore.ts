import { createSignal } from "solid-js";
import {
  createCollection,
  localOnlyCollectionOptions,
  type Collection,
} from "@tanstack/db";
import { ApiError, fleetApi, formatApiError, getStoredToken, setStoredToken } from "../lib/api";
import { startFleetEventStream } from "../lib/sse";
import type {
  AnomalyRecord,
  EntityRecord,
  HealthResponse,
  SourceRecord,
  SseDeltaEvent,
  StreamConnectionMode,
  ThemePreference,
  TransitionRecord,
} from "../lib/types";

export interface SourceKeyedRecord extends SourceRecord {
  _pk: string;
}

export interface EntityKeyedRecord extends EntityRecord {
  _pk: string;
}

// Normalized TanStack DB collections (differential dataflow client store)
export const anomaliesCollection = createCollection(
  localOnlyCollectionOptions<AnomalyRecord>({
    id: "anomalies",
    getKey: (a) => a.id,
  }),
);

export const sourcesCollection = createCollection(
  localOnlyCollectionOptions<SourceKeyedRecord>({
    id: "sources",
    getKey: (s) => s._pk,
  }),
);

export const entitiesCollection = createCollection(
  localOnlyCollectionOptions<EntityKeyedRecord>({
    id: "entities",
    getKey: (e) => e._pk,
  }),
);

export const diffsCollection = createCollection(
  localOnlyCollectionOptions<TransitionRecord>({
    id: "diffs",
    getKey: (t) => t.id,
  }),
);

function shallowEqualRecord(a: object, b: object): boolean {
  const recA = a as Record<string, unknown>;
  const recB = b as Record<string, unknown>;
  const keysB = Object.keys(recB);
  for (const k of keysB) {
    if (!Object.is(recA[k], recB[k])) return false;
  }
  return true;
}

function syncCollection<T extends object, K extends string | number>(
  collection: Collection<T, K>,
  nextRows: T[],
  getKey: (item: T) => K,
): void {
  const nextKeys = new Set<K>();
  const toInsert: T[] = [];
  const toUpdateKeys: K[] = [];
  const toUpdateRows = new Map<K, T>();

  for (const row of nextRows) {
    const k = getKey(row);
    nextKeys.add(k);
    const existing = collection.get(k);
    if (existing) {
      if (!shallowEqualRecord(existing, row)) {
        toUpdateKeys.push(k);
        toUpdateRows.set(k, row);
      }
    } else {
      toInsert.push(row);
    }
  }

  const toDelete: K[] = [];
  for (const existing of collection.toArray) {
    const k = getKey(existing);
    if (!nextKeys.has(k)) {
      toDelete.push(k);
    }
  }

  if (toInsert.length > 0) collection.insert(toInsert);
  if (toUpdateKeys.length > 0) {
    collection.update(toUpdateKeys, (drafts) => {
      for (let i = 0; i < toUpdateKeys.length; i++) {
        const nextRow = toUpdateRows.get(toUpdateKeys[i]);
        if (nextRow) Object.assign(drafts[i], nextRow);
      }
    });
  }
  if (toDelete.length > 0) collection.delete(toDelete);
}

const THEME_STORAGE_KEY = "fleet_hub_theme";

function loadInitialTheme(): ThemePreference {
  try {
    const v = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (v === "light" || v === "dark" || v === "system") return v;
  } catch {
    // ignore
  }
  return "dark";
}

function applyTheme(pref: ThemePreference): void {
  if (typeof document === "undefined") return;
  const resolved =
    pref === "system"
      ? window.matchMedia?.("(prefers-color-scheme: light)").matches
        ? "light"
        : "dark"
      : pref;
  document.documentElement.dataset.theme = resolved;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute("content", resolved === "light" ? "#f6f7f9" : "#0d1117");
  }
}

// Global reactive signals (Solid 2.0)
const [health, setHealth] = createSignal<HealthResponse | null>(null);
const [streamMode, setStreamMode] = createSignal<StreamConnectionMode>("connecting");
const [lastSyncAt, setLastSyncAt] = createSignal<number>(0);
const [lastEventSeq, setLastEventSeq] = createSignal<number>(0);
const [errorMessage, setErrorMessage] = createSignal<string>("");
const [authStatus, setAuthStatus] = createSignal<"ok" | "needs_token" | "forbidden">("ok");
const [hasToken, setHasToken] = createSignal<boolean>(Boolean(getStoredToken()));
const [authDialogOpen, setAuthDialogOpen] = createSignal<boolean>(false);
const [commandOpen, setCommandOpen] = createSignal<boolean>(false);
const [nowSecs, setNowSecs] = createSignal<number>(Math.floor(Date.now() / 1000));
const [bootLoading, setBootLoading] = createSignal<boolean>(true);
const [refreshing, setRefreshing] = createSignal<boolean>(false);
const [entitiesLoaded, setEntitiesLoaded] = createSignal<boolean>(false);
const [diffsLoaded, setDiffsLoaded] = createSignal<boolean>(false);
const [theme, setThemeSignal] = createSignal<ThemePreference>(loadInitialTheme());

export interface InspectorTarget {
  host: string;
  key: string;
  sourceId?: string;
}

const [inspectorTarget, setInspectorTarget] = createSignal<InspectorTarget | null>(null);

export const CLOCK_TICK_MS = 5_000;

export function computeStaleSourceKey(
  sources: readonly SourceKeyedRecord[],
  nowSecs: number,
): string {
  const stale: string[] = [];
  for (const s of sources) {
    if (nowSecs - s.last_seen_at > s.expected_interval_secs + 30) {
      stale.push(s._pk);
    }
  }
  stale.sort();
  return stale.join("\0");
}

export function sortSourceKeys(
  sources: readonly SourceKeyedRecord[],
  staleKey: string,
): string[] {
  const staleSet = new Set(staleKey ? staleKey.split("\0") : []);
  return [...sources]
    .sort((a, b) => {
      const aStale = staleSet.has(a._pk) ? 1 : 0;
      const bStale = staleSet.has(b._pk) ? 1 : 0;
      if (aStale !== bStale) return bStale - aStale;
      return a.host.localeCompare(b.host) || a.source_id.localeCompare(b.source_id);
    })
    .map((s) => s._pk);
}

/**
 * Returns true when an incoming SSE `ingest` delta represents a pure collector
 * heartbeat: zero entity transitions, unchanged health counts, and a source
 * already cached in `sourcesCollection`. In that case we update source freshness
 * in place and skip full `/v1/anomalies` + `/v1/entities` refetches.
 */
export function isHeartbeatOnlyIngest(
  ev: SseDeltaEvent,
  prevHealth: HealthResponse | null,
  hasKnownSource: boolean,
): boolean {
  if (ev.kind !== "ingest") return false;
  if ((ev.transitions ?? 0) > 0) return false;
  if (!prevHealth) return false;
  if (!ev.host || !ev.source_id || !hasKnownSource) return false;
  return (
    ev.active_anomalies === prevHealth.active_anomalies &&
    ev.critical_anomalies === prevHealth.critical_anomalies &&
    ev.sources_count === prevHealth.sources_count &&
    ev.entities_count === prevHealth.entities_count
  );
}

let sseHandle: { stop: () => void; reconnectNow: () => void } | null = null;
let pollTimer: ReturnType<typeof setInterval> | null = null;
let clockTimer: ReturnType<typeof setInterval> | null = null;
let deltaDebounce: ReturnType<typeof setTimeout> | null = null;
let pendingDeltaTransitions = false;
let visibilityHandler: (() => void) | null = null;
let initialized = false;
let authEpoch = 0;
let coreRefreshSeq = 0;

function clearAllCachedFleetData(): void {
  syncCollection(anomaliesCollection, [], (a) => a.id);
  syncCollection(sourcesCollection, [], (s) => s._pk);
  syncCollection(entitiesCollection, [], (e) => e._pk);
  syncCollection(diffsCollection, [], (t) => t.id);
  setEntitiesLoaded(false);
  setDiffsLoaded(false);
  setInspectorTarget(null);
  setHealth(null);
}

export function setTheme(next: ThemePreference): void {
  setThemeSignal(next);
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, next);
  } catch {
    // ignore
  }
  applyTheme(next);
}

export function updateSessionToken(token: string): void {
  authEpoch += 1;
  setStoredToken(token);
  const present = Boolean(token.trim());
  setHasToken(present);
  setAuthStatus("ok");
  setErrorMessage("");
  clearAllCachedFleetData();
  sseHandle?.reconnectNow();
  void refreshCore();
}

export async function refreshCore(): Promise<void> {
  const epoch = authEpoch;
  const reqSeq = ++coreRefreshSeq;
  setRefreshing(true);
  try {
    const [hz, openList, suppressedList, resolvedList, srcList] = await Promise.all([
      fleetApi.healthz(),
      fleetApi.anomalies("open", 1000),
      fleetApi.anomalies("suppressed", 200),
      fleetApi.anomalies("resolved", 200),
      fleetApi.sources(),
    ]);
    // Discard stale responses superseded by a newer refresh or token change.
    if (epoch !== authEpoch || reqSeq !== coreRefreshSeq) return;

    setHealth(hz);
    setAuthStatus("ok");
    setErrorMessage("");

    // Deduplicate across open/suppressed/resolved by id while keeping latest state.
    const byId = new Map<number, AnomalyRecord>();
    for (const a of [...resolvedList, ...suppressedList, ...openList]) {
      byId.set(a.id, a);
    }
    syncCollection(anomaliesCollection, Array.from(byId.values()), (a) => a.id);
    syncCollection(
      sourcesCollection,
      srcList.map((s) => ({ ...s, _pk: `${s.host}::${s.source_id}` })),
      (s) => s._pk,
    );
    setLastSyncAt(Math.floor(Date.now() / 1000));
  } catch (err) {
    if (epoch !== authEpoch || reqSeq !== coreRefreshSeq) return;
    if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
      setAuthStatus(err.status === 401 ? "needs_token" : "forbidden");
      setErrorMessage(formatApiError("Unable to load fleet state", err));
      if (err.status === 401) {
        clearAllCachedFleetData();
      }
    } else {
      setErrorMessage(formatApiError("Failed to refresh fleet-hub", err));
    }
  } finally {
    if (reqSeq === coreRefreshSeq) {
      setBootLoading(false);
      setRefreshing(false);
    }
  }
}

export async function ensureEntitiesLoaded(force = false): Promise<void> {
  if (entitiesLoaded() && !force) return;
  const epoch = authEpoch;
  try {
    const rows = await fleetApi.entities({ limit: 1500 });
    if (epoch !== authEpoch) return;
    syncCollection(
      entitiesCollection,
      rows.map((e) => ({ ...e, _pk: `${e.host}::${e.source_id}::${e.entity_key}` })),
      (e) => e._pk,
    );
    setEntitiesLoaded(true);
  } catch (err) {
    if (epoch !== authEpoch) return;
    if (err instanceof ApiError && err.status === 401) {
      setAuthStatus("needs_token");
      clearAllCachedFleetData();
    }
    setErrorMessage(formatApiError("Failed to load entities", err));
  }
}

export async function ensureDiffsLoaded(force = false): Promise<void> {
  if (diffsLoaded() && !force) return;
  const epoch = authEpoch;
  try {
    const rows = await fleetApi.diffs({ limit: 150 });
    if (epoch !== authEpoch) return;
    syncCollection(diffsCollection, rows, (t) => t.id);
    setDiffsLoaded(true);
  } catch (err) {
    if (epoch !== authEpoch) return;
    if (err instanceof ApiError && err.status === 401) {
      setAuthStatus("needs_token");
      clearAllCachedFleetData();
    }
    setErrorMessage(formatApiError("Failed to load recent diffs", err));
  }
}

export async function mutateAnomaly(
  id: number,
  action: "ack" | "snooze" | "resolve",
  durationSecs = 3600,
): Promise<boolean> {
  const prev = anomaliesCollection.get(id);
  const now = Math.floor(Date.now() / 1000);
  // Instant optimistic TanStack DB update
  if (prev) {
    anomaliesCollection.update(id, (draft) => {
      if (action === "ack") {
        draft.state = "acked";
        draft.acked_at = now;
      } else if (action === "snooze") {
        draft.state = "snoozed";
        draft.snoozed_until = now + durationSecs;
      } else if (action === "resolve") {
        draft.state = "resolved";
        draft.resolved_at = now;
      }
    });
  }
  try {
    await fleetApi.anomalyAction(id, action, durationSecs);
    setErrorMessage("");
    void refreshCore();
    return true;
  } catch (err) {
    // Roll back optimistic state on error
    if (prev) {
      anomaliesCollection.update(id, (draft) => {
        Object.assign(draft, prev);
      });
    }
    if (err instanceof ApiError && err.status === 401) {
      setAuthDialogOpen(true);
    }
    setErrorMessage(formatApiError(`Action '${action}' failed`, err));
    return false;
  }
}

export async function retireSourceAction(host: string, sourceId: string): Promise<boolean> {
  try {
    await fleetApi.retireSource(host, sourceId);
    await refreshCore();
    if (entitiesLoaded()) await ensureEntitiesLoaded(true);
    return true;
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      setAuthDialogOpen(true);
    }
    setErrorMessage(formatApiError("Retire source failed", err));
    return false;
  }
}

function scheduleDeltaRefresh(hasTransitions: boolean): void {
  pendingDeltaTransitions = pendingDeltaTransitions || hasTransitions;
  if (deltaDebounce !== null) clearTimeout(deltaDebounce);
  deltaDebounce = setTimeout(() => {
    const refreshDiffs = pendingDeltaTransitions;
    pendingDeltaTransitions = false;
    deltaDebounce = null;
    void refreshCore();
    if (entitiesLoaded()) void ensureEntitiesLoaded(true);
    if (diffsLoaded() && refreshDiffs) void ensureDiffsLoaded(true);
  }, 220);
}

export function initFleetStore(): void {
  if (initialized) return;
  initialized = true;
  applyTheme(theme());

  if (typeof window !== "undefined") {
    window.matchMedia?.("(prefers-color-scheme: light)").addEventListener("change", () => {
      if (theme() === "system") applyTheme("system");
    });
  }

  void refreshCore();

  sseHandle = startFleetEventStream({
    onMode(mode) {
      setStreamMode(mode);
    },
    onHello(ev) {
      setLastEventSeq(ev.seq);
      setHealth({
        ok: true,
        version: ev.version,
        sources_count: ev.sources_count,
        entities_count: ev.entities_count,
        active_anomalies: ev.active_anomalies,
        critical_anomalies: ev.critical_anomalies,
      });
    },
    onDelta(ev) {
      const prevHealth = health();
      setLastEventSeq(ev.seq);
      setHealth((prev) => ({
        ok: true,
        version: prev?.version ?? "0.3.0",
        sources_count: ev.sources_count,
        entities_count: ev.entities_count,
        active_anomalies: ev.active_anomalies,
        critical_anomalies: ev.critical_anomalies,
      }));

      const srcPk = ev.host && ev.source_id ? `${ev.host}::${ev.source_id}` : "";
      const existingSource = srcPk ? sourcesCollection.get(srcPk) : undefined;
      if (isHeartbeatOnlyIngest(ev, prevHealth, existingSource !== undefined)) {
        if (existingSource && ev.ts > existingSource.last_seen_at) {
          sourcesCollection.update(srcPk, (draft) => {
            draft.last_seen_at = ev.ts;
          });
        }
        setLastSyncAt(Math.floor(Date.now() / 1000));
        return;
      }

      scheduleDeltaRefresh((ev.transitions ?? 0) > 0);
    },
    onAuthError(status) {
      setAuthStatus(status === 401 ? "needs_token" : "forbidden");
    },
  });

  // Fallback polling only when SSE is not actively live (15s visible / 60s background tab).
  pollTimer = setInterval(() => {
    if (streamMode() === "live" || streamMode() === "auth_required") return;
    if (typeof document !== "undefined" && document.hidden) {
      const elapsed = Math.floor(Date.now() / 1000) - lastSyncAt();
      if (elapsed < 60) return;
    }
    void refreshCore();
  }, 15_000);

  // Shared throttled clock (5s) updates relative timestamps with minimal idle layout churn.
  clockTimer = setInterval(() => {
    if (typeof document !== "undefined" && document.hidden) return;
    setNowSecs(Math.floor(Date.now() / 1000));
  }, CLOCK_TICK_MS);

  if (typeof document !== "undefined") {
    visibilityHandler = () => {
      if (!document.hidden) {
        setNowSecs(Math.floor(Date.now() / 1000));
      }
    };
    document.addEventListener("visibilitychange", visibilityHandler);
  }
}

export function disposeFleetStore(): void {
  sseHandle?.stop();
  sseHandle = null;
  if (pollTimer !== null) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  if (clockTimer !== null) {
    clearInterval(clockTimer);
    clockTimer = null;
  }
  if (deltaDebounce !== null) {
    clearTimeout(deltaDebounce);
    deltaDebounce = null;
  }
  if (visibilityHandler !== null && typeof document !== "undefined") {
    document.removeEventListener("visibilitychange", visibilityHandler);
    visibilityHandler = null;
  }
  pendingDeltaTransitions = false;
  initialized = false;
}

export const fleetStore = {
  health,
  streamMode,
  lastSyncAt,
  lastEventSeq,
  errorMessage,
  setErrorMessage,
  authStatus,
  hasToken,
  authDialogOpen,
  setAuthDialogOpen,
  commandOpen,
  setCommandOpen,
  nowSecs,
  bootLoading,
  refreshing,
  entitiesLoaded,
  diffsLoaded,
  theme,
  inspectorTarget,
  setInspectorTarget,
};
