import { For, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { Dialog } from "@kobalte/core/dialog";
import {
  anomaliesCollection,
  entitiesCollection,
  fleetStore,
  refreshCore,
  setTheme,
  sourcesCollection,
  type InspectorTarget,
} from "../db/fleetStore";
import { useCollectionRows } from "../db/useLiveQuery";
import { fleetApi } from "../lib/api";
import { runViewTransition } from "../lib/domains";
import type { AnomalyRecord, EntityRecord, SourceRecord, ThemePreference } from "../lib/types";
import { Icon } from "./Icon";

export const COMMAND_PALETTE_ENTITY_MIN_QUERY_LEN = 2;
export const COMMAND_PALETTE_ENTITY_DEBOUNCE_MS = 200;
export const COMMAND_PALETTE_ENTITY_LIMIT = 12;

export const COMMAND_PALETTE_GROUP_LIMITS = {
  viewsActions: 8,
  hosts: 8,
  anomalies: 12,
  entities: COMMAND_PALETTE_ENTITY_LIMIT,
} as const;

export interface CommandPaletteGroupLimits {
  viewsActions: number;
  hosts: number;
  anomalies: number;
  entities: number;
}

export interface CommandItem {
  id: string;
  group: "Views" | "Actions" | "Hosts" | "Anomalies" | "Entities";
  title: string;
  subtitle: string;
  badge?: string;
  run: () => void;
}

export interface CommandEntitySearchController {
  search: (rawQuery: string) => void;
  reset: () => void;
  dispose: () => void;
}

export function createCommandEntitySearch(opts: {
  fetchEntities: (
    params: { q: string; limit: number },
    init?: { signal?: AbortSignal },
  ) => Promise<EntityRecord[]>;
  onResults: (rows: EntityRecord[], query: string) => void;
  onLoadingChange?: (loading: boolean) => void;
  debounceMs?: number;
  limit?: number;
  minQueryLen?: number;
}): CommandEntitySearchController {
  const delay = opts.debounceMs ?? COMMAND_PALETTE_ENTITY_DEBOUNCE_MS;
  const limit = opts.limit ?? COMMAND_PALETTE_ENTITY_LIMIT;
  const minQueryLen = opts.minQueryLen ?? COMMAND_PALETTE_ENTITY_MIN_QUERY_LEN;

  let timer: ReturnType<typeof setTimeout> | null = null;
  let abortController: AbortController | null = null;
  let reqSeq = 0;
  let activeQuery = "";
  let disposed = false;

  const cancelPending = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (abortController !== null) {
      abortController.abort();
      abortController = null;
    }
  };

  const reset = () => {
    cancelPending();
    reqSeq += 1;
    activeQuery = "";
    if (!disposed) {
      opts.onLoadingChange?.(false);
      opts.onResults([], "");
    }
  };

  return {
    search(rawQuery: string) {
      if (disposed) return;
      const q = rawQuery.trim();
      if (q.length < minQueryLen) {
        reset();
        return;
      }
      if (q === activeQuery) return;

      cancelPending();
      activeQuery = q;
      const seq = ++reqSeq;
      opts.onResults([], "");
      opts.onLoadingChange?.(true);

      timer = setTimeout(() => {
        timer = null;
        if (disposed || seq !== reqSeq) return;
        const ac = new AbortController();
        abortController = ac;
        void Promise.resolve()
          .then(() => opts.fetchEntities({ q, limit }, { signal: ac.signal }))
          .then((rows) => {
            if (disposed || seq !== reqSeq || ac.signal.aborted) return;
            if (abortController === ac) abortController = null;
            opts.onResults(rows, q);
            opts.onLoadingChange?.(false);
          })
          .catch(() => {
            if (disposed || seq !== reqSeq || ac.signal.aborted) return;
            if (abortController === ac) abortController = null;
            opts.onResults([], q);
            opts.onLoadingChange?.(false);
          });
      }, delay);
    },
    reset,
    dispose() {
      disposed = true;
      cancelPending();
      reqSeq += 1;
      activeQuery = "";
    },
  };
}

