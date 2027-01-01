import { For, Show, createEffect, createMemo, createSignal } from "solid-js";
import { useNavigate, useSearch } from "@tanstack/solid-router";
import {
  anomaliesCollection,
  ensureAnomalyStateLoaded,
  fleetStore,
  mutateAnomaly,
  registerViewConsumer,
  sourcesCollection,
} from "../db/fleetStore";
import { useCollectionRows } from "../db/useLiveQuery";
import { EvidenceCard } from "../components/EvidenceCard";
import { Icon } from "../components/Icon";
import { SnoozePopover } from "../components/SnoozePopover";
import { runViewTransition, severityRank } from "../lib/domains";
import { formatAge, formatExactTime } from "../lib/format";
import {
  STATE_LABELS,
  VALID_SEVERITIES,
  VALID_STATES,
  type AnomalyRecord,
  type AnomalyState,
} from "../lib/types";

export interface TriageSearch {
  state?: AnomalyState;
  severity?: string;
  category?: string;
  host?: string;
  grouped?: boolean;
}

interface AnomalyCluster {
  key: string;
  host: string;
  category: string;
  severity: string;
  items: AnomalyRecord[];
  oldestTs: number;
}

function severityStyles(sev: string): { accent: string; soft: string; text: string } {
  if (sev === "critical") return { accent: "var(--crit)", soft: "var(--crit-soft)", text: "var(--crit-text)" };
  if (sev === "info") return { accent: "var(--info)", soft: "var(--info-soft)", text: "var(--info-text)" };
  return { accent: "var(--warn)", soft: "var(--warn-soft)", text: "var(--warn-text)" };
}

