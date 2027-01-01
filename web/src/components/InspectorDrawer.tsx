import { For, Show, createEffect, createSignal } from "solid-js";
import { Dialog } from "@kobalte/core/dialog";
import { fleetStore } from "../db/fleetStore";
import { fleetApi, formatApiError } from "../lib/api";
import { formatAge, formatExactTime, prettyJson } from "../lib/format";
import type { EntityDetailResponse } from "../lib/types";
import { DiffView } from "./DiffView";
import { Icon } from "./Icon";

export function InspectorDrawer() {
  const [detail, setDetail] = createSignal<EntityDetailResponse | null>(null);
  const [loading, setLoading] = createSignal(false);
  const [err, setErr] = createSignal("");
  const [copied, setCopied] = createSignal(false);

  createEffect(
    () => fleetStore.inspectorTarget(),
    (target) => {
      if (!target) {
        setDetail(null);
        setErr("");
        return;
      }
      let cancelled = false;
      setLoading(true);
      setErr("");
      void fleetApi
        .entityDetail(target.host, target.key, target.sourceId || "", 50)
        .then((res) => {
          if (!cancelled) setDetail(res);
        })
        .catch((e) => {
          if (!cancelled) {
            setDetail(null);
            setErr(formatApiError("Failed to inspect entity", e));
          }
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
      return () => {
        cancelled = true;
      };
    },
  );

  const copyPayload = async () => {
    const d = detail();
    if (!d) return;
    try {
      await navigator.clipboard.writeText(prettyJson(d.entity.payload_json));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <Dialog
      open={fleetStore.inspectorTarget() !== null}
      onOpenChange={(open) => {
        if (!open) fleetStore.setInspectorTarget(null);
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay
          class="fixed inset-0 z-40"
          style={{ background: "oklch(0.05 0.01 255 / 0.55)" }}
        />
        <Dialog.Content
          class="drawer-enter fixed inset-y-0 right-0 z-50 flex w-full max-w-2xl flex-col border-l"
          style={{
            background: "var(--surface)",
            "border-color": "var(--border-strong)",
            "box-shadow": "var(--shadow-popover)",
          }}
        >
          <div
            class="flex items-start justify-between gap-3 border-b px-5 py-4"
            style={{ "border-color": "var(--border)" }}
          >
            <div class="min-w-0">
              <div class="flex items-center gap-2 font-mono text-xs" style={{ color: "var(--text-muted)" }}>
                <span>{fleetStore.inspectorTarget()?.host}</span>
                <span>/</span>
                <Show when={detail()?.entity.kind}>
                  <span
                    class="rounded px-1.5 py-0.5 text-[11px]"
                    style={{ background: "var(--surface-elevated)", color: "var(--text-secondary)" }}
                  >
                    {detail()?.entity.kind}
                  </span>
                </Show>
              </div>
              <Dialog.Title class="mt-1 truncate font-mono text-sm font-semibold" style={{ color: "var(--text)" }}>
                {fleetStore.inspectorTarget()?.key}
              </Dialog.Title>
            </div>
            <Dialog.CloseButton
              aria-label="Close entity inspector"
              class="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-transparent hover:border-[var(--border)]"
              style={{ color: "var(--text-muted)" }}
            >
              <Icon name="close" size={16} />
            </Dialog.CloseButton>
          </div>

          <div class="flex-1 overflow-y-auto px-5 py-4" data-ui-scroll-anchor>
            <Show when={loading()}>
              <div class="py-10 text-center font-mono text-xs" style={{ color: "var(--text-muted)" }}>
                Loading entity snapshot and diff history...
              </div>
            </Show>

            <Show when={err()}>
              <div
                class="rounded-lg border p-3 text-xs"
                style={{
                  background: "var(--crit-soft)",
                  "border-color": "oklch(0.665 0.21 25 / 0.4)",
                  color: "var(--crit-text)",
                }}
              >
                {err()}
              </div>
            </Show>

            <Show when={!loading() && detail()}>
              {(d) => (
                <div class="flex flex-col gap-5">
                  <div class="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    <div class="rounded-lg border p-2.5" style={{ background: "var(--surface-subtle)", "border-color": "var(--border)" }}>
                      <div class="text-[10.5px] uppercase tracking-wider" style={{ color: "var(--text-muted)" }}>Source</div>
                      <div class="mt-0.5 truncate font-mono text-xs" title={d().entity.source_id}>{d().entity.source_id}</div>
                    </div>
                    <div class="rounded-lg border p-2.5" style={{ background: "var(--surface-subtle)", "border-color": "var(--border)" }}>
                      <div class="text-[10.5px] uppercase tracking-wider" style={{ color: "var(--text-muted)" }}>First Seen</div>
                      <div class="mt-0.5 font-mono text-xs tabular-nums" title={formatExactTime(d().entity.first_seen_at)}>
                        {formatAge(d().entity.first_seen_at, fleetStore.nowSecs())}
                      </div>
                    </div>
                    <div class="rounded-lg border p-2.5" style={{ background: "var(--surface-subtle)", "border-color": "var(--border)" }}>
                      <div class="text-[10.5px] uppercase tracking-wider" style={{ color: "var(--text-muted)" }}>Updated</div>
                      <div class="mt-0.5 font-mono text-xs tabular-nums" title={formatExactTime(d().entity.updated_at)}>
                        {formatAge(d().entity.updated_at, fleetStore.nowSecs())}
                      </div>
                    </div>
                    <div class="rounded-lg border p-2.5" style={{ background: "var(--surface-subtle)", "border-color": "var(--border)" }}>
                      <div class="text-[10.5px] uppercase tracking-wider" style={{ color: "var(--text-muted)" }}>Hash</div>
                      <div class="mt-0.5 font-mono text-xs">{d().entity.payload_hash.slice(0, 12)}</div>
                    </div>
                  </div>

                  <section>
                    <div class="mb-2 flex items-center justify-between">
                      <h3 class="font-mono text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--text-muted)" }}>
                        Latest Payload
                      </h3>
                      <button
                        type="button"
                        onClick={() => void copyPayload()}
                        class="rounded-md border px-2 py-1 font-mono text-[11px]"
                        style={{
                          background: "var(--surface-elevated)",
                          "border-color": "var(--border)",
                          color: "var(--text-secondary)",
                        }}
                      >
                        {copied() ? "Copied" : "Copy JSON"}
                      </button>
                    </div>
                    <pre
                      class="max-h-80 overflow-auto rounded-lg border p-3 font-mono text-[11.5px] leading-relaxed"
                      style={{
                        background: "var(--code-bg)",
                        "border-color": "var(--border)",
                        color: "var(--text-secondary)",
                      }}
                    >
                      {prettyJson(d().entity.payload_json)}
                    </pre>
                  </section>

                  <section>
                    <h3 class="mb-2 font-mono text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--text-muted)" }}>
                      Transition History ({d().transitions.length})
                    </h3>
                    <Show
                      when={d().transitions.length > 0}
                      fallback={
                        <div class="rounded-lg border p-4 text-center font-mono text-xs" style={{ "border-color": "var(--border)", color: "var(--text-muted)" }}>
                          No payload transitions recorded yet.
                        </div>
                      }
                    >
                      <div class="flex flex-col gap-2.5">
                        <For each={d().transitions}>
                          {(t) => <DiffView transition={t} />}
                        </For>
                      </div>
                    </Show>
                  </section>
                </div>
              )}
            </Show>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog>
  );
}
