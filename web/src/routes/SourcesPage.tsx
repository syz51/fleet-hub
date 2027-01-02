import { For, Show, createMemo, createSignal } from "solid-js";
import { Dialog } from "@kobalte/core/dialog";
import {
  computeStaleSourceKey,
  fleetStore,
  isSourceStale,
  retireSourceAction,
  sortSourceKeys,
  sourcesCollection,
  type SourceKeyedRecord,
} from "../db/fleetStore";
import { useCollectionRows } from "../db/useLiveQuery";
import { Icon } from "../components/Icon";
import { formatAge, formatDuration, formatExactTime } from "../lib/format";

function shallowArrayEq<T>(a: readonly T[], b: readonly T[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!Object.is(a[i], b[i])) return false;
  }
  return true;
}

export function SourcesPage() {
  const sources = useCollectionRows(sourcesCollection);
  const [retireTarget, setRetireTarget] = createSignal<SourceKeyedRecord | null>(null);
  const [busy, setBusy] = createSignal(false);

  const sourceByPk = createMemo(() => {
    const map = new Map<string, SourceKeyedRecord>();
    for (const s of sources()) map.set(s._pk, s);
    return map;
  });

  // Memoize only the set of currently stale source keys so `sortedKeys` never
  // re-sorts on clock ticks when staleness membership has not changed.
  const stalePksKey = createMemo(() =>
    computeStaleSourceKey(sources(), fleetStore.nowSecs(), fleetStore.staleGraceSecs()),
  );

  const sortedKeys = createMemo(
    () => sortSourceKeys(sources(), stalePksKey()),
    { equals: shallowArrayEq },
  );

  const confirmRetire = async () => {
    const target = retireTarget();
    if (!target) return;
    setBusy(true);
    try {
      const ok = await retireSourceAction(target.host, target.source_id);
      if (ok) setRetireTarget(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div class="flex flex-col gap-4">
      <div class="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 class="text-base font-semibold tracking-tight">Collector Sources</h1>
          <p class="mt-0.5 text-xs" style={{ color: "var(--text-muted)" }}>
            Every source declares an expected heartbeat interval; silence triggers <code class="font-mono">source_stale</code> automatically.
          </p>
        </div>
        <span class="min-h-[16px] font-mono text-xs tabular-nums" style={{ color: "var(--text-muted)" }}>
          <Show when={fleetStore.coreLoaded()}>
            {sources().length} registered sources
          </Show>
        </span>
      </div>

      <div
        class="overflow-x-auto rounded-xl border"
        style={{ background: "var(--surface)", "border-color": "var(--border)" }}
      >
        <table class="w-full border-collapse text-left text-xs">
          <thead>
            <tr class="border-b font-mono text-[10.5px] uppercase tracking-wider" style={{ "border-color": "var(--border)", color: "var(--text-muted)" }}>
              <th class="px-4 py-3 font-semibold">Host</th>
              <th class="px-4 py-3 font-semibold">Source ID</th>
              <th class="px-4 py-3 font-semibold">Freshness</th>
              <th class="px-4 py-3 font-semibold">Interval</th>
              <th class="px-4 py-3 font-semibold">Status</th>
              <th class="px-4 py-3 text-right font-semibold">Action</th>
            </tr>
          </thead>
          <tbody>
            <For each={sortedKeys()}>
              {(pk) => {
                const src = createMemo<SourceKeyedRecord | undefined>(
                  (prev) => sourceByPk().get(pk) ?? prev,
                );
                const ageSecs = createMemo(() =>
                  Math.max(0, fleetStore.nowSecs() - (src()?.last_seen_at ?? 0)),
                );
                const stale = createMemo(() => {
                  const s = src();
                  return s
                    ? isSourceStale(s, fleetStore.nowSecs(), fleetStore.staleGraceSecs())
                    : false;
                });
                const pct = createMemo(() =>
                  Math.min(
                    100,
                    Math.round((ageSecs() / Math.max(1, src()?.expected_interval_secs ?? 1)) * 100),
                  ),
                );
                return (
                  <tr class="border-b last:border-b-0 hover:bg-[var(--surface-subtle)]" style={{ "border-color": "var(--border)" }}>
                    <td class="px-4 py-3 font-mono font-medium">{src()?.host ?? ""}</td>
                    <td class="px-4 py-3 font-mono" style={{ color: "var(--text-secondary)" }}>
                      {src()?.source_id ?? ""}
                    </td>
                    <td class="px-4 py-3">
                      <div class="flex items-center gap-2.5">
                        <div class="h-1.5 w-20 overflow-hidden rounded-full" style={{ background: "var(--surface-elevated)" }}>
                          <div
                            class="h-full rounded-full"
                            style={{
                              width: `${pct()}%`,
                              background: stale() ? "var(--crit)" : pct() > 80 ? "var(--warn)" : "var(--ok)",
                            }}
                          />
                        </div>
                        <time
                          class="font-mono text-[11px] tabular-nums"
                          style={{ color: stale() ? "var(--crit-text)" : "var(--text-muted)" }}
                          title={formatExactTime(src()?.last_seen_at ?? 0)}
                        >
                          {formatAge(src()?.last_seen_at ?? 0, fleetStore.nowSecs())}
                        </time>
                      </div>
                    </td>
                    <td class="px-4 py-3 font-mono tabular-nums" style={{ color: "var(--text-muted)" }}>
                      {formatDuration(src()?.expected_interval_secs ?? 0)}
                    </td>
                    <td class="px-4 py-3">
                      <span
                        class="rounded px-1.5 py-0.5 font-mono text-[10.5px] font-semibold uppercase"
                        style={{
                          background: stale() ? "var(--crit-soft)" : "var(--ok-soft)",
                          color: stale() ? "var(--crit-text)" : "var(--ok-text)",
                        }}
                      >
                        {stale() ? "stale" : src()?.last_status || "ok"}
                      </span>
                    </td>
                    <td class="px-4 py-3 text-right">
                      <button
                        type="button"
                        onClick={() => {
                          const current = src();
                          if (current) setRetireTarget(current);
                        }}
                        class="inline-flex min-h-[40px] min-w-[40px] items-center justify-center gap-1 rounded-md border px-2 py-1 text-xs transition-colors hover:border-[var(--crit)] sm:min-h-8 sm:min-w-0"
                        style={{
                          background: "var(--surface-elevated)",
                          "border-color": "var(--border)",
                          color: "var(--text-secondary)",
                        }}
                      >
                        <Icon name="trash" size={12} />
                        <span>Retire</span>
                      </button>
                    </td>
                  </tr>
                );
              }}
            </For>
          </tbody>
        </table>
      </div>

      <Dialog open={retireTarget() !== null} onOpenChange={(o) => !o && setRetireTarget(null)}>
        <Dialog.Portal>
          <Dialog.Overlay class="fixed inset-0 z-50" style={{ background: "oklch(0.05 0.01 255 / 0.65)" }} />
          <div class="fixed inset-0 z-50 flex items-center justify-center p-4">
            <Dialog.Content
              class="surface-enter w-full max-w-md rounded-xl border p-5"
              style={{
                background: "var(--surface)",
                "border-color": "var(--border-strong)",
                "box-shadow": "var(--shadow-popover)",
              }}
            >
              <Dialog.Title class="text-sm font-semibold" style={{ color: "var(--text)" }}>
                Retire collector source?
              </Dialog.Title>
              <Dialog.Description class="mt-2 text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                This atomically removes{" "}
                <code class="font-mono font-semibold">{retireTarget()?.source_id}</code> on{" "}
                <code class="font-mono font-semibold">{retireTarget()?.host}</code>, prunes its tracked entities, and resolves its open anomalies.
              </Dialog.Description>
              <div class="mt-4 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setRetireTarget(null)}
                  class="rounded-lg border px-3 py-1.5 text-xs font-medium"
                  style={{ background: "var(--surface-elevated)", "border-color": "var(--border)", color: "var(--text)" }}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={busy()}
                  onClick={() => void confirmRetire()}
                  class="rounded-lg border px-3 py-1.5 text-xs font-semibold"
                  style={{
                    background: "var(--crit-soft)",
                    "border-color": "oklch(0.665 0.21 25 / 0.5)",
                    color: "var(--crit-text)",
                  }}
                >
                  {busy() ? "Retiring..." : "Retire Source"}
                </button>
              </div>
            </Dialog.Content>
          </div>
        </Dialog.Portal>
      </Dialog>
    </div>
  );
}
