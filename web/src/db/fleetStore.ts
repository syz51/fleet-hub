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

export const entitiesQueryCollection = createCollection(
  localOnlyCollectionOptions<EntityKeyedRecord>({
    id: "entities-query",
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
  preserveIf?: (existing: T) => boolean,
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
    if (!nextKeys.has(k) && !(preserveIf && preserveIf(existing))) {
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
  if (
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-color-scheme: light)").matches
  ) {
    return "light";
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
const [coreLoaded, setCoreLoaded] = createSignal<boolean>(false);
const [refreshing, setRefreshing] = createSignal<boolean>(false);
const [openAnomaliesTruncated, setOpenAnomaliesTruncated] = createSignal<boolean>(false);
const [entitiesLoaded, setEntitiesLoaded] = createSignal<boolean>(false);
const [entitiesHitCap, setEntitiesHitCap] = createSignal<boolean>(false);
const [entitiesLoadedCount, setEntitiesLoadedCount] = createSignal<number>(0);
const [entitiesQueryLoaded, setEntitiesQueryLoaded] = createSignal<boolean>(false);
const [entitiesQueryLoading, setEntitiesQueryLoading] = createSignal<boolean>(false);
const [entitiesQueryLoadingMore, setEntitiesQueryLoadingMore] = createSignal<boolean>(false);
const [entitiesQueryHasMore, setEntitiesQueryHasMore] = createSignal<boolean>(false);
const [entitiesQueryNextOffset, setEntitiesQueryNextOffset] = createSignal<number>(0);
const [entitiesQueryExpandedUnfiltered, setEntitiesQueryExpandedUnfiltered] =
  createSignal<boolean>(false);
const [knownEntityKinds, setKnownEntityKinds] = createSignal<string[]>([]);
const [diffsLoaded, setDiffsLoaded] = createSignal<boolean>(false);
const [diffsLoading, setDiffsLoading] = createSignal<boolean>(false);
const [diffsLoadingMore, setDiffsLoadingMore] = createSignal<boolean>(false);
const [diffsHasMore, setDiffsHasMore] = createSignal<boolean>(false);
const [diffsNextOffset, setDiffsNextOffset] = createSignal<number>(0);
const [knownDiffKinds, setKnownDiffKinds] = createSignal<string[]>([]);
const [suppressedLoaded, setSuppressedLoaded] = createSignal<boolean>(false);
const [resolvedLoaded, setResolvedLoaded] = createSignal<boolean>(false);
const [suppressedLoading, setSuppressedLoading] = createSignal<boolean>(false);
const [resolvedLoading, setResolvedLoading] = createSignal<boolean>(false);
const [suppressedLoadingMore, setSuppressedLoadingMore] = createSignal<boolean>(false);
const [resolvedLoadingMore, setResolvedLoadingMore] = createSignal<boolean>(false);
const [suppressedHasMore, setSuppressedHasMore] = createSignal<boolean>(false);
const [resolvedHasMore, setResolvedHasMore] = createSignal<boolean>(false);
const [knownSuppressedCategories, setKnownSuppressedCategories] = createSignal<string[]>([]);
const [knownResolvedCategories, setKnownResolvedCategories] = createSignal<string[]>([]);
const [knownSuppressedHosts, setKnownSuppressedHosts] = createSignal<string[]>([]);
const [knownResolvedHosts, setKnownResolvedHosts] = createSignal<string[]>([]);
const [theme, setThemeSignal] = createSignal<ThemePreference>(loadInitialTheme());

export type ActiveViewResource =
  | "entities"
  | "entitiesQuery"
  | "diffs"
  | "suppressed"
  | "resolved";

const activeViewCounts: Record<ActiveViewResource, number> = {
  entities: 0,
  entitiesQuery: 0,
  diffs: 0,
  suppressed: 0,
  resolved: 0,
};

const staleResources: Record<ActiveViewResource, boolean> = {
  entities: false,
  entitiesQuery: false,
  diffs: false,
  suppressed: false,
  resolved: false,
};

const resourceVersion: Record<ActiveViewResource, number> = {
  entities: 0,
  entitiesQuery: 0,
  diffs: 0,
  suppressed: 0,
  resolved: 0,
};

const resourceReqSeq: Record<ActiveViewResource, number> = {
  entities: 0,
  entitiesQuery: 0,
  diffs: 0,
  suppressed: 0,
  resolved: 0,
};

function markResourceStale(kind: ActiveViewResource): void {
  resourceVersion[kind] += 1;
  staleResources[kind] = true;
}

export function registerViewConsumer(kind: ActiveViewResource): () => void {
  activeViewCounts[kind] += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeViewCounts[kind] = Math.max(0, activeViewCounts[kind] - 1);
  };
}

export interface InspectorTarget {
  host: string;
  key: string;
  sourceId?: string;
}

const [inspectorTarget, setInspectorTarget] = createSignal<InspectorTarget | null>(null);

export const CLOCK_TICK_MS = 5_000;
export const DEFAULT_STALE_GRACE_SECS = 30;
export const MAX_STALE_GRACE_SECS = 86_400;
export const OPEN_ANOMALIES_LIMIT = 1000;
export const ANOMALY_STATE_PAGE_SIZE = 200;
export const ENTITIES_PAGE_SIZE = 1000;
export const ENTITIES_MAX_CLIENT_ROWS = 5000;
export const DIFFS_SERVER_PAGE_SIZE = 150;

export type PaginatedAnomalyState = "suppressed" | "resolved";

export interface AnomalyStateFilter {
  severity?: string;
  category?: string;
  host?: string;
}

interface NormalizedAnomalyStateFilter {
  severity: string;
  category: string;
  host: string;
}

function normalizeAnomalyStateFilter(filter?: AnomalyStateFilter): NormalizedAnomalyStateFilter {
  return {
    severity: filter?.severity?.trim() || "",
    category: filter?.category?.trim() || "",
    host: filter?.host?.trim() || "",
  };
}

function anomalyStateFilterKey(filter: NormalizedAnomalyStateFilter): string {
  return `${filter.severity}\0${filter.category}\0${filter.host}`;
}

function getAnomalyStateSignals(state: PaginatedAnomalyState) {
  return state === "suppressed"
    ? {
        loaded: suppressedLoaded,
        setLoaded: setSuppressedLoaded,
        loading: suppressedLoading,
        setLoading: setSuppressedLoading,
        loadingMore: suppressedLoadingMore,
        setLoadingMore: setSuppressedLoadingMore,
        hasMore: suppressedHasMore,
        setHasMore: setSuppressedHasMore,
        knownCategories: knownSuppressedCategories,
        setKnownCategories: setKnownSuppressedCategories,
        knownHosts: knownSuppressedHosts,
        setKnownHosts: setKnownSuppressedHosts,
      }
    : {
        loaded: resolvedLoaded,
        setLoaded: setResolvedLoaded,
        loading: resolvedLoading,
        setLoading: setResolvedLoading,
        loadingMore: resolvedLoadingMore,
        setLoadingMore: setResolvedLoadingMore,
        hasMore: resolvedHasMore,
        setHasMore: setResolvedHasMore,
        knownCategories: knownResolvedCategories,
        setKnownCategories: setKnownResolvedCategories,
        knownHosts: knownResolvedHosts,
        setKnownHosts: setKnownResolvedHosts,
      };
}

function recordKnownAnomalyStateFacets(
  state: PaginatedAnomalyState,
  rows: readonly Pick<AnomalyRecord, "category" | "host">[],
): void {
  if (rows.length === 0) return;
  const sig = getAnomalyStateSignals(state);
  const nextCats = new Set(sig.knownCategories());
  let catsChanged = false;
  const nextHosts = new Set(sig.knownHosts());
  let hostsChanged = false;
  for (const r of rows) {
    if (r.category && !nextCats.has(r.category)) {
      nextCats.add(r.category);
      catsChanged = true;
    }
    if (r.host && !nextHosts.has(r.host)) {
      nextHosts.add(r.host);
      hostsChanged = true;
    }
  }
  if (catsChanged) sig.setKnownCategories(Array.from(nextCats).sort());
  if (hostsChanged) sig.setKnownHosts(Array.from(nextHosts).sort());
}

export interface EntitiesSearch {
  host?: string;
  kind?: string;
  q?: string;
}

export type EntitiesQueryFilter = EntitiesSearch;

interface NormalizedEntitiesFilter {
  host: string;
  kind: string;
  q: string;
}

export function validateEntitiesSearch(raw: Record<string, unknown>): EntitiesSearch {
  const host = typeof raw.host === "string" ? raw.host.trim() : "";
  const kind = typeof raw.kind === "string" ? raw.kind.trim() : "";
  const q = typeof raw.q === "string" ? raw.q.trim() : "";
  const out: EntitiesSearch = {};
  if (host) out.host = host;
  else if ("host" in raw) out.host = undefined;
  if (kind) out.kind = kind;
  else if ("kind" in raw) out.kind = undefined;
  if (q) out.q = q;
  else if ("q" in raw) out.q = undefined;
  return out;
}

export function buildEntitiesSearch(
  current: EntitiesSearch,
  patch: Partial<EntitiesSearch>,
): EntitiesSearch {
  const next: EntitiesSearch = {
    host: current.host?.trim() || undefined,
    kind: current.kind?.trim() || undefined,
    q: current.q?.trim() || undefined,
    ...patch,
  };
  if (next.host) next.host = next.host.trim();
  if (next.kind) next.kind = next.kind.trim();
  if (next.q) next.q = next.q.trim();
  if (!next.host) delete next.host;
  if (!next.kind) delete next.kind;
  if (!next.q) delete next.q;
  return next;
}

function normalizeEntitiesFilter(filter?: EntitiesQueryFilter): NormalizedEntitiesFilter {
  return {
    host: filter?.host?.trim() || "",
    kind: filter?.kind?.trim() || "",
    q: filter?.q?.trim() || "",
  };
}

function entitiesFilterKey(filter: NormalizedEntitiesFilter): string {
  return `${filter.host}\0${filter.kind}\0${filter.q}`;
}

function hasEntitiesFilter(filter: NormalizedEntitiesFilter): boolean {
  return Boolean(filter.host || filter.kind || filter.q);
}

function recordKnownEntityKinds(rows: readonly Pick<EntityRecord, "kind">[]): void {
  if (rows.length === 0) return;
  const prev = knownEntityKinds();
  const next = new Set(prev);
  let changed = false;
  for (const r of rows) {
    if (r.kind && !next.has(r.kind)) {
      next.add(r.kind);
      changed = true;
    }
  }
  if (changed) {
    setKnownEntityKinds(Array.from(next).sort());
  }
}

export interface DiffsQueryFilter {
  host?: string;
  kind?: string;
}

interface NormalizedDiffsFilter {
  host: string;
  kind: string;
}

function normalizeDiffsFilter(filter?: DiffsQueryFilter): NormalizedDiffsFilter {
  return {
    host: filter?.host?.trim() || "",
    kind: filter?.kind?.trim() || "",
  };
}

function diffsFilterKey(filter: NormalizedDiffsFilter): string {
  return `${filter.host}\0${filter.kind}`;
}

function recordKnownDiffKinds(rows: readonly TransitionRecord[]): void {
  if (rows.length === 0) return;
  const prev = knownDiffKinds();
  const next = new Set(prev);
  let changed = false;
  for (const r of rows) {
    if (r.kind && !next.has(r.kind)) {
      next.add(r.kind);
      changed = true;
    }
  }
  if (changed) {
    setKnownDiffKinds(Array.from(next).sort());
  }
}

/**
 * Returns true when client-side entity pagination hit the bounded row cap
 * without receiving a short terminal page, and `/v1/healthz` (when loaded)
 * reports more entities than were loaded.
 */
export function isEntitiesTruncated(
  loadedCount: number,
  hitCap: boolean,
  healthEntitiesCount: number | null | undefined,
): boolean {
  if (!hitCap) return false;
  if (healthEntitiesCount === null || healthEntitiesCount === undefined) {
    return true;
  }
  return healthEntitiesCount > loadedCount;
}

const entitiesTruncated = (): boolean =>
  isEntitiesTruncated(
    entitiesLoadedCount(),
    entitiesHitCap(),
    health()?.entities_count,
  );

/**
 * Returns true only when active anomalies themselves filled the open-anomalies
 * page cap (`limit`) and `/v1/healthz` reports additional active anomalies
 * beyond those loaded. Because `/v1/anomalies?state=open` orders `active` rows
 * strictly before `acked`/`snoozed`, any `loadedActiveCount < limit` means all
 * active anomalies fit on the page and any mismatch with `/v1/healthz` is a
 * transient straddle rather than truncation.
 */
export function isOpenAnomaliesTruncated(
  openFetchedCount: number,
  loadedActiveCount: number,
  healthActiveCount: number,
  limit = OPEN_ANOMALIES_LIMIT,
): boolean {
  return (
    openFetchedCount >= limit &&
    loadedActiveCount >= limit &&
    healthActiveCount > loadedActiveCount
  );
}

function countLoadedActiveAnomalies(): number {
  let count = 0;
  for (const a of anomaliesCollection.toArray) {
    if (a.state === "active") count += 1;
  }
  return count;
}

export function resolveStaleGraceSecs(
  healthValue: Pick<HealthResponse, "stale_grace_secs"> | null | undefined,
): number {
  const raw = healthValue?.stale_grace_secs;
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return DEFAULT_STALE_GRACE_SECS;
  }
  if (raw < 0) return 0;
  if (raw > MAX_STALE_GRACE_SECS) return MAX_STALE_GRACE_SECS;
  return Math.trunc(raw);
}

const staleGraceSecs = (): number => resolveStaleGraceSecs(health());

export function isSourceStale(
  source: Pick<SourceRecord, "expected_interval_secs" | "last_seen_at">,
  nowSecs: number,
  graceSecs = DEFAULT_STALE_GRACE_SECS,
): boolean {
  return nowSecs - source.last_seen_at > source.expected_interval_secs + graceSecs;
}

export function computeStaleSourceKey(
  sources: readonly SourceKeyedRecord[],
  nowSecs: number,
  graceSecs = DEFAULT_STALE_GRACE_SECS,
): string {
  const stale: string[] = [];
  for (const s of sources) {
    if (isSourceStale(s, nowSecs, graceSecs)) {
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
  loadedActiveCount?: number,
  truncated = false,
): boolean {
  if (ev.kind !== "ingest") return false;
  if ((ev.transitions ?? 0) > 0) return false;
  if (!prevHealth) return false;
  if (!ev.host || !ev.source_id || !hasKnownSource) return false;
  if (loadedActiveCount !== undefined && !truncated && loadedActiveCount !== ev.active_anomalies) {
    return false;
  }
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
let straddleResyncTimer: ReturnType<typeof setTimeout> | null = null;
let pendingDeltaHasTransitions = false;
let visibilityHandler: (() => void) | null = null;
let initialized = false;
let authEpoch = 0;
let coreRefreshSeq = 0;
let activeDiffsFilter: NormalizedDiffsFilter = { host: "", kind: "" };
let loadedDiffsFilterKey: string | null = null;
let inFlightDiffsFilterKey: string | null = null;
let diffsPagesLoaded = 0;
let activeEntitiesFilter: NormalizedEntitiesFilter = { host: "", kind: "", q: "" };
let loadedEntitiesFilterKey: string | null = null;
let inFlightEntitiesFilterKey: string | null = null;
let entitiesQueryPagesLoaded = 0;

interface AnomalyStatePaginationMeta {
  activeFilter: NormalizedAnomalyStateFilter;
  filterInitialized: boolean;
  loadedFilterKey: string | null;
  inFlightFilterKey: string | null;
  inFlightVersion: number | null;
  inFlightCoreSeq: number | null;
  pagesLoaded: number;
  nextOffset: number;
}

function createEmptyAnomalyStatePagination(): AnomalyStatePaginationMeta {
  return {
    activeFilter: { severity: "", category: "", host: "" },
    filterInitialized: false,
    loadedFilterKey: null,
    inFlightFilterKey: null,
    inFlightVersion: null,
    inFlightCoreSeq: null,
    pagesLoaded: 0,
    nextOffset: 0,
  };
}

const anomalyStatePagination: Record<PaginatedAnomalyState, AnomalyStatePaginationMeta> = {
  suppressed: createEmptyAnomalyStatePagination(),
  resolved: createEmptyAnomalyStatePagination(),
};

function clearAllCachedFleetData(): void {
  syncCollection(anomaliesCollection, [], (a) => a.id);
  syncCollection(sourcesCollection, [], (s) => s._pk);
  syncCollection(entitiesCollection, [], (e) => e._pk);
  syncCollection(entitiesQueryCollection, [], (e) => e._pk);
  syncCollection(diffsCollection, [], (t) => t.id);
  setOpenAnomaliesTruncated(false);
  setCoreLoaded(false);
  setEntitiesLoaded(false);
  setEntitiesHitCap(false);
  setEntitiesLoadedCount(0);
  setEntitiesQueryLoaded(false);
  setEntitiesQueryLoading(false);
  setEntitiesQueryLoadingMore(false);
  setEntitiesQueryHasMore(false);
  setEntitiesQueryNextOffset(0);
  setEntitiesQueryExpandedUnfiltered(false);
  setKnownEntityKinds([]);
  activeEntitiesFilter = { host: "", kind: "", q: "" };
  loadedEntitiesFilterKey = null;
  inFlightEntitiesFilterKey = null;
  entitiesQueryPagesLoaded = 0;
  setDiffsLoaded(false);
  setDiffsLoading(false);
  setDiffsLoadingMore(false);
  setDiffsHasMore(false);
  setDiffsNextOffset(0);
  setKnownDiffKinds([]);
  activeDiffsFilter = { host: "", kind: "" };
  loadedDiffsFilterKey = null;
  inFlightDiffsFilterKey = null;
  diffsPagesLoaded = 0;
  setSuppressedLoaded(false);
  setResolvedLoaded(false);
  setSuppressedLoading(false);
  setResolvedLoading(false);
  setSuppressedLoadingMore(false);
  setResolvedLoadingMore(false);
  setSuppressedHasMore(false);
  setResolvedHasMore(false);
  setKnownSuppressedCategories([]);
  setKnownResolvedCategories([]);
  setKnownSuppressedHosts([]);
  setKnownResolvedHosts([]);
  anomalyStatePagination.suppressed = createEmptyAnomalyStatePagination();
  anomalyStatePagination.resolved = createEmptyAnomalyStatePagination();
  pendingDeltaHasTransitions = false;
  if (straddleResyncTimer !== null) {
    clearTimeout(straddleResyncTimer);
    straddleResyncTimer = null;
  }
  for (const k of ["entities", "entitiesQuery", "diffs", "suppressed", "resolved"] as const) {
    staleResources[k] = false;
    resourceVersion[k] += 1;
    resourceReqSeq[k] += 1;
  }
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

const OPEN_ANOMALY_STATES = new Set<string>(["active", "acked", "snoozed"]);

export async function ensureAnomalyStateLoaded(
  state: PaginatedAnomalyState,
  filter?: AnomalyStateFilter,
  force = false,
): Promise<void> {
  const meta = anomalyStatePagination[state];
  const sig = getAnomalyStateSignals(state);
  const nextFilter =
    filter !== undefined ? normalizeAnomalyStateFilter(filter) : meta.activeFilter;
  const nextKey = anomalyStateFilterKey(nextFilter);
  const filterChanged = meta.loadedFilterKey !== nextKey;

  if (!force) {
    if (!staleResources[state] && !filterChanged && sig.loaded()) return;
    if (
      meta.inFlightFilterKey === nextKey &&
      meta.inFlightVersion === resourceVersion[state] &&
      meta.inFlightCoreSeq === coreRefreshSeq
    ) {
      return;
    }
  }

  meta.activeFilter = nextFilter;
  meta.filterInitialized = true;
  const epoch = authEpoch;
  const startCoreSeq = coreRefreshSeq;
  const startVersion = resourceVersion[state];
  const reqSeq = ++resourceReqSeq[state];
  meta.inFlightFilterKey = nextKey;
  meta.inFlightVersion = startVersion;
  meta.inFlightCoreSeq = startCoreSeq;
  sig.setLoadingMore(false);

  const pagesToFetch = !filterChanged && meta.pagesLoaded > 1 ? meta.pagesLoaded : 1;

  if (filterChanged || !sig.loaded()) {
    sig.setLoading(true);
    if (filterChanged) {
      syncCollection(
        anomaliesCollection,
        [],
        (a) => a.id,
        (existing) => existing.state !== state,
      );
      meta.loadedFilterKey = null;
      meta.pagesLoaded = 0;
      meta.nextOffset = 0;
      sig.setLoaded(false);
      sig.setHasMore(false);
    }
  }

  const isStale = () => epoch !== authEpoch || reqSeq !== resourceReqSeq[state];

  try {
    const byId = new Map<number, AnomalyRecord>();
    let offset = 0;
    let pagesFetched = 0;
    let hasMore = false;

    while (pagesFetched < pagesToFetch) {
      const page = await fleetApi.anomalies(state, ANOMALY_STATE_PAGE_SIZE, {
        severity: nextFilter.severity || undefined,
        category: nextFilter.category || undefined,
        host: nextFilter.host || undefined,
        offset,
      });
      if (isStale()) return;

      for (const a of page) {
        if (!byId.has(a.id)) {
          byId.set(a.id, a);
        }
      }

      pagesFetched += 1;
      offset += page.length;
      if (page.length < ANOMALY_STATE_PAGE_SIZE) {
        hasMore = false;
        break;
      }
      hasMore = true;
    }

    if (isStale()) return;

    // If a newer core refresh ran while this lazy fetch was in flight, avoid overwriting
    // re-opened anomalies with stale state; keep stale and re-fetch if still viewed.
    if (coreRefreshSeq !== startCoreSeq) {
      markResourceStale(state);
      if (activeViewCounts[state] > 0) {
        void ensureAnomalyStateLoaded(state, undefined, true);
      }
      return;
    }

    const rows = Array.from(byId.values());
    recordKnownAnomalyStateFacets(state, rows);
    syncCollection(
      anomaliesCollection,
      rows,
      (a) => a.id,
      (existing) => existing.state !== state,
    );
    meta.loadedFilterKey = nextKey;
    meta.pagesLoaded = pagesFetched;
    meta.nextOffset = offset;
    sig.setHasMore(hasMore);
    if (resourceVersion[state] === startVersion) {
      staleResources[state] = false;
    }
    sig.setLoaded(true);
  } catch (err) {
    if (isStale()) return;
    if (err instanceof ApiError && err.status === 401) {
      setAuthStatus("needs_token");
      clearAllCachedFleetData();
    }
    setErrorMessage(formatApiError(`Failed to load ${state} anomalies`, err));
  } finally {
    if (reqSeq === resourceReqSeq[state]) {
      meta.inFlightFilterKey = null;
      meta.inFlightVersion = null;
      meta.inFlightCoreSeq = null;
      sig.setLoading(false);
    }
  }
}

export async function loadMoreAnomalyState(state: PaginatedAnomalyState): Promise<void> {
  const sig = getAnomalyStateSignals(state);
  const meta = anomalyStatePagination[state];
  if (!sig.loaded() || !sig.hasMore() || sig.loading() || sig.loadingMore()) {
    return;
  }
  const filter = meta.activeFilter;
  const expectedKey = anomalyStateFilterKey(filter);
  if (meta.loadedFilterKey !== expectedKey) return;

  const offset = meta.nextOffset;
  const epoch = authEpoch;
  const startCoreSeq = coreRefreshSeq;
  const reqSeq = ++resourceReqSeq[state];
  sig.setLoadingMore(true);

  try {
    const page = await fleetApi.anomalies(state, ANOMALY_STATE_PAGE_SIZE, {
      severity: filter.severity || undefined,
      category: filter.category || undefined,
      host: filter.host || undefined,
      offset,
    });
    if (epoch !== authEpoch || reqSeq !== resourceReqSeq[state]) return;

    const deduped = new Map<number, AnomalyRecord>();
    for (const a of page) {
      if (deduped.has(a.id)) continue;
      // If a core refresh landed while this page was in flight, avoid overwriting
      // an anomaly that already transitioned into an open state.
      if (coreRefreshSeq !== startCoreSeq) {
        const existing = anomaliesCollection.get(a.id);
        if (existing && OPEN_ANOMALY_STATES.has(existing.state)) {
          continue;
        }
      }
      deduped.set(a.id, a);
    }
    const toUpsert = Array.from(deduped.values());
    recordKnownAnomalyStateFacets(state, page);
    if (toUpsert.length > 0) {
      syncCollection(anomaliesCollection, toUpsert, (a) => a.id, () => true);
    }
    meta.pagesLoaded += 1;
    meta.nextOffset = offset + page.length;
    sig.setHasMore(page.length >= ANOMALY_STATE_PAGE_SIZE);
  } catch (err) {
    if (epoch !== authEpoch || reqSeq !== resourceReqSeq[state]) return;
    if (err instanceof ApiError && err.status === 401) {
      setAuthStatus("needs_token");
      clearAllCachedFleetData();
    }
    setErrorMessage(formatApiError(`Failed to load older ${state} anomalies`, err));
  } finally {
    if (reqSeq === resourceReqSeq[state]) {
      sig.setLoadingMore(false);
      if (staleResources[state] && activeViewCounts[state] > 0) {
        void ensureAnomalyStateLoaded(state, undefined, true);
      }
    }
  }
}

export async function refreshCore(reconcileAttempt = 0): Promise<void> {
  const epoch = authEpoch;
  const reqSeq = ++coreRefreshSeq;
  if (straddleResyncTimer !== null) {
    clearTimeout(straddleResyncTimer);
    straddleResyncTimer = null;
  }
  setRefreshing(true);
  try {
    const [hz, openList, srcList] = await Promise.all([
      fleetApi.healthz(),
      fleetApi.anomalies("open", OPEN_ANOMALIES_LIMIT),
      fleetApi.sources(),
    ]);
    // Discard stale responses superseded by a newer refresh or token change.
    if (epoch !== authEpoch || reqSeq !== coreRefreshSeq) return;

    let openActiveCount = 0;
    let openCriticalCount = 0;
    for (const a of openList) {
      if (a.state === "active") {
        openActiveCount += 1;
        if (a.severity === "critical") openCriticalCount += 1;
      }
    }
    const truncated = isOpenAnomaliesTruncated(
      openList.length,
      openActiveCount,
      hz.active_anomalies,
      OPEN_ANOMALIES_LIMIT,
    );
    const straddled = !truncated && (
      hz.active_anomalies !== openActiveCount ||
      hz.critical_anomalies !== openCriticalCount
    );

    setOpenAnomaliesTruncated(truncated);
    setHealth(
      straddled
        ? {
            ...hz,
            active_anomalies: openActiveCount,
            critical_anomalies: openCriticalCount,
          }
        : hz,
    );
    setAuthStatus("ok");
    setErrorMessage("");

    syncCollection(
      anomaliesCollection,
      openList,
      (a) => a.id,
      (existing) => !OPEN_ANOMALY_STATES.has(existing.state),
    );
    syncCollection(
      sourcesCollection,
      srcList.map((s) => ({ ...s, _pk: `${s.host}::${s.source_id}` })),
      (s) => s._pk,
    );
    setCoreLoaded(true);
    setLastSyncAt(Math.floor(Date.now() / 1000));

    for (const st of ["suppressed", "resolved"] as const) {
      markResourceStale(st);
      if (
        activeViewCounts[st] > 0 &&
        !getAnomalyStateSignals(st).loadingMore() &&
        anomalyStatePagination[st].filterInitialized
      ) {
        void ensureAnomalyStateLoaded(st, undefined, true);
      }
    }

    // If /v1/healthz and /v1/anomalies straddled a live ingest transaction,
    // schedule one bounded follow-up sync so counts and cards converge cleanly.
    if (straddled && reconcileAttempt < 2) {
      straddleResyncTimer = setTimeout(() => {
        straddleResyncTimer = null;
        if (epoch === authEpoch && reqSeq === coreRefreshSeq) {
          void refreshCore(reconcileAttempt + 1);
        }
      }, 250);
    }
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
  if (entitiesLoaded() && !staleResources.entities && !force) return;
  const epoch = authEpoch;
  const startVersion = resourceVersion.entities;
  const reqSeq = ++resourceReqSeq.entities;
  const isStale = () => epoch !== authEpoch || reqSeq !== resourceReqSeq.entities;
  try {
    const byPk = new Map<string, EntityKeyedRecord>();
    let offset = 0;
    let hitCap = false;

    while (offset < ENTITIES_MAX_CLIENT_ROWS) {
      const pageLimit = Math.min(ENTITIES_PAGE_SIZE, ENTITIES_MAX_CLIENT_ROWS - offset);
      const page = await fleetApi.entities({ limit: pageLimit, offset });
      if (isStale()) return;

      for (const e of page) {
        const _pk = `${e.host}::${e.source_id}::${e.entity_key}`;
        const prev = byPk.get(_pk);
        if (!prev || e.updated_at >= prev.updated_at) {
          byPk.set(_pk, { ...e, _pk });
        }
      }

      offset += page.length;
      if (page.length < pageLimit) {
        break;
      }
      if (offset >= ENTITIES_MAX_CLIENT_ROWS) {
        hitCap = true;
        break;
      }
    }

    if (isStale()) return;
    const rows = Array.from(byPk.values());
    recordKnownEntityKinds(rows);
    syncCollection(entitiesCollection, rows, (e) => e._pk);
    setEntitiesLoadedCount(rows.length);
    setEntitiesHitCap(hitCap);
    if (resourceVersion.entities === startVersion) {
      staleResources.entities = false;
    }
    setEntitiesLoaded(true);
  } catch (err) {
    if (isStale()) return;
    if (err instanceof ApiError && err.status === 401) {
      setAuthStatus("needs_token");
      clearAllCachedFleetData();
    }
    setErrorMessage(formatApiError("Failed to load entities", err));
  }
}

export function resetEntitiesQuery(): void {
  resourceReqSeq.entitiesQuery += 1;
  activeEntitiesFilter = { host: "", kind: "", q: "" };
  loadedEntitiesFilterKey = null;
  inFlightEntitiesFilterKey = null;
  entitiesQueryPagesLoaded = 0;
  syncCollection(entitiesQueryCollection, [], (e) => e._pk);
  setEntitiesQueryLoaded(false);
  setEntitiesQueryLoading(false);
  setEntitiesQueryLoadingMore(false);
  setEntitiesQueryHasMore(false);
  setEntitiesQueryNextOffset(0);
  setEntitiesQueryExpandedUnfiltered(false);
}

export async function ensureEntitiesQueryLoaded(
  filter?: EntitiesQueryFilter,
  force = false,
): Promise<void> {
  const nextFilter =
    filter !== undefined ? normalizeEntitiesFilter(filter) : activeEntitiesFilter;
  const nextKey = entitiesFilterKey(nextFilter);
  const filterChanged = loadedEntitiesFilterKey !== nextKey;

  if (!force && !staleResources.entitiesQuery) {
    if (!filterChanged && entitiesQueryLoaded()) return;
    if (inFlightEntitiesFilterKey === nextKey) return;
  }

  activeEntitiesFilter = nextFilter;
  if (hasEntitiesFilter(nextFilter)) {
    setEntitiesQueryExpandedUnfiltered(false);
  }
  const epoch = authEpoch;
  const startVersion = resourceVersion.entitiesQuery;
  const reqSeq = ++resourceReqSeq.entitiesQuery;
  inFlightEntitiesFilterKey = nextKey;
  setEntitiesQueryLoadingMore(false);

  const pagesToFetch =
    !filterChanged && entitiesQueryPagesLoaded > 1
      ? entitiesQueryPagesLoaded
      : 1;

  if (filterChanged || !entitiesQueryLoaded()) {
    setEntitiesQueryLoading(true);
    if (filterChanged) {
      syncCollection(entitiesQueryCollection, [], (e) => e._pk);
      loadedEntitiesFilterKey = null;
      entitiesQueryPagesLoaded = 0;
      setEntitiesQueryLoaded(false);
      setEntitiesQueryHasMore(false);
      setEntitiesQueryNextOffset(0);
    }
  }

  const isStale = () =>
    epoch !== authEpoch || reqSeq !== resourceReqSeq.entitiesQuery;

  try {
    const byPk = new Map<string, EntityKeyedRecord>();
    let offset = 0;
    let pagesFetched = 0;
    let hasMore = false;

    while (pagesFetched < pagesToFetch) {
      const page = await fleetApi.entities({
        host: nextFilter.host || undefined,
        kind: nextFilter.kind || undefined,
        q: nextFilter.q || undefined,
        limit: ENTITIES_PAGE_SIZE,
        offset,
      });
      if (isStale()) return;

      for (const e of page) {
        const _pk = `${e.host}::${e.source_id}::${e.entity_key}`;
        const prev = byPk.get(_pk);
        if (!prev || e.updated_at >= prev.updated_at) {
          byPk.set(_pk, { ...e, _pk });
        }
      }

      pagesFetched += 1;
      offset += page.length;
      if (page.length < ENTITIES_PAGE_SIZE) {
        hasMore = false;
        break;
      }
      hasMore = true;
    }

    if (isStale()) return;
    const rows = Array.from(byPk.values());
    recordKnownEntityKinds(rows);
    syncCollection(entitiesQueryCollection, rows, (e) => e._pk);
    loadedEntitiesFilterKey = nextKey;
    entitiesQueryPagesLoaded = pagesFetched;
    setEntitiesQueryNextOffset(offset);
    setEntitiesQueryHasMore(hasMore);
    if (resourceVersion.entitiesQuery === startVersion) {
      staleResources.entitiesQuery = false;
    }
    setEntitiesQueryLoaded(true);
  } catch (err) {
    if (isStale()) return;
    if (err instanceof ApiError && err.status === 401) {
      setAuthStatus("needs_token");
      clearAllCachedFleetData();
    }
    setErrorMessage(formatApiError("Failed to load entities", err));
  } finally {
    if (reqSeq === resourceReqSeq.entitiesQuery) {
      inFlightEntitiesFilterKey = null;
      setEntitiesQueryLoading(false);
    }
  }
}

export async function loadMoreEntitiesQuery(): Promise<void> {
  if (entitiesQueryLoading() || entitiesQueryLoadingMore()) {
    return;
  }

  // Unfiltered expansion past the 5,000-row client cache cap: seed from entitiesCollection
  // without mutating entitiesCollection (which FleetPage & CommandPalette depend on).
  if (!entitiesQueryLoaded() && !hasEntitiesFilter(activeEntitiesFilter)) {
    if (!entitiesLoaded() || !entitiesTruncated()) {
      return;
    }
    const filter: NormalizedEntitiesFilter = { host: "", kind: "", q: "" };
    const offset = ENTITIES_MAX_CLIENT_ROWS;
    const epoch = authEpoch;
    const reqSeq = ++resourceReqSeq.entitiesQuery;
    activeEntitiesFilter = filter;
    setEntitiesQueryLoadingMore(true);

    try {
      const page = await fleetApi.entities({
        limit: ENTITIES_PAGE_SIZE,
        offset,
      });
      if (epoch !== authEpoch || reqSeq !== resourceReqSeq.entitiesQuery) return;

      const byPk = new Map<string, EntityKeyedRecord>();
      for (const existing of entitiesCollection.toArray) {
        byPk.set(existing._pk, existing);
      }
      for (const e of page) {
        const _pk = `${e.host}::${e.source_id}::${e.entity_key}`;
        const prev = byPk.get(_pk);
        if (!prev || e.updated_at >= prev.updated_at) {
          byPk.set(_pk, { ...e, _pk });
        }
      }

      const rows = Array.from(byPk.values());
      recordKnownEntityKinds(rows);
      syncCollection(entitiesQueryCollection, rows, (e) => e._pk);
      loadedEntitiesFilterKey = entitiesFilterKey(filter);
      entitiesQueryPagesLoaded =
        Math.ceil(ENTITIES_MAX_CLIENT_ROWS / ENTITIES_PAGE_SIZE) + 1;
      setEntitiesQueryNextOffset(offset + page.length);
      setEntitiesQueryHasMore(page.length >= ENTITIES_PAGE_SIZE);
      setEntitiesQueryExpandedUnfiltered(true);
      setEntitiesQueryLoaded(true);
    } catch (err) {
      if (epoch !== authEpoch || reqSeq !== resourceReqSeq.entitiesQuery) return;
      if (err instanceof ApiError && err.status === 401) {
        setAuthStatus("needs_token");
        clearAllCachedFleetData();
      }
      setErrorMessage(formatApiError("Failed to load more entities", err));
    } finally {
      if (reqSeq === resourceReqSeq.entitiesQuery) {
        setEntitiesQueryLoadingMore(false);
        if (staleResources.entitiesQuery && activeViewCounts.entitiesQuery > 0) {
          void ensureEntitiesQueryLoaded(undefined, true);
        }
      }
    }
    return;
  }

  if (!entitiesQueryLoaded() || !entitiesQueryHasMore()) {
    return;
  }
  const filter = activeEntitiesFilter;
  const expectedKey = entitiesFilterKey(filter);
  if (loadedEntitiesFilterKey !== expectedKey) return;

  const offset = entitiesQueryNextOffset();
  const epoch = authEpoch;
  const reqSeq = ++resourceReqSeq.entitiesQuery;
  setEntitiesQueryLoadingMore(true);

  try {
    const page = await fleetApi.entities({
      host: filter.host || undefined,
      kind: filter.kind || undefined,
      q: filter.q || undefined,
      limit: ENTITIES_PAGE_SIZE,
      offset,
    });
    if (epoch !== authEpoch || reqSeq !== resourceReqSeq.entitiesQuery) return;

    const deduped = new Map<string, EntityKeyedRecord>();
    for (const e of page) {
      const _pk = `${e.host}::${e.source_id}::${e.entity_key}`;
      const existing = deduped.get(_pk) ?? entitiesQueryCollection.get(_pk);
      if (!existing || e.updated_at >= existing.updated_at) {
        deduped.set(_pk, { ...e, _pk });
      }
    }
    const toUpsert = Array.from(deduped.values());
    recordKnownEntityKinds(page);
    if (toUpsert.length > 0) {
      syncCollection(entitiesQueryCollection, toUpsert, (e) => e._pk, () => true);
    }
    entitiesQueryPagesLoaded += 1;
    setEntitiesQueryNextOffset(offset + page.length);
    setEntitiesQueryHasMore(page.length >= ENTITIES_PAGE_SIZE);
  } catch (err) {
    if (epoch !== authEpoch || reqSeq !== resourceReqSeq.entitiesQuery) return;
    if (err instanceof ApiError && err.status === 401) {
      setAuthStatus("needs_token");
      clearAllCachedFleetData();
    }
    setErrorMessage(formatApiError("Failed to load more entities", err));
  } finally {
    if (reqSeq === resourceReqSeq.entitiesQuery) {
      setEntitiesQueryLoadingMore(false);
      if (staleResources.entitiesQuery && activeViewCounts.entitiesQuery > 0) {
        void ensureEntitiesQueryLoaded(undefined, true);
      }
    }
  }
}

export async function ensureDiffsLoaded(
  filter?: DiffsQueryFilter,
  force = false,
): Promise<void> {
  const nextFilter = filter !== undefined ? normalizeDiffsFilter(filter) : activeDiffsFilter;
  const nextKey = diffsFilterKey(nextFilter);
  const filterChanged = loadedDiffsFilterKey !== nextKey;

  if (!force && !staleResources.diffs) {
    if (!filterChanged && diffsLoaded()) return;
    if (inFlightDiffsFilterKey === nextKey) return;
  }

  activeDiffsFilter = nextFilter;
  const epoch = authEpoch;
  const startVersion = resourceVersion.diffs;
  const reqSeq = ++resourceReqSeq.diffs;
  inFlightDiffsFilterKey = nextKey;
  setDiffsLoadingMore(false);

  if (filterChanged || !diffsLoaded()) {
    setDiffsLoading(true);
    if (filterChanged) {
      syncCollection(diffsCollection, [], (t) => t.id);
      loadedDiffsFilterKey = null;
      diffsPagesLoaded = 0;
      setDiffsHasMore(false);
      setDiffsNextOffset(0);
    }
  }

  try {
    const rows = await fleetApi.diffs({
      host: nextFilter.host || undefined,
      kind: nextFilter.kind || undefined,
      limit: DIFFS_SERVER_PAGE_SIZE,
      offset: 0,
    });
    if (epoch !== authEpoch || reqSeq !== resourceReqSeq.diffs) return;

    recordKnownDiffKinds(rows);

    const canMergeIntoMultiPage =
      !filterChanged &&
      diffsPagesLoaded > 1 &&
      diffsCollection.toArray.length > 0;

    if (canMergeIntoMultiPage) {
      let addedCount = 0;
      for (const row of rows) {
        if (!diffsCollection.get(row.id)) addedCount += 1;
      }
      if (addedCount < DIFFS_SERVER_PAGE_SIZE) {
        syncCollection(diffsCollection, rows, (t) => t.id, () => true);
        setDiffsNextOffset((prev) => prev + addedCount);
      } else {
        syncCollection(diffsCollection, rows, (t) => t.id);
        diffsPagesLoaded = 1;
        setDiffsNextOffset(rows.length);
        setDiffsHasMore(rows.length >= DIFFS_SERVER_PAGE_SIZE);
      }
    } else {
      syncCollection(diffsCollection, rows, (t) => t.id);
      diffsPagesLoaded = 1;
      setDiffsNextOffset(rows.length);
      setDiffsHasMore(rows.length >= DIFFS_SERVER_PAGE_SIZE);
    }

    loadedDiffsFilterKey = nextKey;
    if (resourceVersion.diffs === startVersion) {
      staleResources.diffs = false;
    }
    setDiffsLoaded(true);
  } catch (err) {
    if (epoch !== authEpoch || reqSeq !== resourceReqSeq.diffs) return;
    if (err instanceof ApiError && err.status === 401) {
      setAuthStatus("needs_token");
      clearAllCachedFleetData();
    }
    setErrorMessage(formatApiError("Failed to load recent diffs", err));
  } finally {
    if (reqSeq === resourceReqSeq.diffs) {
      inFlightDiffsFilterKey = null;
      setDiffsLoading(false);
    }
  }
}

export async function loadMoreDiffs(): Promise<void> {
  if (!diffsLoaded() || !diffsHasMore() || diffsLoading() || diffsLoadingMore()) {
    return;
  }
  const filter = activeDiffsFilter;
  const expectedKey = diffsFilterKey(filter);
  if (loadedDiffsFilterKey !== expectedKey) return;

  const offset = diffsNextOffset();
  const epoch = authEpoch;
  const reqSeq = ++resourceReqSeq.diffs;
  setDiffsLoadingMore(true);

  try {
    const rows = await fleetApi.diffs({
      host: filter.host || undefined,
      kind: filter.kind || undefined,
      limit: DIFFS_SERVER_PAGE_SIZE,
      offset,
    });
    if (epoch !== authEpoch || reqSeq !== resourceReqSeq.diffs) return;

    recordKnownDiffKinds(rows);
    if (rows.length > 0) {
      syncCollection(diffsCollection, rows, (t) => t.id, () => true);
    }
    diffsPagesLoaded += 1;
    setDiffsNextOffset(offset + rows.length);
    setDiffsHasMore(rows.length >= DIFFS_SERVER_PAGE_SIZE);
  } catch (err) {
    if (epoch !== authEpoch || reqSeq !== resourceReqSeq.diffs) return;
    if (err instanceof ApiError && err.status === 401) {
      setAuthStatus("needs_token");
      clearAllCachedFleetData();
    }
    setErrorMessage(formatApiError("Failed to load older diffs", err));
  } finally {
    if (reqSeq === resourceReqSeq.diffs) {
      setDiffsLoadingMore(false);
      if (staleResources.diffs && activeViewCounts.diffs > 0) {
        void ensureDiffsLoaded(undefined, true);
      }
    }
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
    markResourceStale("entities");
    markResourceStale("entitiesQuery");
    if (activeViewCounts.entities > 0) await ensureEntitiesLoaded(true);
    if (activeViewCounts.entitiesQuery > 0 && !entitiesQueryLoadingMore()) {
      await ensureEntitiesQueryLoaded(undefined, true);
    }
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
  pendingDeltaHasTransitions = pendingDeltaHasTransitions || hasTransitions;
  if (deltaDebounce !== null) clearTimeout(deltaDebounce);
  deltaDebounce = setTimeout(() => {
    const transitionsChanged = pendingDeltaHasTransitions;
    pendingDeltaHasTransitions = false;
    deltaDebounce = null;
    void refreshCore();
    markResourceStale("entities");
    markResourceStale("entitiesQuery");
    if (activeViewCounts.entities > 0) {
      void ensureEntitiesLoaded(true);
    }
    if (activeViewCounts.entitiesQuery > 0 && !entitiesQueryLoadingMore()) {
      void ensureEntitiesQueryLoaded(undefined, true);
    }
    if (transitionsChanged) {
      markResourceStale("diffs");
      if (activeViewCounts.diffs > 0 && !diffsLoadingMore()) {
        void ensureDiffsLoaded(undefined, true);
      }
    }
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
      const prev = health();
      if (bootLoading() && !coreLoaded()) {
        setHealth({
          ok: true,
          version: ev.version,
          sources_count: ev.sources_count,
          entities_count: ev.entities_count,
          active_anomalies: ev.active_anomalies,
          critical_anomalies: ev.critical_anomalies,
          ...(prev?.stale_grace_secs !== undefined
            ? { stale_grace_secs: prev.stale_grace_secs }
            : {}),
        });
        return;
      }
      const healthChanged =
        !prev ||
        prev.version !== ev.version ||
        prev.sources_count !== ev.sources_count ||
        prev.entities_count !== ev.entities_count ||
        prev.active_anomalies !== ev.active_anomalies ||
        prev.critical_anomalies !== ev.critical_anomalies;
      if (
        !coreLoaded() ||
        openAnomaliesTruncated() ||
        healthChanged ||
        countLoadedActiveAnomalies() !== ev.active_anomalies
      ) {
        scheduleDeltaRefresh(false);
      }
    },
    onDelta(ev) {
      const prevHealth = health();
      setLastEventSeq(ev.seq);

      const srcPk = ev.host && ev.source_id ? `${ev.host}::${ev.source_id}` : "";
      const existingSource = srcPk ? sourcesCollection.get(srcPk) : undefined;
      if (
        coreLoaded() &&
        isHeartbeatOnlyIngest(
          ev,
          prevHealth,
          existingSource !== undefined,
          countLoadedActiveAnomalies(),
          openAnomaliesTruncated(),
        )
      ) {
        if (existingSource && ev.ts > existingSource.last_seen_at) {
          sourcesCollection.update(srcPk, (draft) => {
            draft.last_seen_at = ev.ts;
          });
        }
        setLastSyncAt(Math.floor(Date.now() / 1000));
        return;
      }

      // Defer updating health() anomaly counts until refreshCore() lands so the
      // Active pill count and anomaly cards stay atomically consistent.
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
  if (straddleResyncTimer !== null) {
    clearTimeout(straddleResyncTimer);
    straddleResyncTimer = null;
  }
  if (visibilityHandler !== null && typeof document !== "undefined") {
    document.removeEventListener("visibilitychange", visibilityHandler);
    visibilityHandler = null;
  }
  pendingDeltaHasTransitions = false;
  initialized = false;
}

export const fleetStore = {
  health,
  staleGraceSecs,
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
  coreLoaded,
  refreshing,
  openAnomaliesTruncated,
  entitiesLoaded,
  entitiesTruncated,
  entitiesQueryLoaded,
  entitiesQueryLoading,
  entitiesQueryLoadingMore,
  entitiesQueryHasMore,
  entitiesQueryExpandedUnfiltered,
  knownEntityKinds,
  diffsLoaded,
  diffsLoading,
  diffsLoadingMore,
  diffsHasMore,
  knownDiffKinds,
  suppressedLoaded,
  resolvedLoaded,
  suppressedLoading,
  resolvedLoading,
  suppressedLoadingMore,
  resolvedLoadingMore,
  suppressedHasMore,
  resolvedHasMore,
  knownSuppressedCategories,
  knownResolvedCategories,
  knownSuppressedHosts,
  knownResolvedHosts,
  theme,
  inspectorTarget,
  setInspectorTarget,
};
