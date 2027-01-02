import { For, Show, createEffect, createMemo, createSignal } from "solid-js";
import { useNavigate, useSearch } from "@tanstack/solid-router";
import {
  anomaliesCollection,
  ensureAnomalyStateLoaded,
  fleetStore,
  loadMoreAnomalyState,
  mutateAnomaly,
  registerViewConsumer,
  sourcesCollection,
  type PaginatedAnomalyState,
} from "../db/fleetStore";
import { useCollectionRows } from "../db/useLiveQuery";
import { EvidenceCard } from "../components/EvidenceCard";
import { Icon } from "../components/Icon";
import { SnoozePopover } from "../components/SnoozePopover";
import { severityRank } from "../lib/domains";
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
  itemIds: number[];
  leadTitle: string;
  oldestTs: number;
}

function shallowArrayEq<T>(a: readonly T[], b: readonly T[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!Object.is(a[i], b[i])) return false;
  }
  return true;
}

function isPaginatedAnomalyState(st: AnomalyState): st is PaginatedAnomalyState {
  return st === "suppressed" || st === "resolved";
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

  const sevFilter = () => search().severity?.trim() || "";
  const catFilter = () => search().category?.trim() || "";
  const hostFilter = () => search().host?.trim() || "";
  const grouped = () => search().grouped !== false;

  // Keep suppressed/resolved tabs registered as active view consumers while selected.
  createEffect(
    () => activeState(),
    (st) => {
      if (isPaginatedAnomalyState(st)) {
        return registerViewConsumer(st);
      }
      return undefined;
    },
  );

  // Lazy-load suppressed/resolved anomalies with active server-side URL filters.
  createEffect(
    () => [activeState(), sevFilter(), catFilter(), hostFilter()] as const,
    ([st, severity, category, host]) => {
      if (isPaginatedAnomalyState(st)) {
        void ensureAnomalyStateLoaded(st, { severity, category, host });
      }
    },
  );

  // Re-fetch active filtered suppressed/resolved tab after a session token change reloads core state.
  createEffect(
    () => fleetStore.coreLoaded(),
    (loaded) => {
      const st = activeState();
      if (!loaded || !isPaginatedAnomalyState(st)) return;
      const alreadyLoaded =
        st === "suppressed" ? fleetStore.suppressedLoaded() : fleetStore.resolvedLoaded();
      if (!alreadyLoaded) {
        void ensureAnomalyStateLoaded(st, {
          severity: sevFilter(),
          category: catFilter(),
          host: hostFilter(),
        });
      }
    },
  );

  const isTabLoading = () =>
    (activeState() === "suppressed" && fleetStore.suppressedLoading()) ||
    (activeState() === "resolved" && fleetStore.resolvedLoading());
  const activeTabHasMore = () =>
    (activeState() === "suppressed" && fleetStore.suppressedHasMore()) ||
    (activeState() === "resolved" && fleetStore.resolvedHasMore());
  const activeTabLoadingMore = () =>
    (activeState() === "suppressed" && fleetStore.suppressedLoadingMore()) ||
    (activeState() === "resolved" && fleetStore.resolvedLoadingMore());
  const handleLoadOlder = () => {
    const st = activeState();
    if (isPaginatedAnomalyState(st)) {
      void loadMoreAnomalyState(st);
    }
  };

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
    void navigate({ to: "/", search: next as never, replace: true });
  };

  // Stable ID -> record lookup so keyed <For> cards update in place without DOM teardown.
  const anomalyById = createMemo(() => {
    const map = new Map<number, AnomalyRecord>();
    for (const a of anomalies()) map.set(a.id, a);
    return map;
  });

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
    fleetStore.openAnomaliesTruncated() || !fleetStore.coreLoaded()
      ? Math.max(loadedActiveCount(), fleetStore.health()?.active_anomalies ?? 0)
      : loadedActiveCount();
  const isActiveTruncated = () => fleetStore.openAnomaliesTruncated();

  // Items matching the current state tab
  const stateRows = createMemo(() => {
    const st = activeState();
    return anomalies().filter((a) => a.state === st);
  });

  // Facets calculated over current state rows (plus known facets on server-filtered tabs
  // so selecting a host/category filter keeps other choices clickable).
  const facets = createMemo(() => {
    const st = activeState();
    const rows = stateRows();
    const bySev = new Map<string, number>();
    const byCat = new Map<string, number>();
    const byHost = new Map<string, number>();
    for (const r of rows) {
      bySev.set(r.severity, (bySev.get(r.severity) ?? 0) + 1);
      byCat.set(r.category, (byCat.get(r.category) ?? 0) + 1);
      byHost.set(r.host, (byHost.get(r.host) ?? 0) + 1);
    }
    if (isPaginatedAnomalyState(st)) {
      const knownCats =
        st === "suppressed"
          ? fleetStore.knownSuppressedCategories()
          : fleetStore.knownResolvedCategories();
      const knownHosts =
        st === "suppressed"
          ? fleetStore.knownSuppressedHosts()
          : fleetStore.knownResolvedHosts();
      for (const c of knownCats) {
        if (c && !byCat.has(c)) byCat.set(c, 0);
      }
      const activeCat = catFilter();
      if (activeCat && !byCat.has(activeCat)) byCat.set(activeCat, 0);

      for (const s of sources()) {
        if (s.host && !byHost.has(s.host)) byHost.set(s.host, 0);
      }
      for (const h of knownHosts) {
        if (h && !byHost.has(h)) byHost.set(h, 0);
      }
      const activeHost = hostFilter();
      if (activeHost && !byHost.has(activeHost)) byHost.set(activeHost, 0);
    }
    const categoryNames = Array.from(byCat.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([cat]) => cat);
    const hostNames = Array.from(byHost.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([h]) => h);
    return { bySev, byCat, byHost, categoryNames, hostNames };
  });

  const categoryKeys = createMemo(() => facets().categoryNames, { equals: shallowArrayEq });
  const hostKeys = createMemo(() => facets().hostNames, { equals: shallowArrayEq });

  const filtered = createMemo(() => {
    const sv = sevFilter();
    const ct = catFilter();
    const hs = hostFilter();
    return stateRows()
      .filter((a) => (!sv || a.severity === sv) && (!ct || a.category === ct) && (!hs || a.host === hs))
      .sort((a, b) => {
        const sr = severityRank(b.severity) - severityRank(a.severity);
        if (sr !== 0) return sr;
        return a.first_seen_at - b.first_seen_at || a.id - b.id;
      });
  });

  const viewModel = createMemo(() => {
    const rows = filtered();
    const criticalIds: number[] = [];
    const nonCriticals: AnomalyRecord[] = [];
    for (const r of rows) {
      if (r.severity === "critical") criticalIds.push(r.id);
      else nonCriticals.push(r);
    }

    if (!grouped()) {
      return {
        criticalIds,
        singleIds: nonCriticals.map((r) => r.id),
        clusterKeys: [] as string[],
        clusterByKey: new Map<string, AnomalyCluster>(),
        nonCriticalTotal: nonCriticals.length,
      };
    }

    const map = new Map<string, AnomalyRecord[]>();
    for (const item of nonCriticals) {
      const k = `${item.host}::${item.category}`;
      const arr = map.get(k) || [];
      arr.push(item);
      map.set(k, arr);
    }
    const singleIds: number[] = [];
    const clusters: AnomalyCluster[] = [];
    for (const [key, items] of map.entries()) {
      if (items.length === 1) {
        singleIds.push(items[0].id);
      } else {
        const topSev = items.some((i) => i.severity === "warn") ? "warn" : "info";
        const oldestTs = Math.min(...items.map((i) => i.first_seen_at || 0));
        clusters.push({
          key,
          host: items[0].host,
          category: items[0].category,
          severity: topSev,
          itemIds: items.map((i) => i.id),
          leadTitle: items[0].title,
          oldestTs,
        });
      }
    }
    clusters.sort(
      (a, b) =>
        severityRank(b.severity) - severityRank(a.severity) ||
        b.itemIds.length - a.itemIds.length ||
        a.key.localeCompare(b.key),
    );
    const clusterByKey = new Map<string, AnomalyCluster>();
    const clusterKeys: string[] = [];
    for (const c of clusters) {
      clusterByKey.set(c.key, c);
      clusterKeys.push(c.key);
    }
    return {
      criticalIds,
      singleIds,
      clusterKeys,
      clusterByKey,
      nonCriticalTotal: nonCriticals.length,
    };
  });

  const criticalIds = createMemo(() => viewModel().criticalIds, { equals: shallowArrayEq });
  const singleIds = createMemo(() => viewModel().singleIds, { equals: shallowArrayEq });
  const clusterKeys = createMemo(() => viewModel().clusterKeys, { equals: shallowArrayEq });
  const allClustersOpen = () =>
    clusterKeys().length > 0 && clusterKeys().every((k) => openClusters().has(k));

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

  const AnomalyCard = (p: { id: number }) => {
    const item = createMemo<AnomalyRecord | undefined>((prev) => anomalyById().get(p.id) ?? prev);
    const severity = createMemo(() => item()?.severity ?? "warn");
    const state = createMemo(() => item()?.state ?? "active");
    const evidenceJson = createMemo(() => item()?.evidence_json ?? "");
    const st = createMemo(() => severityStyles(severity()), {
      equals: (a, b) => a.accent === b.accent,
    });
    const isExpanded = () => expandedEvidence().has(p.id);
    const isFocused = () => focusedId() === p.id;
    const isBusy = () => busyId() === p.id;
    const canAckOrSnooze = () => {
      const s = state();
      return s === "active" || s === "acked" || s === "snoozed";
    };

    return (
      <article
        onClick={() => setFocusedId(p.id)}
        class="rounded-xl border p-4 transition-colors"
        style={{
          background:
            severity() === "critical"
              ? "linear-gradient(95deg, var(--crit-soft), var(--surface) 38%)"
              : "var(--surface)",
          "border-color": isFocused()
            ? "var(--accent-border)"
            : severity() === "critical"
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
                {severity()}
              </span>
              <span
                class="rounded px-1.5 py-0.5 font-mono text-[11px]"
                style={{ background: "var(--surface-elevated)", color: "var(--text-secondary)" }}
              >
                {item()?.host ?? ""}
              </span>
              <span
                class="rounded px-1.5 py-0.5 font-mono text-[11px]"
                style={{ background: "var(--surface-elevated)", color: "var(--text-muted)" }}
              >
                {item()?.category ?? ""}
              </span>
              <Show when={Boolean(item()?.flapping)}>
                <span
                  class="rounded border px-1.5 py-0.5 font-mono text-[10.5px]"
                  style={{
                    background: "var(--warn-soft)",
                    "border-color": "oklch(0.81 0.155 78 / 0.4)",
                    color: "var(--warn-text)",
                  }}
                >
                  flapping ({item()?.flap_count ?? 0})
                </span>
              </Show>
              <Show when={Boolean(item()?.suppressed_by)}>
                <span
                  class="rounded border px-1.5 py-0.5 font-mono text-[10.5px]"
                  style={{
                    background: "var(--suppressed-soft)",
                    "border-color": "oklch(0.74 0.155 292 / 0.4)",
                    color: "var(--suppressed-text)",
                  }}
                >
                  suppressed: {item()?.suppressed_by ?? ""}
                </span>
              </Show>
            </div>

            <h3 class="mt-1.5 text-sm font-semibold leading-snug" style={{ color: "var(--text)" }}>
              {item()?.title ?? ""}
            </h3>
            <Show when={Boolean(item()?.summary)}>
              <p class="mt-1 text-[13px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                {item()?.summary ?? ""}
              </p>
            </Show>

            <div class="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] tabular-nums" style={{ color: "var(--text-muted)" }}>
              <span class="truncate max-w-full" title={item()?.entity_key ?? ""}>{item()?.entity_key ?? ""}</span>
              <span>
                opened{" "}
                <time class="border-b border-dotted" title={formatExactTime(item()?.first_seen_at ?? 0)}>
                  {formatAge(item()?.first_seen_at ?? 0, fleetStore.nowSecs())}
                </time>
              </span>
              <span>
                seen{" "}
                <time class="border-b border-dotted" title={formatExactTime(item()?.last_seen_at ?? 0)}>
                  {formatAge(item()?.last_seen_at ?? 0, fleetStore.nowSecs())}
                </time>
              </span>
              <Show when={state() === "snoozed" && (item()?.snoozed_until ?? 0) > 0}>
                <span style={{ color: "var(--warn-text)" }}>
                  snoozed until {formatExactTime(item()?.snoozed_until ?? 0)}
                </span>
              </Show>
            </div>
          </div>

          <div class="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => toggleEvidence(p.id)}
              class="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-md border px-2.5 py-1 text-xs font-medium transition-colors hover:border-[var(--border-strong)] sm:min-h-8 sm:min-w-0"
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
              onClick={() => {
                const rec = item();
                if (rec) fleetStore.setInspectorTarget({ host: rec.host, key: rec.entity_key });
              }}
              class="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-md border px-2.5 py-1 text-xs font-medium transition-colors hover:border-[var(--border-strong)] sm:min-h-8 sm:min-w-0"
              style={{
                background: "var(--surface-elevated)",
                "border-color": "var(--border)",
                color: "var(--text-secondary)",
              }}
            >
              Inspect
            </button>
            <Show when={state() === "active"}>
              <button
                type="button"
                disabled={isBusy()}
                onClick={() => void runAction(p.id, "ack")}
                class="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-md border px-2.5 py-1 text-xs font-medium transition-colors hover:border-[var(--border-strong)] sm:min-h-8 sm:min-w-0"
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
                onSnooze={(secs) => void runAction(p.id, "snooze", secs)}
              />
            </Show>
            <Show when={state() !== "resolved"}>
              <button
                type="button"
                disabled={isBusy()}
                onClick={() => void runAction(p.id, "resolve")}
                class="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-md border px-2.5 py-1 text-xs font-medium transition-colors hover:border-[var(--border-strong)] sm:min-h-8 sm:min-w-0"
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
          <EvidenceCard category={item()?.category ?? ""} evidenceJson={evidenceJson()} />
        </Show>
      </article>
    );
  };

  const ClusterSection = (p: { clusterKey: string }) => {
    const cluster = createMemo<AnomalyCluster | undefined>(
      (prev) => viewModel().clusterByKey.get(p.clusterKey) ?? prev,
    );
    const itemIds = createMemo(() => cluster()?.itemIds ?? [], { equals: shallowArrayEq });
    const severity = createMemo(() => cluster()?.severity ?? "warn");
    const oldestTs = createMemo(() => cluster()?.oldestTs ?? 0);
    const st = createMemo(() => severityStyles(severity()), {
      equals: (a, b) => a.accent === b.accent,
    });
    const isOpen = () => openClusters().has(p.clusterKey);

    return (
      <section
        class="overflow-hidden rounded-xl border"
        style={{
          background: "var(--surface)",
          "border-color": "var(--border)",
          "border-left-width": "3px",
          "border-left-color": st().accent,
        }}
      >
        <button
          type="button"
          aria-expanded={isOpen() ? "true" : "false"}
          onClick={() => toggleCluster(p.clusterKey)}
          class="flex w-full flex-wrap items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-[var(--surface-elevated)]"
        >
          <div class="flex min-w-0 items-center gap-2.5">
            <Icon name={isOpen() ? "chevronDown" : "chevronRight"} size={15} />
            <span
              class="rounded-full px-2 py-0.5 font-mono text-[11px] font-bold tabular-nums"
              style={{ background: st().soft, color: st().text }}
            >
              {itemIds().length}
            </span>
            <span class="font-mono text-xs font-semibold" style={{ color: "var(--text)" }}>
              {cluster()?.host ?? ""}
            </span>
            <span class="font-mono text-xs" style={{ color: "var(--text-muted)" }}>
              {cluster()?.category ?? ""}
            </span>
            <span class="hidden truncate text-xs sm:inline" style={{ color: "var(--text-secondary)" }}>
              — {cluster()?.leadTitle ?? ""}
            </span>
          </div>
          <time
            class="font-mono text-[11px] tabular-nums"
            style={{ color: "var(--text-muted)" }}
            title={formatExactTime(oldestTs())}
          >
            oldest {formatAge(oldestTs(), fleetStore.nowSecs())}
          </time>
        </button>
        <Show when={isOpen()}>
          <div
            class="flex flex-col gap-2 border-t p-3"
            style={{ background: "var(--surface-subtle)", "border-color": "var(--border)" }}
          >
            <For each={itemIds()}>{(id) => <AnomalyCard id={id} />}</For>
          </div>
        </Show>
      </section>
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

      {/* State toolbar + view controls (mounted once initial boot sync completes to keep CLS=0) */}
      <Show when={!fleetStore.bootLoading()}>
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div class="flex flex-wrap items-center gap-1.5" role="group" aria-label="Anomaly state filter">
          <For each={VALID_STATES}>
            {(st) => {
              const selected = () => activeState() === st;
              const count = () => (st === "active" ? effectiveActiveCount() : stateCounts()[st]);
              const isLazyUnloaded = () =>
                (st === "suppressed" && !fleetStore.suppressedLoaded()) ||
                (st === "resolved" && !fleetStore.resolvedLoaded());
              const isLazyHasMore = () =>
                (st === "suppressed" && fleetStore.suppressedHasMore()) ||
                (st === "resolved" && fleetStore.resolvedHasMore());
              return (
                <button
                  type="button"
                  onClick={() => updateSearch({ state: st })}
                  class="inline-flex min-h-[40px] min-w-[40px] items-center justify-center gap-2 rounded-full border px-3 py-1 text-xs font-medium transition-colors sm:min-h-9 sm:min-w-0"
                  style={{
                    background: selected() ? "var(--accent-soft)" : "var(--surface)",
                    "border-color": selected() ? "var(--accent-border)" : "var(--border)",
                    color: selected() ? "var(--accent)" : "var(--text-secondary)",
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
                    {isLazyUnloaded() ? "–" : isLazyHasMore() ? `${count()}+` : count()}
                  </span>
                </button>
              );
            }}
          </For>
        </div>

        <div class="flex items-center gap-2">
          <Show when={grouped() && clusterKeys().length > 0}>
            <button
              type="button"
              onClick={() => {
                setOpenClusters(allClustersOpen() ? new Set<string>() : new Set<string>(clusterKeys()));
              }}
              class="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg border px-2.5 py-1 text-xs font-medium sm:min-h-8 sm:min-w-0"
              style={{
                background: "var(--surface)",
                "border-color": "var(--border)",
                color: "var(--text-secondary)",
              }}
            >
              {allClustersOpen() ? "Collapse clusters" : "Expand clusters"}
            </button>
          </Show>
          <button
            type="button"
            onClick={() => updateSearch({ grouped: !grouped() })}
            class="inline-flex min-h-[40px] min-w-[40px] items-center justify-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium sm:min-h-8 sm:min-w-0"
            style={{
              background: grouped() ? "var(--surface-elevated)" : "var(--surface)",
              "border-color": "var(--border)",
              color: "var(--text-secondary)",
            }}
          >
            <Icon name="layers" size={13} />
            <span>{grouped() ? "Grouped" : "Flat list"}</span>
          </button>
        </div>
      </div>
      </Show>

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
                  const hideCount = () =>
                    isPaginatedAnomalyState(activeState()) && Boolean(sevFilter()) && !selected();
                  const st = severityStyles(sev);
                  return (
                    <button
                      type="button"
                      onClick={() => updateSearch({ severity: selected() ? "" : sev })}
                      class="inline-flex min-h-[40px] min-w-[40px] items-center justify-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium sm:min-h-7 sm:min-w-0"
                      style={{
                        background: selected() ? st.soft : "var(--surface-subtle)",
                        "border-color": selected() ? st.accent : "var(--border)",
                        color: selected() ? st.text : "var(--text-secondary)",
                      }}
                    >
                      <span class="h-1.5 w-1.5 rounded-full" style={{ background: st.accent }} />
                      <span>{sev}</span>
                      <Show when={!hideCount()}>
                        <span class="font-mono text-[10.5px] tabular-nums" style={{ color: "var(--text-muted)" }}>
                          {count()}
                        </span>
                      </Show>
                    </button>
                  );
                }}
              </For>
            </div>
            <Show when={hasFilters() && hostKeys().length === 0}>
              <button
                type="button"
                onClick={() => updateSearch({ severity: "", category: "", host: "" })}
                class="ml-auto inline-flex min-h-[40px] items-center rounded-md px-2 py-1 text-xs font-medium hover:underline sm:min-h-0"
                style={{ color: "var(--accent)" }}
              >
                Clear filters
              </button>
            </Show>
          </div>

          <Show when={categoryKeys().length > 0}>
            <div class="flex flex-wrap items-center gap-2">
              <span class="w-16 font-mono text-[10.5px] font-semibold uppercase tracking-wider" style={{ color: "var(--text-muted)" }}>
                Category
              </span>
              <div class="flex flex-wrap items-center gap-1.5">
                <For each={categoryKeys()}>
                  {(cat) => {
                    const selected = () => catFilter() === cat;
                    const cnt = () => facets().byCat.get(cat) ?? 0;
                    const hideCount = () =>
                      isPaginatedAnomalyState(activeState()) && Boolean(catFilter()) && !selected();
                    return (
                      <button
                        type="button"
                        onClick={() => updateSearch({ category: selected() ? "" : cat })}
                        class="inline-flex min-h-[40px] min-w-[40px] items-center justify-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-[11px] sm:min-h-7 sm:min-w-0"
                        style={{
                          background: selected() ? "var(--accent-soft)" : "var(--surface-subtle)",
                          "border-color": selected() ? "var(--accent-border)" : "var(--border)",
                          color: selected() ? "var(--accent)" : "var(--text-secondary)",
                        }}
                      >
                        <span>{cat}</span>
                        <Show when={!hideCount()}>
                          <span class="tabular-nums" style={{ color: "var(--text-muted)" }}>{cnt()}</span>
                        </Show>
                      </button>
                    );
                  }}
                </For>
              </div>
            </div>
          </Show>

          <Show when={hostKeys().length > 0}>
            <div class="flex flex-wrap items-center gap-2">
              <span class="w-16 font-mono text-[10.5px] font-semibold uppercase tracking-wider" style={{ color: "var(--text-muted)" }}>
                Host
              </span>
              <div class="flex flex-wrap items-center gap-1.5">
                <For each={hostKeys()}>
                  {(h) => {
                    const selected = () => hostFilter() === h;
                    const cnt = () => facets().byHost.get(h) ?? 0;
                    const hideCount = () =>
                      isPaginatedAnomalyState(activeState()) && Boolean(hostFilter()) && !selected();
                    return (
                      <button
                        type="button"
                        onClick={() => updateSearch({ host: selected() ? "" : h })}
                        class="inline-flex min-h-[40px] min-w-[40px] items-center justify-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-[11px] sm:min-h-7 sm:min-w-0"
                        style={{
                          background: selected() ? "var(--accent-soft)" : "var(--surface-subtle)",
                          "border-color": selected() ? "var(--accent-border)" : "var(--border)",
                          color: selected() ? "var(--accent)" : "var(--text-secondary)",
                        }}
                      >
                        <span>{h}</span>
                        <Show when={!hideCount()}>
                          <span class="tabular-nums" style={{ color: "var(--text-muted)" }}>{cnt()}</span>
                        </Show>
                      </button>
                    );
                  }}
                </For>
                <Show when={hasFilters()}>
                  <button
                    type="button"
                    onClick={() => updateSearch({ severity: "", category: "", host: "" })}
                    class="ml-auto inline-flex min-h-[40px] items-center rounded-md px-2 py-1 text-xs font-medium hover:underline sm:min-h-0"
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
          when={
            fleetStore.coreLoaded() &&
            activeState() === "active" &&
            effectiveActiveCount() === 0 &&
            !hasFilters() &&
            fleetStore.authStatus() === "ok"
          }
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
                    <Show when={activeTabHasMore()}>
                      {" "}
                      <span style={{ color: "var(--text-secondary)" }}>(more available)</span>
                    </Show>
                  </span>
                  <span class="hidden sm:inline">
                    Keys: <kbd class="rounded border px-1" style={{ "border-color": "var(--border)" }}>j</kbd>/<kbd class="rounded border px-1" style={{ "border-color": "var(--border)" }}>k</kbd> move · <kbd class="rounded border px-1" style={{ "border-color": "var(--border)" }}>e</kbd> evidence · <kbd class="rounded border px-1" style={{ "border-color": "var(--border)" }}>a</kbd> ack · <kbd class="rounded border px-1" style={{ "border-color": "var(--border)" }}>Enter</kbd> inspect
                  </span>
                </div>

                {/* Critical Pinned Section */}
                <Show when={criticalIds().length > 0}>
                  <div class="flex items-center gap-2 font-mono text-[11px] font-bold uppercase tracking-wider" style={{ color: "var(--crit-text)" }}>
                    <span>Critical · {criticalIds().length}</span>
                    <div class="h-px flex-1" style={{ background: "oklch(0.665 0.21 25 / 0.3)" }} />
                  </div>
                  <div class="flex flex-col gap-2.5">
                    <For each={criticalIds()}>{(id) => <AnomalyCard id={id} />}</For>
                  </div>
                </Show>

                {/* Non-critical Singles & Clusters */}
                <Show when={singleIds().length > 0 || clusterKeys().length > 0}>
                  <Show when={criticalIds().length > 0}>
                    <div class="mt-2 flex items-center gap-2 font-mono text-[11px] font-semibold uppercase tracking-wider" style={{ color: "var(--text-muted)" }}>
                      <span>Warnings &amp; Info · {viewModel().nonCriticalTotal}</span>
                      <div class="h-px flex-1" style={{ background: "var(--border)" }} />
                    </div>
                  </Show>

                  <div class="flex flex-col gap-2.5">
                    <For each={clusterKeys()}>{(key) => <ClusterSection clusterKey={key} />}</For>

                    <For each={singleIds()}>{(id) => <AnomalyCard id={id} />}</For>
                  </div>
                </Show>

                <Show when={activeTabHasMore()}>
                  <div class="flex items-center justify-center pt-2">
                    <button
                      type="button"
                      disabled={activeTabLoadingMore()}
                      onClick={() => handleLoadOlder()}
                      class="inline-flex min-h-[40px] items-center justify-center rounded-lg border px-3.5 py-1.5 font-mono text-xs font-medium transition-colors hover:border-[var(--border-strong)] disabled:opacity-50 sm:min-h-8"
                      style={{
                        background: "var(--surface)",
                        "border-color": "var(--border)",
                        color: "var(--accent)",
                      }}
                    >
                      {activeTabLoadingMore()
                        ? `Loading older ${STATE_LABELS[activeState()].toLowerCase()}...`
                        : `Load older ${STATE_LABELS[activeState()].toLowerCase()}`}
                    </button>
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
