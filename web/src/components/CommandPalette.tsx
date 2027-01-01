import { For, Show, createEffect, createMemo, createSignal } from "solid-js";
import { Dialog } from "@kobalte/core/dialog";
import {
  anomaliesCollection,
  ensureEntitiesLoaded,
  entitiesCollection,
  fleetStore,
  refreshCore,
  setTheme,
  sourcesCollection,
} from "../db/fleetStore";
import { useCollectionRows } from "../db/useLiveQuery";
import { runViewTransition } from "../lib/domains";
import { Icon } from "./Icon";

interface CommandItem {
  id: string;
  group: string;
  title: string;
  subtitle: string;
  badge?: string;
  run: () => void;
}

export function CommandPalette(props: { navigateTo: (to: string, search?: Record<string, string>) => void }) {
  const [query, setQuery] = createSignal("");
  const [selectedIdx, setSelectedIdx] = createSignal(0);

  const anomalies = useCollectionRows(anomaliesCollection);
  const sources = useCollectionRows(sourcesCollection);
  const entities = useCollectionRows(entitiesCollection);

  createEffect(
    () => fleetStore.commandOpen(),
    (open) => {
      if (open) {
        setQuery("");
        setSelectedIdx(0);
        void ensureEntitiesLoaded();
      }
    },
  );

  const items = createMemo<CommandItem[]>(() => {
    const q = query().trim().toLowerCase();
    const out: CommandItem[] = [];

    const navActions: CommandItem[] = [
      { id: "nav-triage", group: "Views", title: "Triage Queue", subtitle: "Active anomalies and clusters", run: () => props.navigateTo("/") },
      { id: "nav-fleet", group: "Views", title: "Fleet Matrix", subtitle: "Host x operational domain health overview", run: () => props.navigateTo("/fleet") },
      { id: "nav-entities", group: "Views", title: "Entities Explorer", subtitle: "Virtualized granular fleet inventory", run: () => props.navigateTo("/entities") },
      { id: "nav-diffs", group: "Views", title: "Live Change Stream", subtitle: "Append-only fleet transition diffs", run: () => props.navigateTo("/diffs") },
      { id: "nav-sources", group: "Views", title: "Collector Sources", subtitle: "Heartbeats, freshness, and retire controls", run: () => props.navigateTo("/sources") },
      { id: "act-refresh", group: "Actions", title: "Refresh Fleet Now", subtitle: "Re-sync health, anomalies, and sources", run: () => void refreshCore() },
      { id: "act-token", group: "Actions", title: "Configure Session Token", subtitle: "Set read or admin Bearer token", run: () => fleetStore.setAuthDialogOpen(true) },
      {
        id: "act-theme",
        group: "Actions",
        title: `Switch to ${fleetStore.theme() === "light" ? "Dark" : "Light"} Theme`,
        subtitle: "Toggle OKLCH dark / light surface palette",
        run: () => setTheme(fleetStore.theme() === "light" ? "dark" : "light"),
      },
    ];

    for (const a of navActions) {
      if (!q || a.title.toLowerCase().includes(q) || a.subtitle.toLowerCase().includes(q)) {
        out.push(a);
      }
    }

    // Matching hosts
    const hosts = Array.from(new Set(sources().map((s) => s.host))).sort();
    for (const h of hosts) {
      if (!q || h.toLowerCase().includes(q)) {
        out.push({
          id: `host-${h}`,
          group: "Hosts",
          title: h,
          subtitle: "Filter triage queue by host",
          run: () => props.navigateTo("/", { host: h }),
        });
      }
    }

    // Matching active anomalies
    for (const a of anomalies()) {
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
            props.navigateTo("/", { host: a.host });
            fleetStore.setInspectorTarget({ host: a.host, key: a.entity_key });
          },
        });
      }
      if (out.length >= 40) break;
    }

    // Matching entities when user types a search query
    if (q.length >= 2) {
      let entAdded = 0;
      for (const e of entities()) {
        const hay = `${e.host} ${e.entity_key} ${e.kind} ${e.source_id}`.toLowerCase();
        if (hay.includes(q)) {
          out.push({
            id: `ent-${e._pk}`,
            group: "Entities",
            title: e.entity_key,
            subtitle: `${e.host} · ${e.kind} · ${e.source_id}`,
            run: () => fleetStore.setInspectorTarget({ host: e.host, key: e.entity_key, sourceId: e.source_id }),
          });
          entAdded += 1;
          if (entAdded >= 12) break;
        }
      }
    }

    return out.slice(0, 32);
  });

  const execute = (item: CommandItem | undefined) => {
    if (!item) return;
    fleetStore.setCommandOpen(false);
    runViewTransition(() => item.run());
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const list = items();
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelectedIdx((i) => (list.length ? (i + 1) % list.length : 0));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelectedIdx((i) => (list.length ? (i - 1 + list.length) % list.length : 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      execute(list[selectedIdx()]);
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
                  setQuery(e.currentTarget.value);
                  setSelectedIdx(0);
                }}
                onKeyDown={onKeyDown}
                placeholder="Jump to view, host, anomaly, or entity..."
                class="w-full bg-transparent text-sm outline-none"
                style={{ color: "var(--text)" }}
              />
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
                    No matching views, hosts, anomalies, or entities.
                  </div>
                }
              >
                <For each={items()}>
                  {(item, idx) => {
                    const active = () => idx() === selectedIdx();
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
