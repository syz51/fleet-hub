import { For, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { useSearch } from "@tanstack/solid-router";
import {
  Virtualizer,
  elementScroll,
  observeElementOffset,
  observeElementRect,
  type VirtualItem,
} from "@tanstack/virtual-core";
import {
  ensureEntitiesLoaded,
  entitiesCollection,
  fleetStore,
  registerViewConsumer,
} from "../db/fleetStore";
import { useCollectionRows } from "../db/useLiveQuery";
import { formatAge, formatExactTime } from "../lib/format";

export function EntitiesPage() {
  const search = useSearch({ strict: false }) as () => { host?: string; kind?: string; q?: string };
  const entities = useCollectionRows(entitiesCollection);

  const [hostFilter, setHostFilter] = createSignal(search().host || "");
  const [kindFilter, setKindFilter] = createSignal(search().kind || "");
  const [query, setQuery] = createSignal(search().q || "");
  const [sortBy, setSortBy] = createSignal<"updated" | "host" | "key" | "kind">("updated");
  const [scrollEl, setScrollEl] = createSignal<HTMLDivElement | null>(null);
  const [virtualItems, setVirtualItems] = createSignal<VirtualItem[]>([]);
  const [totalSize, setTotalSize] = createSignal(0);

  onCleanup(registerViewConsumer("entities"));

  createEffect(
    () => true,
    () => {
      void ensureEntitiesLoaded();
    },
  );

  const hosts = createMemo(() => Array.from(new Set(entities().map((e) => e.host))).sort());
  const kinds = createMemo(() => Array.from(new Set(entities().map((e) => e.kind))).sort());
  const totalEntitiesCount = () => fleetStore.health()?.entities_count;

  const filtered = createMemo(() => {
    const h = hostFilter();
    const k = kindFilter();
    const q = query().trim().toLowerCase();
    const s = sortBy();
    const rows = entities().filter((e) => {
      if (h && e.host !== h) return false;
      if (k && e.kind !== k) return false;
      if (q) {
        const hay = `${e.host} ${e.entity_key} ${e.kind} ${e.source_id} ${e.payload_json}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    return rows.sort((a, b) => {
      if (s === "host") return a.host.localeCompare(b.host) || a.entity_key.localeCompare(b.entity_key);
      if (s === "key") return a.entity_key.localeCompare(b.entity_key);
      if (s === "kind") return a.kind.localeCompare(b.kind) || a.host.localeCompare(b.host);
      return b.updated_at - a.updated_at || a.host.localeCompare(b.host);
    });
  });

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
    () => filtered().length,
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
        <span class="min-h-[16px] min-w-[140px] font-mono text-xs tabular-nums" style={{ color: "var(--text-muted)" }}>
          <Show when={fleetStore.entitiesLoaded()}>
            {filtered().length} / {entities().length} entities
            <Show when={fleetStore.entitiesTruncated()}>
              {" "}
              <span style={{ color: "var(--warn-text)" }}>
                {totalEntitiesCount() !== undefined ? `(of ${totalEntitiesCount()} total)` : "(capped)"}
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
          Showing the first <span class="font-mono tabular-nums">{entities().length}</span>
          <Show when={totalEntitiesCount() !== undefined}>
            {" "}of <span class="font-mono tabular-nums">{totalEntitiesCount()}</span>
          </Show>{" "}
          fleet entities (client cap). Query via CLI or <code class="font-mono">/v1/entities</code> to inspect entities beyond the cap.
        </div>
      </Show>

      <div class="flex flex-wrap items-center gap-2">
        <input
          type="search"
          aria-label="Filter entities"
          value={query()}
          onInput={(e) => setQuery(e.currentTarget.value)}
          placeholder="Search key, host, source, or payload..."
          class="min-h-[40px] flex-1 basis-56 rounded-lg border px-3 py-1.5 text-xs sm:min-h-9"
          style={{ background: "var(--surface)", "border-color": "var(--border)", color: "var(--text)" }}
        />
        <select
          aria-label="Filter by host"
          value={hostFilter()}
          onChange={(e) => setHostFilter(e.currentTarget.value)}
          class="min-h-[40px] w-40 rounded-lg border px-2.5 py-1.5 font-mono text-xs sm:min-h-9"
          style={{ background: "var(--surface)", "border-color": "var(--border)", color: "var(--text)" }}
        >
          <option value="">All hosts</option>
          <For each={hosts()}>{(h) => <option value={h}>{h}</option>}</For>
        </select>
        <select
          aria-label="Filter by kind"
          value={kindFilter()}
          onChange={(e) => setKindFilter(e.currentTarget.value)}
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

        {/* Keep the scroll container mounted so observers never bind to a detached node when filtered becomes empty. */}
        <div ref={(el) => setScrollEl(el)} class="max-h-[65vh] overflow-y-auto" data-ui-scroll-anchor>
          <Show
            when={filtered().length > 0}
            fallback={
              <div class="py-12 text-center font-mono text-xs" style={{ color: "var(--text-muted)" }}>
                No entities match the current filter.
              </div>
            }
          >
            <div style={{ height: `${totalSize()}px`, position: "relative" }}>
              <For each={virtualItems()}>
                {(vRow) => {
                  const row = () => filtered()[vRow.index];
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
    </div>
  );
}
