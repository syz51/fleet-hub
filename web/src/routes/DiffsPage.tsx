import { For, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { diffsCollection, ensureDiffsLoaded, fleetStore, registerViewConsumer } from "../db/fleetStore";
import { useCollectionRows } from "../db/useLiveQuery";
import { DiffView } from "../components/DiffView";

const DIFFS_PAGE_SIZE = 30;

export function DiffsPage() {
  const diffs = useCollectionRows(diffsCollection);
  const [hostFilter, setHostFilter] = createSignal("");
  const [kindFilter, setKindFilter] = createSignal("");
  const [visibleCount, setVisibleCount] = createSignal<number | null>(DIFFS_PAGE_SIZE);

  onCleanup(registerViewConsumer("diffs"));

  createEffect(
    () => true,
    () => {
      void ensureDiffsLoaded();
    },
  );

  const hosts = createMemo(() => Array.from(new Set(diffs().map((d) => d.host))).sort());
  const kinds = createMemo(() => Array.from(new Set(diffs().map((d) => d.kind))).sort());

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

  return (
    <div class="flex flex-col gap-4">
      <div class="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 class="text-base font-semibold tracking-tight">Live Change Stream</h1>
          <p class="mt-0.5 text-xs" style={{ color: "var(--text-muted)" }}>
            Append-only payload transitions recorded only when an entity hash changes.
          </p>
        </div>
        <div class="flex items-center gap-2">
          <select
            aria-label="Filter diffs by host"
            value={hostFilter()}
            onChange={(e) => {
              setHostFilter(e.currentTarget.value);
              setVisibleCount(DIFFS_PAGE_SIZE);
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
              setKindFilter(e.currentTarget.value);
              setVisibleCount(DIFFS_PAGE_SIZE);
            }}
            class="min-h-[40px] w-40 rounded-lg border px-2.5 py-1 font-mono text-xs sm:min-h-8"
            style={{ background: "var(--surface)", "border-color": "var(--border)", color: "var(--text)" }}
          >
            <option value="">All kinds</option>
            <For each={kinds()}>{(k) => <option value={k}>{k}</option>}</For>
          </select>
        </div>
      </div>

      <Show
        when={filtered().length > 0}
        fallback={
          <div
            class="rounded-xl border p-10 text-center font-mono text-xs"
            style={{ background: "var(--surface)", "border-color": "var(--border)", color: "var(--text-muted)" }}
          >
            No recent transitions recorded.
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
          <Show when={remainingCount() > 0}>
            <div class="flex flex-wrap items-center justify-center gap-2 pt-2">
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
                class="rounded-lg border px-3 py-1.5 font-mono text-xs transition-colors hover:border-[var(--border-strong)]"
                style={{
                  background: "var(--surface-subtle)",
                  "border-color": "var(--border)",
                  color: "var(--text-secondary)",
                }}
              >
                Show all ({filtered().length})
              </button>
            </div>
          </Show>
        </div>
      </Show>
    </div>
  );
}