export interface BuildCommandItemsInput {
  query: string;
  theme: ThemePreference;
  sources: readonly Pick<SourceRecord, "host">[];
  anomalies: readonly AnomalyRecord[];
  cachedEntities: readonly EntityRecord[];
  remoteEntities: readonly EntityRecord[];
  navigateTo: (to: string, search?: Record<string, string>) => void;
  refreshCore: () => void;
  openAuthDialog: () => void;
  toggleTheme: () => void;
  openInspector: (target: InspectorTarget) => void;
  limits?: Partial<CommandPaletteGroupLimits>;
}

function entityPk(e: Pick<EntityRecord, "host" | "source_id" | "entity_key">): string {
  return `${e.host}::${e.source_id}::${e.entity_key}`;
}

export function buildCommandItems(input: BuildCommandItemsInput): CommandItem[] {
  const q = input.query.trim().toLowerCase();
  const limits: CommandPaletteGroupLimits = {
    ...COMMAND_PALETTE_GROUP_LIMITS,
    ...input.limits,
  };
  const out: CommandItem[] = [];

  const navActions: CommandItem[] = [
    { id: "nav-triage", group: "Views", title: "Triage Queue", subtitle: "Active anomalies and clusters", run: () => input.navigateTo("/") },
    { id: "nav-fleet", group: "Views", title: "Fleet Matrix", subtitle: "Host x operational domain health overview", run: () => input.navigateTo("/fleet") },
    { id: "nav-entities", group: "Views", title: "Entities Explorer", subtitle: "Virtualized granular fleet inventory", run: () => input.navigateTo("/entities") },
    { id: "nav-diffs", group: "Views", title: "Live Change Stream", subtitle: "Append-only fleet transition diffs", run: () => input.navigateTo("/diffs") },
    { id: "nav-sources", group: "Views", title: "Collector Sources", subtitle: "Heartbeats, freshness, and retire controls", run: () => input.navigateTo("/sources") },
    { id: "act-refresh", group: "Actions", title: "Refresh Fleet Now", subtitle: "Re-sync health, anomalies, and sources", run: input.refreshCore },
    { id: "act-token", group: "Actions", title: "Configure Session Token", subtitle: "Set read or admin Bearer token", run: input.openAuthDialog },
    {
      id: "act-theme",
      group: "Actions",
      title: `Switch to ${input.theme === "light" ? "Dark" : "Light"} Theme`,
      subtitle: "Toggle OKLCH dark / light surface palette",
      run: input.toggleTheme,
    },
  ];

  let navAdded = 0;
  for (const a of navActions) {
    if (navAdded >= limits.viewsActions) break;
    if (!q || a.title.toLowerCase().includes(q) || a.subtitle.toLowerCase().includes(q)) {
      out.push(a);
      navAdded += 1;
    }
  }

  // Matching hosts (explicit per-group cap)
  const hosts = Array.from(new Set(input.sources.map((s) => s.host))).sort();
  let hostAdded = 0;
  for (const h of hosts) {
    if (hostAdded >= limits.hosts) break;
    if (!q || h.toLowerCase().includes(q)) {
      out.push({
        id: `host-${h}`,
        group: "Hosts",
        title: h,
        subtitle: "Filter triage queue by host",
        run: () => input.navigateTo("/", { host: h }),
      });
      hostAdded += 1;
    }
  }

  // Matching active anomalies (explicit per-group cap so anomalies cannot starve entities)
  let anomAdded = 0;
  for (const a of input.anomalies) {
    if (anomAdded >= limits.anomalies) break;
    if (a.state === "resolved") continue;
    const hay = `${a.title} ${a.summary} ${a.host} ${a.category} ${a.entity_key}`.toLowerCase();
    if (!q || hay.includes(q)) {
      out.push({
        id: `anom-${a.id}`,
        group: "Anomalies",
        title: a.title,
        subtitle: `${a.host} · ${a.category} · ${a.entity_key}`,
        badge: a.severity,
        run: () => {
          input.navigateTo("/", { host: a.host });
          input.openInspector({ host: a.host, key: a.entity_key });
        },
      });
      anomAdded += 1;
    }
  }

  // Matching entities when user types a >=2-char query: prefer fresh server hits and
  // merge already-cached entitiesCollection hits immediately without duplicates.
  if (q.length >= COMMAND_PALETTE_ENTITY_MIN_QUERY_LEN && limits.entities > 0) {
    const seen = new Set<string>();
    let entAdded = 0;

    const pushEntity = (e: EntityRecord) => {
      if (entAdded >= limits.entities) return;
      const pk = entityPk(e);
      if (seen.has(pk)) return;
      seen.add(pk);
      out.push({
        id: `ent-${pk}`,
        group: "Entities",
        title: e.entity_key,
        subtitle: `${e.host} · ${e.kind} · ${e.source_id}`,
        run: () => input.openInspector({ host: e.host, key: e.entity_key, sourceId: e.source_id }),
      });
      entAdded += 1;
    };

    for (const e of input.remoteEntities) {
      pushEntity(e);
      if (entAdded >= limits.entities) break;
    }

    if (entAdded < limits.entities) {
      for (const e of input.cachedEntities) {
        const hay = `${e.host} ${e.entity_key} ${e.kind} ${e.source_id}`.toLowerCase();
        if (hay.includes(q)) {
          pushEntity(e);
          if (entAdded >= limits.entities) break;
        }
      }
    }
  }

  return out;
}

