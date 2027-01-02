import { For, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { useNavigate, useSearch } from "@tanstack/solid-router";
import {
  Virtualizer,
  elementScroll,
  observeElementOffset,
  observeElementRect,
  type VirtualItem,
} from "@tanstack/virtual-core";
import {
  buildEntitiesSearch,
  ensureEntitiesLoaded,
  ensureEntitiesQueryLoaded,
  entitiesCollection,
  entitiesQueryCollection,
  fleetStore,
  loadMoreEntitiesQuery,
  registerViewConsumer,
  resetEntitiesQuery,
  sourcesCollection,
  type EntitiesSearch,
} from "../db/fleetStore";
import { useCollectionRows } from "../db/useLiveQuery";
import { formatAge, formatExactTime } from "../lib/format";

export type { EntitiesSearch };

export const ENTITIES_QUERY_DEBOUNCE_MS = 250;

export function collectEntityHosts(
  sources: readonly { host: string }[],
  entities: readonly { host: string }[],
  queryEntities: readonly { host: string }[],
  activeHost = "",
): string[] {
  const set = new Set<string>();
  for (const s of sources) {
    if (s.host) set.add(s.host);
  }
  for (const e of entities) {
    if (e.host) set.add(e.host);
  }
  for (const e of queryEntities) {
    if (e.host) set.add(e.host);
  }
  if (activeHost) set.add(activeHost);
  return Array.from(set).sort();
}

export function collectEntityKinds(
  entities: readonly { kind: string }[],
  queryEntities: readonly { kind: string }[],
  knownKinds: readonly string[],
  activeKind = "",
): string[] {
  const set = new Set<string>();
  for (const k of knownKinds) {
    if (k) set.add(k);
  }
  for (const e of entities) {
    if (e.kind) set.add(e.kind);
  }
  for (const e of queryEntities) {
    if (e.kind) set.add(e.kind);
  }
  if (activeKind) set.add(activeKind);
  return Array.from(set).sort();
}

export interface EntitiesSearchSyncController {
  onQueryInput: (nextRaw: string) => void;
  flushQuery: () => void;
  updateFilter: (patch: Partial<EntitiesSearch>) => void;
  clearAll: () => void;
  onExternalUrlQueryChange: (nextUrlQ: string) => void;
  dispose: () => void;
}

/**
 * Coordinates debounced `q` input with immediate `host`/`kind` URL search updates
 * and external URL changes (Back/Forward, refresh, or in-route navigation).
 */
export function createEntitiesSearchSync(opts: {
  getUrlSearch: () => EntitiesSearch;
  getQueryInput: () => string;
  setQueryInput: (value: string) => void;
  navigateSearch: (next: EntitiesSearch) => void;
  debounceMs?: number;
}): EntitiesSearchSyncController {
  const delay = opts.debounceMs ?? ENTITIES_QUERY_DEBOUNCE_MS;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pendingNavQ: string | null = null;

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const commit = (patch: Partial<EntitiesSearch>) => {
    clearTimer();
    const cur = opts.getUrlSearch();
    const baseQ = "q" in patch ? undefined : opts.getQueryInput().trim() || undefined;
    const next = buildEntitiesSearch(
      {
        host: cur.host || undefined,
        kind: cur.kind || undefined,
        q: baseQ,
      },
      patch,
    );
    const nextQ = next.q || "";
    const curQ = cur.q || "";
    if (nextQ !== curQ) {
      pendingNavQ = nextQ;
    }
    opts.navigateSearch(next);
  };

  const flushQuery = () => {
    clearTimer();
    const cur = opts.getUrlSearch();
    const trimmed = opts.getQueryInput().trim();
    const curQ = cur.q || "";
    if (trimmed === curQ) return;
    commit({ q: trimmed || undefined });
  };

  return {
    onQueryInput(nextRaw: string) {
      opts.setQueryInput(nextRaw);
      clearTimer();
      timer = setTimeout(() => {
        timer = null;
        flushQuery();
      }, delay);
    },
    flushQuery,
    updateFilter(patch: Partial<EntitiesSearch>) {
      commit(patch);
    },
    clearAll() {
      clearTimer();
      pendingNavQ = null;
      opts.setQueryInput("");
      const cur = opts.getUrlSearch();
      if (cur.host || cur.kind || cur.q) {
        commit({ host: undefined, kind: undefined, q: undefined });
      }
    },
    onExternalUrlQueryChange(nextUrlQ: string) {
      if (pendingNavQ !== null && nextUrlQ === pendingNavQ) {
        pendingNavQ = null;
        return;
      }
      clearTimer();
      pendingNavQ = null;
      opts.setQueryInput(nextUrlQ);
    },
    dispose() {
      clearTimer();
    },
  };
}

export function EntitiesPage() {
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as () => EntitiesSearch;

  const sources = useCollectionRows(sourcesCollection);
  const entities = useCollectionRows(entitiesCollection);
  const queryEntities = useCollectionRows(entitiesQueryCollection);

  const hostFilter = () => search().host || "";
  const kindFilter = () => search().kind || "";
  const urlQuery = () => search().q || "";
  const hasActiveFilter = () => Boolean(hostFilter() || kindFilter() || urlQuery());
  const isQueryMode = () => hasActiveFilter() || fleetStore.entitiesQueryExpandedUnfiltered();

  const [queryInput, setQueryInput] = createSignal(urlQuery());
  const [sortBy, setSortBy] = createSignal<"updated" | "host" | "key" | "kind">("updated");
  const [scrollEl, setScrollEl] = createSignal<HTMLDivElement | null>(null);
  const [virtualItems, setVirtualItems] = createSignal<VirtualItem[]>([]);
  const [totalSize, setTotalSize] = createSignal(0);

  const searchSync = createEntitiesSearchSync({
    getUrlSearch: () => ({
      host: hostFilter() || undefined,
      kind: kindFilter() || undefined,
      q: urlQuery() || undefined,
    }),
    getQueryInput: queryInput,
    setQueryInput,
    navigateSearch: (next) => {
      void navigate({ to: "/entities", search: next as never, replace: true });
    },
  });
  onCleanup(() => searchSync.dispose());

  // Sync local search input when URL `q` changes externally (Back/Forward, Clear, in-route navigation).
  createEffect(
    () => urlQuery(),
    (nextQ) => {
      searchSync.onExternalUrlQueryChange(nextQ);
    },
  );

  // Track the active resource consumer so SSE refreshes only what /entities is showing.
  createEffect(
    () => isQueryMode(),
    (queryMode) => registerViewConsumer(queryMode ? "entitiesQuery" : "entities"),
  );

  // Query /v1/entities server-side when any URL filter is active; fall back to cached unfiltered collection when cleared.
  createEffect(
    () => [hostFilter(), kindFilter(), urlQuery()] as const,
    ([host, kind, q]) => {
      const el = scrollEl();
      if (el) el.scrollTop = 0;
      if (host || kind || q) {
        void ensureEntitiesQueryLoaded({ host, kind, q });
      } else {
        resetEntitiesQuery();
        void ensureEntitiesLoaded();
      }
    },
  );

  // Re-fetch active view after a session token change reloads core state.
  createEffect(
    () => fleetStore.coreLoaded(),
    (loaded) => {
      if (!loaded) return;
      if (hasActiveFilter()) {
        if (!fleetStore.entitiesQueryLoaded()) {
          void ensureEntitiesQueryLoaded({
            host: hostFilter(),
            kind: kindFilter(),
            q: urlQuery(),
          });
        }
      } else if (!fleetStore.entitiesLoaded()) {
        void ensureEntitiesLoaded();
      }
    },
  );

  const hosts = createMemo(() =>
    collectEntityHosts(sources(), entities(), queryEntities(), hostFilter()),
  );
  const kinds = createMemo(() =>
    collectEntityKinds(entities(), queryEntities(), fleetStore.knownEntityKinds(), kindFilter()),
  );
  const totalEntitiesCount = () => fleetStore.health()?.entities_count;

  const displayRows = createMemo(() => {
    const s = sortBy();
    const base = isQueryMode() ? queryEntities() : entities();
    const rows = [...base];
    return rows.sort((a, b) => {
      if (s === "host") return a.host.localeCompare(b.host) || a.entity_key.localeCompare(b.entity_key);
      if (s === "key") return a.entity_key.localeCompare(b.entity_key);
      if (s === "kind") return a.kind.localeCompare(b.kind) || a.host.localeCompare(b.host);
      return b.updated_at - a.updated_at || a.host.localeCompare(b.host);
    });
  });

  const isLoadingInitial = () =>
    isQueryMode() ? fleetStore.entitiesQueryLoading() : !fleetStore.entitiesLoaded();

  const canLoadMore = () =>
    isQueryMode()
      ? fleetStore.entitiesQueryLoaded() && fleetStore.entitiesQueryHasMore()
      : fleetStore.entitiesLoaded() && fleetStore.entitiesTruncated();

  const hasClearableInput = () => hasActiveFilter() || Boolean(queryInput().trim());

  // Native Solid 2.0 virtualizer powered by framework-agnostic @tanstack/virtual-core
  const virtualizer = new Virtualizer<HTMLDivElement, Element>({
    count: 0,
    getScrollElement: () => scrollEl(),
    estimateSize: () => 46,
    overscan: 10,
    observeElementRect,
    observeElementOffset,
    scrollToFn: elementScroll,
    onChange(inst) {
      inst._willUpdate();
      setVirtualItems([...inst.getVirtualItems()]);
      setTotalSize(inst.getTotalSize());
    },
  });

  // Mount/unmount scroll observers strictly when the scroll container changes (never on filter count changes).
  createEffect(
    () => scrollEl(),
    (el) => {
      virtualizer.setOptions({
        ...virtualizer.options,
        getScrollElement: () => el,
      });
      virtualizer._willUpdate();
      const cleanup = el ? virtualizer._didMount() : undefined;
      virtualizer._willUpdate();
      setVirtualItems([...virtualizer.getVirtualItems()]);
      setTotalSize(virtualizer.getTotalSize());
      return () => {
        cleanup?.();
      };
    },
  );

  // Update virtualizer count in place without detaching ResizeObserver/scroll listeners.
  createEffect(
    () => displayRows().length,
    (count) => {
      virtualizer.setOptions({
        ...virtualizer.options,
        count,
      });
      virtualizer._willUpdate();
      setVirtualItems([...virtualizer.getVirtualItems()]);
      setTotalSize(virtualizer.getTotalSize());
    },
  );

  return (
    <div class="flex flex-col gap-4">
      <div class="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 class="text-base font-semibold tracking-tight">Entities Explorer</h1>
          <p class="mt-0.5 text-xs" style={{ color: "var(--text-muted)" }}>
            Virtualized fleet inventory — click any row to open full payload and transition diffs.
          </p>
        </div>
        <span class="min-h-[16px] min-w-[140px] text-right font-mono text-xs tabular-nums" style={{ color: "var(--text-muted)" }}>
          <Show
            when={isQueryMode()}
            fallback={
              <Show when={fleetStore.entitiesLoaded()}>
                {displayRows().length} / {entities().length} entities
                <Show when={fleetStore.entitiesTruncated()}>
                  {" "}
                  <span style={{ color: "var(--warn-text)" }}>
                    {totalEntitiesCount() !== undefined ? `(of ${totalEntitiesCount()} total)` : "(capped)"}
                  </span>
                </Show>
              </Show>
            }
          >
            <Show when={fleetStore.entitiesQueryLoaded() && !fleetStore.entitiesQueryLoading()}>
              <Show
                when={!hasActiveFilter() && totalEntitiesCount() !== undefined}
                fallback={
                  <>
                    {displayRows().length} {displayRows().length === 1 ? "entity" : "entities"}
                  </>
                }
              >
                {displayRows().length} / {totalEntitiesCount()} entities
              </Show>
              <Show when={fleetStore.entitiesQueryHasMore()}>
                {" "}
                <span style={{ color: "var(--text-secondary)" }}>(more available)</span>
              </Show>
            </Show>
          </Show>
        </span>
      </div>

      <Show
        when={
          !hasActiveFilter() &&
          !fleetStore.entitiesQueryExpandedUnfiltered() &&
          fleetStore.entitiesLoaded() &&
          fleetStore.entitiesTruncated()
        }
      >
        <div
          role="status"
          class="flex flex-wrap items-center justify-between gap-2 rounded-xl border px-4 py-2.5 text-xs"
          style={{
            background: "var(--warn-soft)",
            "border-color": "oklch(0.81 0.155 78 / 0.4)",
            color: "var(--warn-text)",
          }}
        >
          <span>
            Showing the first <span class="font-mono tabular-nums">{entities().length}</span>
            <Show when={totalEntitiesCount() !== undefined}>
              {" "}of <span class="font-mono tabular-nums">{totalEntitiesCount()}</span>
            </Show>{" "}
            fleet entities (client cap). Filter above to search the full fleet server-side, or load more pages.
          </span>
          <button
            type="button"
            disabled={fleetStore.entitiesQueryLoadingMore()}
            onClick={() => void loadMoreEntitiesQuery()}
            class="shrink-0 rounded-lg border px-3 py-1 font-mono text-xs font-medium transition-colors hover:border-[var(--border-strong)] disabled:opacity-50"
            style={{
              background: "var(--surface)",
              "border-color": "var(--border)",
              color: "var(--accent)",
            }}
          >
            {fleetStore.entitiesQueryLoadingMore() ? "Loading more..." : "Load more"}
          </button>
        </div>
      </Show>

      <div class="flex flex-wrap items-center gap-2">
        <input
          type="search"
          aria-label="Filter entities"
          value={queryInput()}
          onInput={(e) => searchSync.onQueryInput(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              searchSync.flushQuery();
            }
          }}
          placeholder="Search key, host, or payload..."
          class="min-h-[40px] flex-1 basis-56 rounded-lg border px-3 py-1.5 text-xs sm:min-h-9"
          style={{ background: "var(--surface)", "border-color": "var(--border)", color: "var(--text)" }}
        />
        <select
          aria-label="Filter by host"
          value={hostFilter()}
          onChange={(e) => searchSync.updateFilter({ host: e.currentTarget.value || undefined })}
          class="min-h-[40px] w-40 rounded-lg border px-2.5 py-1.5 font-mono text-xs sm:min-h-9"
          style={{ background: "var(--surface)", "border-color": "var(--border)", color: "var(--text)" }}
        >
          <option value="">All hosts</option>
          <For each={hosts()}>{(h) => <option value={h}>{h}</option>}</For>
        </select>
        <select
          aria-label="Filter by kind"
          value={kindFilter()}
          onChange={(e) => searchSync.updateFilter({ kind: e.currentTarget.value || undefined })}
          class="min-h-[40px] w-40 rounded-lg border px-2.5 py-1.5 font-mono text-xs sm:min-h-9"
          style={{ background: "var(--surface)", "border-color": "var(--border)", color: "var(--text)" }}
        >
          <option value="">All kinds</option>
          <For each={kinds()}>{(k) => <option value={k}>{k}</option>}</For>
        </select>
        <select
          aria-label="Sort entities"
          value={sortBy()}
          onChange={(e) => setSortBy(e.currentTarget.value as "updated" | "host" | "key" | "kind")}
          class="min-h-[40px] w-36 rounded-lg border px-2.5 py-1.5 font-mono text-xs sm:min-h-9"
          style={{ background: "var(--surface)", "border-color": "var(--border)", color: "var(--text)" }}
        >
          <option value="updated">Sort: Updated</option>
          <option value="host">Sort: Host</option>
          <option value="kind">Sort: Kind</option>
          <option value="key">Sort: Key</option>
        </select>
        <Show when={hasClearableInput()}>
          <button
            type="button"
            onClick={() => searchSync.clearAll()}
            class="min-h-[40px] rounded-lg border px-2.5 py-1.5 font-mono text-xs transition-colors hover:border-[var(--border-strong)] sm:min-h-9"
            style={{
              background: "var(--surface-subtle)",
              "border-color": "var(--border)",
              color: "var(--text-secondary)",
            }}
          >
            Clear
          </button>
        </Show>
      </div>

      <div
        class="overflow-hidden rounded-xl border"
        style={{ background: "var(--surface)", "border-color": "var(--border)" }}
      >
        <div
          class="grid grid-cols-[120px_1fr_96px] gap-2 border-b px-4 py-2.5 font-mono text-[10.5px] font-semibold uppercase tracking-wider sm:grid-cols-[120px_1fr_130px_88px] md:grid-cols-[130px_1fr_130px_195px_88px]"
          style={{ "border-color": "var(--border)", color: "var(--text-muted)" }}
        >
          <span>Host</span>
          <span>Entity Key</span>
          <span class="hidden sm:inline">Kind</span>
          <span class="hidden md:inline">Source</span>
          <span class="text-right">Updated</span>
        </div>

        {/* Keep the scroll container mounted so observers never bind to a detached node when rows become empty. */}
        <div ref={(el) => setScrollEl(el)} class="max-h-[65vh] overflow-y-auto" data-ui-scroll-anchor>
          <Show
            when={displayRows().length > 0}
            fallback={
              <div class="py-12 text-center font-mono text-xs" style={{ color: "var(--text-muted)" }}>
                <Show
                  when={!isLoadingInitial()}
                  fallback={<span>Loading entities...</span>}
                >
                  <span>
                    {hasActiveFilter()
                      ? "No entities match the current filter."
                      : "No entities reported yet."}
                  </span>
                </Show>
              </div>
            }
          >
            <div style={{ height: `${totalSize()}px`, position: "relative" }}>
              <For each={virtualItems()}>
                {(vRow) => {
                  const row = () => displayRows()[vRow.index];
                  return (
                    <Show when={row()}>
                      {(ent) => (
                        <button
                          type="button"
                          onClick={() =>
                            fleetStore.setInspectorTarget({
                              host: ent().host,
                              key: ent().entity_key,
                              sourceId: ent().source_id,
                            })
                          }
                          class="grid w-full grid-cols-[120px_1fr_96px] items-center gap-2 border-b px-4 text-left font-mono text-xs transition-colors hover:bg-[var(--surface-elevated)] sm:grid-cols-[120px_1fr_130px_88px] md:grid-cols-[130px_1fr_130px_195px_88px]"
                          style={{
                            position: "absolute",
                            top: 0,
                            left: 0,
                            height: `${vRow.size}px`,
                            transform: `translateY(${vRow.start}px)`,
                            "border-color": "var(--border)",
                            color: "var(--text)",
                          }}
                        >
                          <span class="truncate font-medium">{ent().host}</span>
                          <span class="truncate" style={{ color: "var(--accent)" }} title={ent().entity_key}>
                            {ent().entity_key}
                          </span>
                          <span class="hidden truncate text-[11px] sm:inline" style={{ color: "var(--text-secondary)" }}>
                            {ent().kind}
                          </span>
                          <span class="hidden truncate text-[11px] md:inline" style={{ color: "var(--text-muted)" }} title={ent().source_id}>
                            {ent().source_id}
                          </span>
                          <time
                            class="text-right text-[11px] tabular-nums"
                            style={{ color: "var(--text-muted)" }}
                            title={formatExactTime(ent().updated_at)}
                          >
                            {formatAge(ent().updated_at, fleetStore.nowSecs())}
                          </time>
                        </button>
                      )}
                    </Show>
                  );
                }}
              </For>
            </div>
          </Show>
        </div>
      </div>

      <Show when={canLoadMore()}>
        <div class="flex items-center justify-center pt-1">
          <button
            type="button"
            disabled={fleetStore.entitiesQueryLoadingMore()}
            onClick={() => void loadMoreEntitiesQuery()}
            class="rounded-lg border px-3.5 py-1.5 font-mono text-xs font-medium transition-colors hover:border-[var(--border-strong)] disabled:opacity-50"
            style={{
              background: "var(--surface)",
              "border-color": "var(--border)",
              color: "var(--accent)",
            }}
          >
            {fleetStore.entitiesQueryLoadingMore() ? "Loading more entities..." : "Load more"}
          </button>
        </div>
      </Show>
    </div>
  );
}
