import { For, Show, createEffect, createMemo, onCleanup } from "solid-js";
import { useNavigate } from "@tanstack/solid-router";
import {
  anomaliesCollection,
  ensureEntitiesLoaded,
  entitiesCollection,
  fleetStore,
  isSourceStale,
  registerViewConsumer,
  sourcesCollection,
} from "../db/fleetStore";
import { useCollectionRows } from "../db/useLiveQuery";
import { FLEET_DOMAINS, domainForCategory, domainForKind } from "../lib/domains";
import { formatAge } from "../lib/format";

interface CellSummary {
  entities: number;
  critical: number;
  warn: number;
  info: number;
}

export function FleetPage() {
  const navigate = useNavigate();
  const anomalies = useCollectionRows(anomaliesCollection);
  const sources = useCollectionRows(sourcesCollection);
  const entities = useCollectionRows(entitiesCollection);

  onCleanup(registerViewConsumer("entities"));

  createEffect(
    () => true,
    () => {
      void ensureEntitiesLoaded();
    },
  );

  const hosts = createMemo(() => {
    const set = new Set<string>();
    for (const s of sources()) set.add(s.host);
    for (const a of anomalies()) set.add(a.host);
    for (const e of entities()) set.add(e.host);
    return Array.from(set).sort();
  });
  const totalEntitiesCount = () => fleetStore.health()?.entities_count;

  // Keep matrix independent of the 1s clock signal so `<For>` never tears down DOM rows per tick.
  const matrix = createMemo(() => {
    return hosts().map((host) => {
      const hostSources = sources().filter((s) => s.host === host);
      const latestSeen = hostSources.reduce((m, s) => Math.max(m, s.last_seen_at), 0);
      const hostAnoms = anomalies().filter((a) => a.host === host && a.state === "active");
      const hostEnts = entities().filter((e) => e.host === host);

      const cells: Record<string, CellSummary> = {};
      for (const d of FLEET_DOMAINS) {
        cells[d.id] = { entities: 0, critical: 0, warn: 0, info: 0 };
      }
      for (const e of hostEnts) {
        const d = domainForKind(e.kind);
        if (cells[d]) cells[d].entities += 1;
      }
      for (const a of hostAnoms) {
        const d = domainForCategory(a.category);
        if (!cells[d]) continue;
        if (a.severity === "critical") cells[d].critical += 1;
        else if (a.severity === "warn") cells[d].warn += 1;
        else cells[d].info += 1;
      }

      return {
        host,
        hostSources,
        sourceCount: hostSources.length,
        entityCount: hostEnts.length,
        activeCount: hostAnoms.length,
        criticalCount: hostAnoms.filter((a) => a.severity === "critical").length,
        latestSeen,
        cells,
      };
    });
  });

  return (
    <div class="flex flex-col gap-4">
      <div class="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 class="text-base font-semibold tracking-tight">Fleet Matrix</h1>
          <p class="mt-0.5 text-xs" style={{ color: "var(--text-muted)" }}>
            Quiet when healthy — degraded operational domains light up with active anomaly counts.
          </p>
        </div>
        <span class="min-h-[16px] font-mono text-xs tabular-nums" style={{ color: "var(--text-muted)" }}>
          <Show when={fleetStore.coreLoaded() && fleetStore.entitiesLoaded()}>
            {hosts().length} hosts · {sources().length} sources · {entities().length}
            <Show when={fleetStore.entitiesTruncated()} fallback={" entities loaded"}>
              <span style={{ color: "var(--warn-text)" }}>
                {totalEntitiesCount() !== undefined
                  ? ` / ${totalEntitiesCount()} entities loaded (capped)`
                  : " entities loaded (capped)"}
              </span>
            </Show>
          </Show>
        </span>
      </div>

      <Show when={fleetStore.entitiesLoaded() && fleetStore.entitiesTruncated()}>
        <div
          role="status"
          class="rounded-xl border px-4 py-2.5 text-xs"
          style={{
            background: "var(--warn-soft)",
            "border-color": "oklch(0.81 0.155 78 / 0.4)",
            color: "var(--warn-text)",
          }}
        >
          Per-host entity counts reflect the first <span class="font-mono tabular-nums">{entities().length}</span>
          <Show when={totalEntitiesCount() !== undefined}>
            {" "}of <span class="font-mono tabular-nums">{totalEntitiesCount()}</span>
          </Show>{" "}
          fleet entities (client cap).
        </div>
      </Show>

      <Show
        when={matrix().length > 0}
        fallback={
          <div
            class="rounded-xl border p-10 text-center font-mono text-xs"
            style={{ background: "var(--surface)", "border-color": "var(--border)", color: "var(--text-muted)" }}
          >
            No fleet hosts reported yet.
          </div>
        }
      >
        <div
          class="overflow-x-auto rounded-xl border"
          style={{ background: "var(--surface)", "border-color": "var(--border)" }}
        >
          <table class="w-full border-collapse text-left text-xs">
            <thead>
              <tr class="border-b font-mono text-[10.5px] uppercase tracking-wider" style={{ "border-color": "var(--border)", color: "var(--text-muted)" }}>
                <th class="px-4 py-3 font-semibold">Host</th>
                <For each={FLEET_DOMAINS}>
                  {(d) => <th class="px-3 py-3 text-center font-semibold">{d.shortLabel}</th>}
                </For>
                <th class="px-4 py-3 text-right font-semibold">Heartbeat</th>
              </tr>
            </thead>
            <tbody>
              <For each={matrix()}>
                {(row) => {
                  const staleSources = () => {
                    const now = fleetStore.nowSecs();
                    const grace = fleetStore.staleGraceSecs();
                    return row.hostSources.filter((s) => isSourceStale(s, now, grace)).length;
                  };
                  return (
                  <tr
                    class="border-b last:border-b-0 transition-colors hover:bg-[var(--surface-subtle)]"
                    style={{ "border-color": "var(--border)" }}
                  >
                    <td class="px-4 py-3">
                      <button
                        type="button"
                        onClick={() => void navigate({ to: "/", search: { host: row.host } as never })}
                        class="flex min-h-[40px] min-w-[40px] items-center gap-2 text-left font-mono text-xs font-semibold hover:underline sm:min-h-0 sm:min-w-0"
                        style={{ color: "var(--text)" }}
                      >
                        <span
                          class="h-2 w-2 rounded-full"
                          style={{
                            background:
                              row.criticalCount > 0
                                ? "var(--crit)"
                                : row.activeCount > 0 || staleSources() > 0
                                  ? "var(--warn)"
                                  : "var(--ok)",
                          }}
                        />
                        <span>{row.host}</span>
                      </button>
                      <div class="mt-0.5 pl-4 font-mono text-[10.5px] tabular-nums" style={{ color: "var(--text-muted)" }}>
                        {row.sourceCount} src · {row.entityCount} ent
                        <Show when={staleSources() > 0}>
                          <span style={{ color: "var(--warn-text)" }}> · {staleSources()} stale</span>
                        </Show>
                      </div>
                    </td>

                    <For each={FLEET_DOMAINS}>
                      {(d) => {
                        const cell = () => row.cells[d.id];
                        const totalIssues = () => cell().critical + cell().warn + cell().info;
                        const bg = () =>
                          cell().critical > 0
                            ? "var(--crit-soft)"
                            : cell().warn > 0
                              ? "var(--warn-soft)"
                              : cell().info > 0
                                ? "var(--info-soft)"
                                : "transparent";
                        const fg = () =>
                          cell().critical > 0
                            ? "var(--crit-text)"
                            : cell().warn > 0
                              ? "var(--warn-text)"
                              : cell().info > 0
                                ? "var(--info-text)"
                                : "var(--text-muted)";

                        return (
                          <td class="px-2 py-2.5 text-center">
                            <button
                              type="button"
                              onClick={() => {
                                if (totalIssues() > 0) {
                                  void navigate({ to: "/", search: { host: row.host } as never });
                                } else {
                                  void navigate({ to: "/entities", search: { host: row.host } as never });
                                }
                              }}
                              title={`${row.host} · ${d.label}: ${cell().entities} entities, ${totalIssues()} active anomalies`}
                              class="inline-flex min-h-[40px] min-w-[44px] flex-col items-center justify-center rounded-lg border px-2 py-1 font-mono text-[11px] tabular-nums transition-colors hover:border-[var(--border-strong)] sm:min-h-8"
                              style={{
                                background: bg(),
                                "border-color": totalIssues() > 0 ? fg() : "var(--border)",
                                color: fg(),
                              }}
                            >
                              <Show
                                when={totalIssues() > 0}
                                fallback={<span>{cell().entities > 0 ? `${cell().entities}` : "·"}</span>}
                              >
                                <span class="font-bold">
                                  {cell().critical > 0 ? `${cell().critical}C` : ""}
                                  {cell().critical > 0 && cell().warn > 0 ? " " : ""}
                                  {cell().warn > 0 ? `${cell().warn}W` : ""}
                                  {cell().critical === 0 && cell().warn === 0 ? `${cell().info}I` : ""}
                                </span>
                              </Show>
                            </button>
                          </td>
                        );
                      }}
                    </For>

                    <td class="px-4 py-3 text-right font-mono text-[11px] tabular-nums" style={{ color: "var(--text-muted)" }}>
                      {formatAge(row.latestSeen, fleetStore.nowSecs())}
                    </td>
                  </tr>
                  );
                }}
              </For>
            </tbody>
          </table>
        </div>
      </Show>
    </div>
  );
}