export function TriagePage() {
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as () => TriageSearch;

  const anomalies = useCollectionRows(anomaliesCollection);
  const sources = useCollectionRows(sourcesCollection);

  const [expandedEvidence, setExpandedEvidence] = createSignal<Set<number>>(new Set());
  const [openClusters, setOpenClusters] = createSignal<Set<string>>(new Set());
  const [focusedId, setFocusedId] = createSignal<number | null>(null);
  const [busyId, setBusyId] = createSignal<number | null>(null);

  const activeState = createMemo<AnomalyState>(() => {
    const raw = search().state;
    return raw && VALID_STATES.includes(raw) ? raw : "active";
  });

  // Lazy-load suppressed/resolved anomalies only when those tabs are selected,
  // and keep them live-refreshed only while viewed.
  createEffect(
    () => activeState(),
    (st) => {
      if (st === "suppressed" || st === "resolved") {
        const release = registerViewConsumer(st);
        void ensureAnomalyStateLoaded(st);
        return release;
      }
      return undefined;
    },
  );

  const isTabLoading = () =>
    (activeState() === "suppressed" && fleetStore.suppressedLoading()) ||
    (activeState() === "resolved" && fleetStore.resolvedLoading());
  const sevFilter = () => search().severity || "";
  const catFilter = () => search().category || "";
  const hostFilter = () => search().host || "";
  const grouped = () => search().grouped !== false;

  const updateSearch = (patch: Partial<TriageSearch>) => {
    const next: TriageSearch = {
      state: activeState(),
      severity: sevFilter() || undefined,
      category: catFilter() || undefined,
      host: hostFilter() || undefined,
      grouped: grouped(),
      ...patch,
    };
    if (next.state === "active") delete next.state;
    if (!next.severity) delete next.severity;
    if (!next.category) delete next.category;
    if (!next.host) delete next.host;
    if (next.grouped !== false) delete next.grouped;
    runViewTransition(() => {
      void navigate({ to: "/", search: next as never, replace: true });
    });
  };

  // Counts by state via reactive TanStack DB rows
  const stateCounts = createMemo(() => {
    const counts: Record<AnomalyState, number> = {
      active: 0,
      acked: 0,
      snoozed: 0,
      suppressed: 0,
      resolved: 0,
    };
    for (const a of anomalies()) {
      const s = a.state as AnomalyState;
      if (s in counts) counts[s] += 1;
    }
    return counts;
  });

  const loadedActiveCount = () => stateCounts().active;
  const effectiveActiveCount = () =>
    Math.max(loadedActiveCount(), fleetStore.health()?.active_anomalies ?? 0);
  const isActiveTruncated = () =>
    (fleetStore.health()?.active_anomalies ?? 0) > loadedActiveCount();

  // Items matching the current state tab
  const stateRows = createMemo(() => {
    const st = activeState();
    return anomalies().filter((a) => a.state === st);
  });

  // Facets calculated over current state rows
  const facets = createMemo(() => {
    const rows = stateRows();
    const bySev = new Map<string, number>();
    const byCat = new Map<string, number>();
    const byHost = new Map<string, number>();
    for (const r of rows) {
      bySev.set(r.severity, (bySev.get(r.severity) ?? 0) + 1);
      byCat.set(r.category, (byCat.get(r.category) ?? 0) + 1);
      byHost.set(r.host, (byHost.get(r.host) ?? 0) + 1);
    }
    return {
      bySev,
      categories: Array.from(byCat.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
      hosts: Array.from(byHost.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
    };
  });

  const filtered = createMemo(() => {
    const sv = sevFilter();
    const ct = catFilter();
    const hs = hostFilter();
    return stateRows()
      .filter((a) => (!sv || a.severity === sv) && (!ct || a.category === ct) && (!hs || a.host === hs))
      .sort((a, b) => {
        const sr = severityRank(b.severity) - severityRank(a.severity);
        if (sr !== 0) return sr;
        return a.first_seen_at - b.first_seen_at;
      });
  });

  const viewModel = createMemo(() => {
    const rows = filtered();
    const criticals = rows.filter((r) => r.severity === "critical");
    const nonCriticals = rows.filter((r) => r.severity !== "critical");

    if (!grouped()) {
      return { criticals, singles: nonCriticals, clusters: [] as AnomalyCluster[] };
    }

    const map = new Map<string, AnomalyRecord[]>();
    for (const item of nonCriticals) {
      const k = `${item.host}::${item.category}`;
      const arr = map.get(k) || [];
      arr.push(item);
      map.set(k, arr);
    }
    const singles: AnomalyRecord[] = [];
    const clusters: AnomalyCluster[] = [];
    for (const [key, items] of map.entries()) {
      if (items.length === 1) {
        singles.push(items[0]);
      } else {
        const topSev = items.some((i) => i.severity === "warn") ? "warn" : "info";
        const oldestTs = Math.min(...items.map((i) => i.first_seen_at || 0));
        clusters.push({
          key,
          host: items[0].host,
          category: items[0].category,
          severity: topSev,
          items,
          oldestTs,
        });
      }
    }
    clusters.sort((a, b) => severityRank(b.severity) - severityRank(a.severity) || b.items.length - a.items.length);
    return { criticals, singles, clusters };
  });

  const hasFilters = () => Boolean(sevFilter() || catFilter() || hostFilter());
  const distinctHostCount = createMemo(() => new Set(sources().map((s) => s.host)).size);

  const toggleEvidence = (id: number) => {
    setExpandedEvidence((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleCluster = (key: string) => {
    setOpenClusters((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const runAction = async (id: number, action: "ack" | "snooze" | "resolve", durationSecs?: number) => {
    setBusyId(id);
    try {
      await mutateAnomaly(id, action, durationSecs);
    } finally {
      setBusyId(null);
    }
  };

  // Keyboard-first triage shortcuts (j/k navigate, e evidence, a ack, r resolve, Enter inspect)
  createEffect(
    () => true,
    () => {
      const onKey = (e: KeyboardEvent) => {
        if (e.metaKey || e.ctrlKey || e.altKey) return;
        if (fleetStore.commandOpen() || fleetStore.authDialogOpen() || fleetStore.inspectorTarget()) return;
        const target = e.target as HTMLElement | null;
        if (
          target?.closest(
            "input, textarea, select, button, a, summary, [role='button'], [contenteditable='true']",
          )
        ) {
          return;
        }
        const list = filtered();
        if (list.length === 0) return;

        if (e.key === "j" || e.key === "k") {
          e.preventDefault();
          const cur = focusedId();
          const idx = cur === null ? -1 : list.findIndex((x) => x.id === cur);
          const nextIdx =
            e.key === "j"
              ? (idx + 1) % list.length
              : (idx <= 0 ? list.length - 1 : idx - 1);
          setFocusedId(list[nextIdx].id);
        } else if (focusedId() !== null) {
          const item = list.find((x) => x.id === focusedId());
          if (!item) return;
          if (e.key === "e") {
            e.preventDefault();
            toggleEvidence(item.id);
          } else if (e.key === "Enter") {
            e.preventDefault();
            fleetStore.setInspectorTarget({ host: item.host, key: item.entity_key });
          } else if (e.key === "a" && item.state === "active") {
            e.preventDefault();
            void runAction(item.id, "ack");
          } else if (e.key === "r" && item.state !== "resolved") {
            e.preventDefault();
            void runAction(item.id, "resolve");
          }
        }
      };
      window.addEventListener("keydown", onKey);
      return () => window.removeEventListener("keydown", onKey);
    },
  );

  const AnomalyCard = (p: { item: AnomalyRecord }) => {
    const st = () => severityStyles(p.item.severity);
    const isExpanded = () => expandedEvidence().has(p.item.id);
    const isFocused = () => focusedId() === p.item.id;
    const isBusy = () => busyId() === p.item.id;
    const canAckOrSnooze = () => p.item.state === "active" || p.item.state === "acked" || p.item.state === "snoozed";

    return (
      <article
        onClick={() => setFocusedId(p.item.id)}
        class="surface-enter rounded-xl border p-4 transition-colors"
        style={{
          background:
            p.item.severity === "critical"
              ? "linear-gradient(95deg, var(--crit-soft), var(--surface) 38%)"
              : "var(--surface)",
          "border-color": isFocused()
            ? "var(--accent-border)"
            : p.item.severity === "critical"
              ? "oklch(0.665 0.21 25 / 0.38)"
              : "var(--border)",
          "border-left-width": "3px",
          "border-left-color": st().accent,
        }}
      >
        <div class="flex flex-wrap items-start justify-between gap-3">
          <div class="min-w-0 flex-1 basis-72">
            <div class="flex flex-wrap items-center gap-1.5">
              <span
                class="rounded px-1.5 py-0.5 font-mono text-[10.5px] font-bold uppercase tracking-wide"
                style={{ background: st().soft, color: st().text }}
              >
                {p.item.severity}
              </span>
              <span
                class="rounded px-1.5 py-0.5 font-mono text-[11px]"
                style={{ background: "var(--surface-elevated)", color: "var(--text-secondary)" }}
              >
                {p.item.host}
              </span>
              <span
                class="rounded px-1.5 py-0.5 font-mono text-[11px]"
                style={{ background: "var(--surface-elevated)", color: "var(--text-muted)" }}
              >
                {p.item.category}
              </span>
              <Show when={p.item.flapping}>
                <span
                  class="rounded border px-1.5 py-0.5 font-mono text-[10.5px]"
                  style={{
                    background: "var(--warn-soft)",
                    "border-color": "oklch(0.81 0.155 78 / 0.4)",
                    color: "var(--warn-text)",
                  }}
                >
                  flapping ({p.item.flap_count ?? 0})
                </span>
              </Show>
              <Show when={p.item.suppressed_by}>
                <span
                  class="rounded border px-1.5 py-0.5 font-mono text-[10.5px]"
                  style={{
                    background: "var(--suppressed-soft)",
                    "border-color": "oklch(0.74 0.155 292 / 0.4)",
                    color: "var(--suppressed-text)",
                  }}
                >
                  suppressed: {p.item.suppressed_by}
                </span>
              </Show>
            </div>

            <h3 class="mt-1.5 text-sm font-semibold leading-snug" style={{ color: "var(--text)" }}>
              {p.item.title}
            </h3>
            <Show when={p.item.summary}>
              <p class="mt-1 text-[13px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                {p.item.summary}
              </p>
            </Show>

            <div class="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] tabular-nums" style={{ color: "var(--text-muted)" }}>
              <span class="truncate max-w-full" title={p.item.entity_key}>{p.item.entity_key}</span>
              <span>
                opened{" "}
                <time class="border-b border-dotted" title={formatExactTime(p.item.first_seen_at)}>
                  {formatAge(p.item.first_seen_at, fleetStore.nowSecs())}
                </time>
              </span>
              <span>
                seen{" "}
                <time class="border-b border-dotted" title={formatExactTime(p.item.last_seen_at)}>
                  {formatAge(p.item.last_seen_at, fleetStore.nowSecs())}
                </time>
              </span>
              <Show when={p.item.state === "snoozed" && p.item.snoozed_until > 0}>
                <span style={{ color: "var(--warn-text)" }}>
                  snoozed until {formatExactTime(p.item.snoozed_until)}
                </span>
              </Show>
            </div>
          </div>

          <div class="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => toggleEvidence(p.item.id)}
              class="inline-flex min-h-8 items-center rounded-md border px-2.5 py-1 text-xs font-medium transition-colors hover:border-[var(--border-strong)]"
              style={{
                background: isExpanded() ? "var(--accent-soft)" : "var(--surface-elevated)",
                "border-color": isExpanded() ? "var(--accent-border)" : "var(--border)",
                color: isExpanded() ? "var(--accent)" : "var(--text-secondary)",
              }}
            >
              {isExpanded() ? "Hide Evidence" : "Evidence"}
            </button>
            <button
              type="button"
              onClick={() => fleetStore.setInspectorTarget({ host: p.item.host, key: p.item.entity_key })}
              class="inline-flex min-h-8 items-center rounded-md border px-2.5 py-1 text-xs font-medium transition-colors hover:border-[var(--border-strong)]"
              style={{
                background: "var(--surface-elevated)",
                "border-color": "var(--border)",
                color: "var(--text-secondary)",
              }}
            >
              Inspect
            </button>
            <Show when={p.item.state === "active"}>
              <button
                type="button"
                disabled={isBusy()}
                onClick={() => void runAction(p.item.id, "ack")}
                class="inline-flex min-h-8 items-center rounded-md border px-2.5 py-1 text-xs font-medium transition-colors hover:border-[var(--border-strong)]"
                style={{
                  background: "var(--surface-elevated)",
                  "border-color": "var(--border)",
                  color: "var(--text)",
                }}
              >
                Ack
              </button>
            </Show>
            <Show when={canAckOrSnooze()}>
              <SnoozePopover
                disabled={isBusy()}
                onSnooze={(secs) => void runAction(p.item.id, "snooze", secs)}
              />
            </Show>
            <Show when={p.item.state !== "resolved"}>
              <button
                type="button"
                disabled={isBusy()}
                onClick={() => void runAction(p.item.id, "resolve")}
                class="inline-flex min-h-8 items-center rounded-md border px-2.5 py-1 text-xs font-medium transition-colors hover:border-[var(--border-strong)]"
                style={{
                  background: "var(--surface-elevated)",
                  "border-color": "var(--border)",
                  color: "var(--text-secondary)",
                }}
              >
                Resolve
              </button>
            </Show>
          </div>
        </div>

        <Show when={isExpanded()}>
          <EvidenceCard category={p.item.category} evidenceJson={p.item.evidence_json} />
        </Show>
      </article>
    );
  };

  return (
    <div class="flex flex-col gap-4">
      <Show when={isActiveTruncated()}>
        <div
          role="status"
          class="rounded-xl border px-4 py-2.5 text-xs"
          style={{
            background: "var(--warn-soft)",
            "border-color": "oklch(0.81 0.155 78 / 0.4)",
            color: "var(--warn-text)",
          }}
        >
          Showing {loadedActiveCount()} of {fleetStore.health()?.active_anomalies} active anomalies reported by <code class="font-mono">/v1/healthz</code>. Filter by host or category to inspect the rest.
        </div>
      </Show>

      {/* State toolbar + view controls */}
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div class="flex flex-wrap items-center gap-1.5" role="group" aria-label="Anomaly state filter">
          <For each={VALID_STATES}>
            {(st) => {
              const selected = () => activeState() === st;
              const count = () => (st === "active" ? effectiveActiveCount() : stateCounts()[st]);
              const isLazyUnloaded = () =>
                (st === "suppressed" && !fleetStore.suppressedLoaded()) ||
                (st === "resolved" && !fleetStore.resolvedLoaded());
              return (
                <button
                  type="button"
                  onClick={() => updateSearch({ state: st })}
                  class="inline-flex min-h-9 items-center gap-2 rounded-full border px-3 py-1 text-xs font-medium transition-colors"
                  style={{
                    background: selected() ? "var(--accent-soft)" : "var(--surface)",
                    "border-color": selected() ? "var(--accent-border)" : "var(--border)",
                    color: selected() ? "var(--accent)" : "var(--text-secondary)",
                    opacity: count() === 0 && !selected() && !isLazyUnloaded() ? 0.65 : 1,
                  }}
                >
                  <span>{STATE_LABELS[st]}</span>
                  <span
                    class="rounded-full px-1.5 py-0.5 font-mono text-[10.5px] tabular-nums"
                    style={{
                      background: selected() ? "var(--surface)" : "var(--surface-elevated)",
                      color: selected() ? "var(--text)" : "var(--text-muted)",
                    }}
                  >
                    {isLazyUnloaded() ? "–" : count()}
                  </span>
                </button>
              );
            }}
          </For>
        </div>

        <div class="flex items-center gap-2">
          <button
            type="button"
            onClick={() => updateSearch({ grouped: !grouped() })}
            class="inline-flex min-h-8 items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium"
            style={{
              background: grouped() ? "var(--surface-elevated)" : "var(--surface)",
              "border-color": "var(--border)",
              color: "var(--text-secondary)",
            }}
          >
            <Icon name="layers" size={13} />
            <span>{grouped() ? "Grouped" : "Flat list"}</span>
          </button>
          <Show when={grouped() && viewModel().clusters.length > 0}>
            <button
              type="button"
              onClick={() => {
                const allOpen = openClusters().size === viewModel().clusters.length;
                setOpenClusters(allOpen ? new Set<string>() : new Set<string>(viewModel().clusters.map((c) => c.key)));
              }}
              class="inline-flex min-h-8 items-center rounded-lg border px-2.5 py-1 text-xs font-medium"
              style={{
                background: "var(--surface)",
                "border-color": "var(--border)",
                color: "var(--text-secondary)",
              }}
            >
              {openClusters().size === viewModel().clusters.length ? "Collapse clusters" : "Expand clusters"}
            </button>
          </Show>
        </div>
      </div>

      {/* Facet chip bar (shown whenever current state has items or filters are active) */}
      <Show when={stateRows().length > 0 || hasFilters()}>
        <div
          class="flex flex-col gap-2 rounded-xl border p-3"
          style={{ background: "var(--surface)", "border-color": "var(--border)" }}
        >
          <div class="flex flex-wrap items-center gap-2">
            <span class="w-16 font-mono text-[10.5px] font-semibold uppercase tracking-wider" style={{ color: "var(--text-muted)" }}>
              Severity
            </span>
            <div class="flex flex-wrap items-center gap-1.5">
              <For each={VALID_SEVERITIES}>
                {(sev) => {
                  const selected = () => sevFilter() === sev;
                  const count = () => facets().bySev.get(sev) ?? 0;
                  const st = severityStyles(sev);
                  return (
                    <button
                      type="button"
                      onClick={() => updateSearch({ severity: selected() ? "" : sev })}
                      class="inline-flex min-h-7 items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium"
                      style={{
                        background: selected() ? st.soft : "var(--surface-subtle)",
                        "border-color": selected() ? st.accent : "var(--border)",
                        color: selected() ? st.text : "var(--text-secondary)",
                        opacity: count() === 0 && !selected() ? 0.5 : 1,
                      }}
                    >
                      <span class="h-1.5 w-1.5 rounded-full" style={{ background: st.accent }} />
                      <span>{sev}</span>
                      <span class="font-mono text-[10.5px] tabular-nums" style={{ color: "var(--text-muted)" }}>
                        {count()}
                      </span>
                    </button>
                  );
                }}
              </For>
            </div>
          </div>

          <Show when={facets().categories.length > 0}>
            <div class="flex flex-wrap items-center gap-2">
              <span class="w-16 font-mono text-[10.5px] font-semibold uppercase tracking-wider" style={{ color: "var(--text-muted)" }}>
                Category
              </span>
              <div class="flex flex-wrap items-center gap-1.5">
                <For each={facets().categories}>
                  {([cat, cnt]) => {
                    const selected = () => catFilter() === cat;
                    return (
                      <button
                        type="button"
                        onClick={() => updateSearch({ category: selected() ? "" : cat })}
                        class="inline-flex min-h-7 items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-[11px]"
                        style={{
                          background: selected() ? "var(--accent-soft)" : "var(--surface-subtle)",
                          "border-color": selected() ? "var(--accent-border)" : "var(--border)",
                          color: selected() ? "var(--accent)" : "var(--text-secondary)",
                        }}
                      >
                        <span>{cat}</span>
                        <span class="tabular-nums" style={{ color: "var(--text-muted)" }}>{cnt}</span>
                      </button>
                    );
                  }}
                </For>
              </div>
            </div>
          </Show>

          <Show when={facets().hosts.length > 0}>
            <div class="flex flex-wrap items-center gap-2">
              <span class="w-16 font-mono text-[10.5px] font-semibold uppercase tracking-wider" style={{ color: "var(--text-muted)" }}>
                Host
              </span>
              <div class="flex flex-wrap items-center gap-1.5">
                <For each={facets().hosts}>
                  {([h, cnt]) => {
                    const selected = () => hostFilter() === h;
                    return (
                      <button
                        type="button"
                        onClick={() => updateSearch({ host: selected() ? "" : h })}
                        class="inline-flex min-h-7 items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-[11px]"
                        style={{
                          background: selected() ? "var(--accent-soft)" : "var(--surface-subtle)",
                          "border-color": selected() ? "var(--accent-border)" : "var(--border)",
                          color: selected() ? "var(--accent)" : "var(--text-secondary)",
                        }}
                      >
                        <span>{h}</span>
                        <span class="tabular-nums" style={{ color: "var(--text-muted)" }}>{cnt}</span>
                      </button>
                    );
                  }}
                </For>
                <Show when={hasFilters()}>
                  <button
                    type="button"
                    onClick={() => updateSearch({ severity: "", category: "", host: "" })}
                    class="ml-auto rounded-md px-2 py-1 text-xs font-medium hover:underline"
                    style={{ color: "var(--accent)" }}
                  >
                    Clear filters
                  </button>
                </Show>
              </div>
            </div>
          </Show>
        </div>
      </Show>

      {/* Calm All Clear state */}
      <Show
        when={!fleetStore.bootLoading() && !isTabLoading()}
        fallback={
          <div class="py-16 text-center font-mono text-xs" style={{ color: "var(--text-muted)" }}>
            {fleetStore.bootLoading()
              ? "Connecting to fleet-hub..."
              : `Loading ${STATE_LABELS[activeState()].toLowerCase()} anomalies...`}
          </div>
        }
      >
        <Show
          when={activeState() === "active" && effectiveActiveCount() === 0 && !hasFilters() && fleetStore.authStatus() === "ok"}
          fallback={
            <Show
              when={filtered().length > 0}
              fallback={
                <div
                  class="rounded-xl border px-6 py-12 text-center"
                  style={{ background: "var(--surface)", "border-color": "var(--border)" }}
                >
                  <p class="text-sm font-medium" style={{ color: "var(--text)" }}>
                    No {STATE_LABELS[activeState()].toLowerCase()} anomalies match the current filters.
                  </p>
                  <Show when={hasFilters()}>
                    <button
                      type="button"
                      onClick={() => updateSearch({ severity: "", category: "", host: "" })}
                      class="mt-3 rounded-lg border px-3 py-1.5 text-xs font-medium"
                      style={{
                        background: "var(--accent-soft)",
                        "border-color": "var(--accent-border)",
                        color: "var(--accent)",
                      }}
                    >
                      Reset filters
                    </button>
                  </Show>
                </div>
              }
            >
              {/* Main queue */}
              <div class="flex flex-col gap-3">
                <div class="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]" style={{ color: "var(--text-muted)" }}>
                  <span class="tabular-nums">
                    Showing {filtered().length} {STATE_LABELS[activeState()].toLowerCase()} item{filtered().length === 1 ? "" : "s"}
                  </span>
                  <span class="hidden sm:inline">
                    Keys: <kbd class="rounded border px-1" style={{ "border-color": "var(--border)" }}>j</kbd>/<kbd class="rounded border px-1" style={{ "border-color": "var(--border)" }}>k</kbd> move · <kbd class="rounded border px-1" style={{ "border-color": "var(--border)" }}>e</kbd> evidence · <kbd class="rounded border px-1" style={{ "border-color": "var(--border)" }}>a</kbd> ack · <kbd class="rounded border px-1" style={{ "border-color": "var(--border)" }}>Enter</kbd> inspect
                  </span>
                </div>

                {/* Critical Pinned Section */}
                <Show when={viewModel().criticals.length > 0}>
                  <div class="flex items-center gap-2 font-mono text-[11px] font-bold uppercase tracking-wider" style={{ color: "var(--crit-text)" }}>
                    <span>Critical · {viewModel().criticals.length}</span>
                    <div class="h-px flex-1" style={{ background: "oklch(0.665 0.21 25 / 0.3)" }} />
                  </div>
                  <div class="flex flex-col gap-2.5">
                    <For each={viewModel().criticals}>{(item) => <AnomalyCard item={item} />}</For>
                  </div>
                </Show>

                {/* Non-critical Singles & Clusters */}
                <Show when={viewModel().singles.length > 0 || viewModel().clusters.length > 0}>
                  <Show when={viewModel().criticals.length > 0}>
                    <div class="mt-2 flex items-center gap-2 font-mono text-[11px] font-semibold uppercase tracking-wider" style={{ color: "var(--text-muted)" }}>
                      <span>Warnings &amp; Info · {viewModel().singles.length + viewModel().clusters.reduce((acc, c) => acc + c.items.length, 0)}</span>
                      <div class="h-px flex-1" style={{ background: "var(--border)" }} />
                    </div>
                  </Show>

                  <div class="flex flex-col gap-2.5">
                    <For each={viewModel().clusters}>
                      {(cluster) => {
                        const isOpen = () => openClusters().has(cluster.key);
                        const st = severityStyles(cluster.severity);
                        return (
                          <section
                            class="overflow-hidden rounded-xl border"
                            style={{
                              background: "var(--surface)",
                              "border-color": "var(--border)",
                              "border-left-width": "3px",
                              "border-left-color": st.accent,
                            }}
                          >
                            <button
                              type="button"
                              aria-expanded={isOpen() ? "true" : "false"}
                              onClick={() => toggleCluster(cluster.key)}
                              class="flex w-full flex-wrap items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-[var(--surface-elevated)]"
                            >
                              <div class="flex min-w-0 items-center gap-2.5">
                                <Icon name={isOpen() ? "chevronDown" : "chevronRight"} size={15} />
                                <span
                                  class="rounded-full px-2 py-0.5 font-mono text-[11px] font-bold tabular-nums"
                                  style={{ background: st.soft, color: st.text }}
                                >
                                  {cluster.items.length}
                                </span>
                                <span class="font-mono text-xs font-semibold" style={{ color: "var(--text)" }}>
                                  {cluster.host}
                                </span>
                                <span class="font-mono text-xs" style={{ color: "var(--text-muted)" }}>
                                  {cluster.category}
                                </span>
                                <span class="hidden truncate text-xs sm:inline" style={{ color: "var(--text-secondary)" }}>
                                  — {cluster.items[0].title}
                                </span>
                              </div>
                              <time
                                class="font-mono text-[11px] tabular-nums"
                                style={{ color: "var(--text-muted)" }}
                                title={formatExactTime(cluster.oldestTs)}
                              >
                                oldest {formatAge(cluster.oldestTs, fleetStore.nowSecs())}
                              </time>
                            </button>
                            <Show when={isOpen()}>
                              <div
                                class="flex flex-col gap-2 border-t p-3"
                                style={{ background: "var(--surface-subtle)", "border-color": "var(--border)" }}
                              >
                                <For each={cluster.items}>{(item) => <AnomalyCard item={item} />}</For>
                              </div>
                            </Show>
                          </section>
                        );
                      }}
                    </For>

                    <For each={viewModel().singles}>{(item) => <AnomalyCard item={item} />}</For>
                  </div>
                </Show>
              </div>
            </Show>
          }
        >
          <section
            class="surface-enter mx-auto mt-8 flex w-full max-w-2xl flex-col items-center rounded-2xl border px-8 py-12 text-center"
            style={{
              background: "linear-gradient(180deg, var(--ok-soft), var(--surface) 65%)",
              "border-color": "oklch(0.755 0.165 150 / 0.3)",
            }}
          >
            <span
              class="inline-flex h-12 w-12 items-center justify-center rounded-full border"
              style={{
                background: "var(--ok-soft)",
                "border-color": "oklch(0.755 0.165 150 / 0.45)",
                color: "var(--ok-text)",
              }}
            >
              <Icon name="check" size={22} />
            </span>
            <h1 class="mt-4 text-xl font-semibold tracking-tight" style={{ color: "var(--ok-text)" }}>
              All clear
            </h1>
            <p class="mt-1.5 max-w-md text-sm" style={{ color: "var(--text-secondary)" }} data-ui-role="prose">
              Zero active anomalies across your fleet. Every collector heartbeat is fresh and every tracked signal is within policy.
            </p>
            <div
              class="mt-6 flex flex-wrap items-center justify-center gap-3 rounded-full border px-4 py-1.5 font-mono text-xs tabular-nums"
              style={{ background: "var(--surface)", "border-color": "var(--border)", color: "var(--text-muted)" }}
            >
              <span>{distinctHostCount()} hosts</span>
              <span>·</span>
              <span>{fleetStore.health()?.sources_count ?? sources().length} sources</span>
              <span>·</span>
              <span>{fleetStore.health()?.entities_count ?? 0} entities</span>
              <span>·</span>
              <span>synced {formatAge(fleetStore.lastSyncAt(), fleetStore.nowSecs())}</span>
            </div>
          </section>
        </Show>
      </Show>
    </div>
  );
}
