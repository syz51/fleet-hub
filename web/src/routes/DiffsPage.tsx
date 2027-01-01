import { For, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { useNavigate, useSearch } from "@tanstack/solid-router";
import {
  diffsCollection,
  ensureDiffsLoaded,
  entitiesCollection,
  fleetStore,
  loadMoreDiffs,
  registerViewConsumer,
  sourcesCollection,
} from "../db/fleetStore";
import { useCollectionRows } from "../db/useLiveQuery";
import { DiffView } from "../components/DiffView";

const DIFFS_PAGE_SIZE = 30;

export interface DiffsSearch {
  host?: string;
  kind?: string;
}

export function collectDiffHosts(
  sources: readonly { host: string }[],
  diffs: readonly { host: string }[],
  activeHost = "",
): string[] {
  const set = new Set<string>();
  for (const s of sources) {
    if (s.host) set.add(s.host);
  }
  for (const d of diffs) {
    if (d.host) set.add(d.host);
  }
  if (activeHost) set.add(activeHost);
  return Array.from(set).sort();
}

export function collectDiffKinds(
  diffs: readonly { kind: string }[],
  entities: readonly { kind: string }[],
  knownKinds: readonly string[],
  activeKind = "",
): string[] {
  const set = new Set<string>();
  for (const k of knownKinds) {
    if (k) set.add(k);
  }
  for (const d of diffs) {
    if (d.kind) set.add(d.kind);
  }
  for (const e of entities) {
    if (e.kind) set.add(e.kind);
  }
  if (activeKind) set.add(activeKind);
  return Array.from(set).sort();
}

export function DiffsPage() {
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as () => DiffsSearch;

  const diffs = useCollectionRows(diffsCollection);
  const sources = useCollectionRows(sourcesCollection);
  const entities = useCollectionRows(entitiesCollection);

  const [visibleCount, setVisibleCount] = createSignal<number | null>(DIFFS_PAGE_SIZE);

  onCleanup(registerViewConsumer("diffs"));

  const hostFilter = () => search().host || "";
  const kindFilter = () => search().kind || "";
  const hasActiveFilter = () => Boolean(hostFilter() || kindFilter());

  const updateSearch = (patch: Partial<DiffsSearch>) => {
    const next: DiffsSearch = {
      host: hostFilter() || undefined,
      kind: kindFilter() || undefined,
      ...patch,
    };
    if (!next.host) delete next.host;
    if (!next.kind) delete next.kind;
    setVisibleCount(DIFFS_PAGE_SIZE);
    void navigate({ to: "/diffs", search: next as never, replace: true });
  };

  createEffect(
    () => [hostFilter(), kindFilter()] as const,
    ([host, kind]) => {
      setVisibleCount(DIFFS_PAGE_SIZE);
      void ensureDiffsLoaded({ host, kind });
    },
  );

  // Re-fetch active filtered diffs after a session token change reloads core state.
  createEffect(
    () => fleetStore.coreLoaded(),
    (loaded) => {
      if (loaded && !fleetStore.diffsLoaded()) {
        void ensureDiffsLoaded({ host: hostFilter(), kind: kindFilter() });
      }
    },
  );

  const hosts = createMemo(() => collectDiffHosts(sources(), diffs(), hostFilter()));
  const kinds = createMemo(() =>
    collectDiffKinds(diffs(), entities(), fleetStore.knownDiffKinds(), kindFilter()),
  );

  const filtered = createMemo(() => {
    const h = hostFilter();
    const k = kindFilter();
    return diffs()
      .filter((d) => (!h || d.host === h) && (!k || d.kind === k))
      .sort((a, b) => b.changed_at - a.changed_at || b.id - a.id);
  });

  const visibleRows = createMemo(() => {
    const limit = visibleCount();
    const rows = filtered();
    return limit === null ? rows : rows.slice(0, limit);
  });
  const remainingCount = () => Math.max(0, filtered().length - visibleRows().length);

  const handleLoadOlder = async () => {
    const prevCount = filtered().length;
    await loadMoreDiffs();
    setVisibleCount((n) => {
      if (n === null) return null;
      return Math.max(n, prevCount) + DIFFS_PAGE_SIZE;
    });
  };

  return (
    <div class="flex flex-col gap-4">
      <div class="flex flex-wrap items-end justify-between gap-3">
        <div>
          <div class="flex flex-wrap items-baseline gap-2.5">
            <h1 class="text-base font-semibold tracking-tight">Live Change Stream</h1>
            <Show when={fleetStore.diffsLoaded() && !fleetStore.diffsLoading()}>
              <span class="font-mono text-xs tabular-nums" style={{ color: "var(--text-muted)" }}>
                {filtered().length} {filtered().length === 1 ? "transition" : "transitions"}
                <Show when={fleetStore.diffsHasMore()}>
                  {" "}
                  <span style={{ color: "var(--text-secondary)" }}>(more available)</span>
                </Show>
              </span>
            </Show>
          </div>
          <p class="mt-0.5 text-xs" style={{ color: "var(--text-muted)" }}>
            Append-only payload transitions recorded only when an entity hash changes.
          </p>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <select
            aria-label="Filter diffs by host"
            value={hostFilter()}
            onChange={(e) => {
              updateSearch({ host: e.currentTarget.value || undefined });
            }}
            class="min-h-[40px] w-40 rounded-lg border px-2.5 py-1 font-mono text-xs sm:min-h-8"
            style={{ background: "var(--surface)", "border-color": "var(--border)", color: "var(--text)" }}
          >
            <option value="">All hosts</option>
            <For each={hosts()}>{(h) => <option value={h}>{h}</option>}</For>
          </select>
          <select
            aria-label="Filter diffs by kind"
            value={kindFilter()}
            onChange={(e) => {
              updateSearch({ kind: e.currentTarget.value || undefined });
            }}
            class="min-h-[40px] w-40 rounded-lg border px-2.5 py-1 font-mono text-xs sm:min-h-8"
            style={{ background: "var(--surface)", "border-color": "var(--border)", color: "var(--text)" }}
          >
            <option value="">All kinds</option>
            <For each={kinds()}>{(k) => <option value={k}>{k}</option>}</For>
          </select>
          <Show when={hasActiveFilter()}>
            <button
              type="button"
              onClick={() => updateSearch({ host: undefined, kind: undefined })}
              class="min-h-[40px] rounded-lg border px-2.5 py-1 font-mono text-xs transition-colors hover:border-[var(--border-strong)] sm:min-h-8"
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
      </div>

      <Show
        when={filtered().length > 0}
        fallback={
          <div
            class="rounded-xl border p-10 text-center font-mono text-xs"
            style={{ background: "var(--surface)", "border-color": "var(--border)", color: "var(--text-muted)" }}
          >
            <Show
              when={!fleetStore.diffsLoading()}
              fallback={<span>Loading transitions...</span>}
            >
              <span>
                {hasActiveFilter()
                  ? "No transitions recorded for the current filter."
                  : "No recent transitions recorded."}
              </span>
            </Show>
          </div>
        }
      >
        <div class="flex flex-col gap-2.5">
          <For each={visibleRows()}>
            {(t) => (
              <DiffView
                transition={t}
                onInspect={() =>
                  fleetStore.setInspectorTarget({
                    host: t.host,
                    key: t.entity_key,
                    sourceId: t.source_id || "",
                  })
                }
              />
            )}
          </For>
          <Show when={remainingCount() > 0 || fleetStore.diffsHasMore()}>
            <div class="flex flex-wrap items-center justify-center gap-2 pt-2">
              <Show when={remainingCount() > 0}>
                <button
                  type="button"
                  onClick={() => setVisibleCount((n) => (n === null ? null : n + DIFFS_PAGE_SIZE))}
                  class="rounded-lg border px-3.5 py-1.5 font-mono text-xs font-medium transition-colors hover:border-[var(--border-strong)]"
                  style={{
                    background: "var(--surface)",
                    "border-color": "var(--border)",
                    color: "var(--text)",
                  }}
                >
                  Show {Math.min(DIFFS_PAGE_SIZE, remainingCount())} more ({remainingCount()} remaining)
                </button>
                <button
                  type="button"
                  onClick={() => setVisibleCount(null)}
                  class="rounded-lg border px-3.5 py-1.5 font-mono text-xs transition-colors hover:border-[var(--border-strong)]"
                  style={{
                    background: "var(--surface-subtle)",
                    "border-color": "var(--border)",
                    color: "var(--text-secondary)",
                  }}
                >
                  Show all ({filtered().length})
                </button>
              </Show>
              <Show when={fleetStore.diffsHasMore()}>
                <button
                  type="button"
                  disabled={fleetStore.diffsLoadingMore()}
                  onClick={() => void handleLoadOlder()}
                  class="rounded-lg border px-3.5 py-1.5 font-mono text-xs font-medium transition-colors hover:border-[var(--border-strong)] disabled:opacity-50"
                  style={{
                    background: "var(--surface)",
                    "border-color": "var(--border)",
                    color: "var(--accent)",
                  }}
                >
                  {fleetStore.diffsLoadingMore() ? "Loading older diffs..." : "Load older diffs"}
                </button>
              </Show>
            </div>
          </Show>
        </div>
      </Show>
    </div>
  );
}
