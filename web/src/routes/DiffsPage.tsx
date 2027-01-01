import { For, Show, createEffect, createMemo, createSignal } from "solid-js";
import { diffsCollection, ensureDiffsLoaded, fleetStore } from "../db/fleetStore";
import { useCollectionRows } from "../db/useLiveQuery";
import { DiffView } from "../components/DiffView";

export function DiffsPage() {
  const diffs = useCollectionRows(diffsCollection);
  const [hostFilter, setHostFilter] = createSignal("");
  const [kindFilter, setKindFilter] = createSignal("");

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
            onChange={(e) => setHostFilter(e.currentTarget.value)}
            class="min-h-8 rounded-lg border px-2.5 py-1 font-mono text-xs"
            style={{ background: "var(--surface)", "border-color": "var(--border)", color: "var(--text)" }}
          >
            <option value="">All hosts</option>
            <For each={hosts()}>{(h) => <option value={h}>{h}</option>}</For>
          </select>
          <select
            aria-label="Filter diffs by kind"
            value={kindFilter()}
            onChange={(e) => setKindFilter(e.currentTarget.value)}
            class="min-h-8 rounded-lg border px-2.5 py-1 font-mono text-xs"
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
          <For each={filtered()}>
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
        </div>
      </Show>
    </div>
  );
}
