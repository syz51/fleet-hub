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

function syncCollection<T extends object, K extends string | number>(
  collection: Collection<T, K>,
  nextRows: T[],
  getKey: (item: T) => K,
): void {
  const nextKeys = new Set<K>();
  for (const row of nextRows) {
    const k = getKey(row);
    nextKeys.add(k);
    if (collection.has(k)) {
      collection.update(k, (draft) => {
        Object.assign(draft, row);
      });
    } else {
      collection.insert(row);
    }
  }
  for (const existing of collection.toArray) {
    const k = getKey(existing);
    if (!nextKeys.has(k)) {
      collection.delete(k);
    }
  }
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

let sseHandle: { stop: () => void; reconnectNow: () => void } | null = null;
let pollTimer: ReturnType<typeof setInterval> | null = null;
let clockTimer: ReturnType<typeof setInterval> | null = null;
let deltaDebounce: ReturnType<typeof setTimeout> | null = null;
let initialized = false;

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
  setStoredToken(token);
  setHasToken(Boolean(token.trim()));
  setAuthStatus("ok");
  setErrorMessage("");
  sseHandle?.reconnectNow();
  void refreshCore();
}

export async function refreshCore(): Promise<void> {
  setRefreshing(true);
  try {
    const [hz, openList, suppressedList, resolvedList, srcList] = await Promise.all([
      fleetApi.healthz(),
      fleetApi.anomalies("open", 1000),
      fleetApi.anomalies("suppressed", 200),
      fleetApi.anomalies("resolved", 200),
      fleetApi.sources(),
    ]);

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
    if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
      setAuthStatus(err.status === 401 ? "needs_token" : "forbidden");
      setErrorMessage(formatApiError("Unable to load fleet state", err));
      if (err.status === 401) {
        syncCollection(anomaliesCollection, [], (a) => a.id);
        syncCollection(sourcesCollection, [], (s) => s._pk);
        setHealth(null);
      }
    } else {
      setErrorMessage(formatApiError("Failed to refresh fleet-hub", err));
    }
  } finally {
    setBootLoading(false);
    setRefreshing(false);
  }
}

export async function ensureEntitiesLoaded(force = false): Promise<void> {
  if (entitiesLoaded() && !force) return;
  try {
    const rows = await fleetApi.entities({ limit: 1500 });
    syncCollection(
      entitiesCollection,
      rows.map((e) => ({ ...e, _pk: `${e.host}::${e.source_id}::${e.entity_key}` })),
      (e) => e._pk,
    );
    setEntitiesLoaded(true);
  } catch (err) {
    setErrorMessage(formatApiError("Failed to load entities", err));
  }
}

export async function ensureDiffsLoaded(force = false): Promise<void> {
  if (diffsLoaded() && !force) return;
  try {
    const rows = await fleetApi.diffs({ limit: 150 });
    syncCollection(diffsCollection, rows, (t) => t.id);
    setDiffsLoaded(true);
  } catch (err) {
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
  if (deltaDebounce !== null) clearTimeout(deltaDebounce);
  deltaDebounce = setTimeout(() => {
    deltaDebounce = null;
    void refreshCore();
    if (entitiesLoaded()) void ensureEntitiesLoaded(true);
    if (diffsLoaded() && hasTransitions) void ensureDiffsLoaded(true);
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
      setLastEventSeq(ev.seq);
      setHealth((prev) => ({
        ok: true,
        version: prev?.version ?? "0.3.0",
        sources_count: ev.sources_count,
        entities_count: ev.entities_count,
        active_anomalies: ev.active_anomalies,
        critical_anomalies: ev.critical_anomalies,
      }));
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

  // Shared 1s clock ticks relative timestamps without spawning per-card timers.
  clockTimer = setInterval(() => {
    setNowSecs(Math.floor(Date.now() / 1000));
  }, 1000);
}

export function disposeFleetStore(): void {
  sseHandle?.stop();
  sseHandle = null;
  if (pollTimer !== null) clearInterval(pollTimer);
  if (clockTimer !== null) clearInterval(clockTimer);
  if (deltaDebounce !== null) clearTimeout(deltaDebounce);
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