export function CommandPalette(props: { navigateTo: (to: string, search?: Record<string, string>) => void }) {
  const [query, setQuery] = createSignal("");
  const [selectedIdx, setSelectedIdx] = createSignal(0);
  const [remoteEntities, setRemoteEntities] = createSignal<EntityRecord[]>([]);
  const [remoteQuery, setRemoteQuery] = createSignal("");
  const [entitiesSearching, setEntitiesSearching] = createSignal(false);

  const anomalies = useCollectionRows(anomaliesCollection);
  const sources = useCollectionRows(sourcesCollection);
  const entities = useCollectionRows(entitiesCollection);

  const entitySearch = createCommandEntitySearch({
    fetchEntities: (params, init) => fleetApi.entities(params, init),
    onResults: (rows, q) => {
      setRemoteEntities(rows);
      setRemoteQuery(q);
    },
    onLoadingChange: setEntitiesSearching,
  });
  onCleanup(() => entitySearch.dispose());

  createEffect(
    () => fleetStore.commandOpen(),
    () => {
      setQuery("");
      setSelectedIdx(0);
      entitySearch.reset();
    },
  );

  const items = createMemo<CommandItem[]>(() => {
    const trimmed = query().trim();
    return buildCommandItems({
      query: query(),
      theme: fleetStore.theme(),
      sources: sources(),
      anomalies: anomalies(),
      cachedEntities: entities(),
      remoteEntities: remoteQuery() === trimmed ? remoteEntities() : [],
      navigateTo: props.navigateTo,
      refreshCore: () => void refreshCore(),
      openAuthDialog: () => fleetStore.setAuthDialogOpen(true),
      toggleTheme: () => setTheme(fleetStore.theme() === "light" ? "dark" : "light"),
      openInspector: (target) => fleetStore.setInspectorTarget(target),
    });
  });

  const clampedSelectedIdx = () => {
    const len = items().length;
    if (len === 0) return 0;
    return Math.min(selectedIdx(), len - 1);
  };

  const execute = (item: CommandItem | undefined) => {
    if (!item) return;
    fleetStore.setCommandOpen(false);
    runViewTransition(() => item.run());
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const list = items();
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelectedIdx((i) => (list.length ? (Math.min(i, list.length - 1) + 1) % list.length : 0));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelectedIdx((i) => (list.length ? (Math.min(i, list.length - 1) - 1 + list.length) % list.length : 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      execute(list[clampedSelectedIdx()]);
    }
  };

  return (
    <Dialog open={fleetStore.commandOpen()} onOpenChange={(v) => fleetStore.setCommandOpen(v)}>
      <Dialog.Portal>
        <Dialog.Overlay
          class="fixed inset-0 z-50 backdrop-blur-[2px]"
          style={{ background: "oklch(0.05 0.01 255 / 0.6)" }}
        />
        <div class="fixed inset-x-0 top-16 z-50 mx-auto w-full max-w-xl px-4">
          <Dialog.Content
            class="surface-enter overflow-hidden rounded-xl border"
            style={{
              background: "var(--surface)",
              "border-color": "var(--border-strong)",
              "box-shadow": "var(--shadow-popover)",
            }}
          >
            <Dialog.Title class="sr-only">Command Palette</Dialog.Title>
            <div class="flex items-center gap-2.5 border-b px-3.5 py-2.5" style={{ "border-color": "var(--border)" }}>
              <Icon name="search" size={16} />
              <input
                type="search"
                autofocus
                value={query()}
                onInput={(e) => {
                  const next = e.currentTarget.value;
                  setQuery(next);
                  setSelectedIdx(0);
                  entitySearch.search(next);
                }}
                onKeyDown={onKeyDown}
                placeholder="Jump to view, host, anomaly, or entity..."
                class="w-full bg-transparent text-sm outline-none"
                style={{ color: "var(--text)" }}
              />
              <Show when={entitiesSearching()}>
                <span class="shrink-0 font-mono text-[10px]" style={{ color: "var(--text-muted)" }}>
                  Searching...
                </span>
              </Show>
              <kbd
                class="rounded border px-1.5 py-0.5 font-mono text-[10px]"
                style={{ "border-color": "var(--border)", color: "var(--text-muted)" }}
              >
                ESC
              </kbd>
            </div>

            <div class="max-h-96 overflow-y-auto p-1.5">
              <Show
                when={items().length > 0}
                fallback={
                  <div class="py-8 text-center font-mono text-xs" style={{ color: "var(--text-muted)" }}>
                    {entitiesSearching()
                      ? "Searching entities..."
                      : "No matching views, hosts, anomalies, or entities."}
                  </div>
                }
              >
                <For each={items()}>
                  {(item, idx) => {
                    const active = () => idx() === clampedSelectedIdx();
                    return (
                      <button
                        type="button"
                        onMouseEnter={() => setSelectedIdx(idx())}
                        onClick={() => execute(item)}
                        class="flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left transition-colors"
                        style={{
                          background: active() ? "var(--accent-soft)" : "transparent",
                          color: "var(--text)",
                        }}
                      >
                        <div class="min-w-0">
                          <div class="truncate text-xs font-medium">{item.title}</div>
                          <div class="truncate font-mono text-[11px]" style={{ color: "var(--text-muted)" }}>
                            {item.subtitle}
                          </div>
                        </div>
                        <div class="flex shrink-0 items-center gap-1.5">
                          <Show when={item.badge}>
                            <span
                              class="rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase"
                              style={{
                                background: item.badge === "critical" ? "var(--crit-soft)" : "var(--warn-soft)",
                                color: item.badge === "critical" ? "var(--crit-text)" : "var(--warn-text)",
                              }}
                            >
                              {item.badge}
                            </span>
                          </Show>
                          <span class="font-mono text-[10px]" style={{ color: "var(--text-muted)" }}>
                            {item.group}
                          </span>
                        </div>
                      </button>
                    );
                  }}
                </For>
              </Show>
            </div>
          </Dialog.Content>
        </div>
      </Dialog.Portal>
    </Dialog>
  );
}
