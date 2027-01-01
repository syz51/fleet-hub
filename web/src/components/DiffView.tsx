import { For, Show, createMemo, createSignal } from "solid-js";
import { compactValue, computeJsonDiff, formatAge, formatExactTime, prettyJson } from "../lib/format";
import { fleetStore } from "../db/fleetStore";
import type { TransitionRecord } from "../lib/types";

export function DiffView(props: {
  transition: TransitionRecord;
  onInspect?: () => void;
}) {
  const [showRaw, setShowRaw] = createSignal(false);
  const diff = createMemo(() =>
    computeJsonDiff(props.transition.prev_payload_json, props.transition.next_payload_json),
  );

  return (
    <div
      class="rounded-lg border p-3"
      style={{ background: "var(--surface-subtle)", "border-color": "var(--border)" }}
    >
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex flex-wrap items-center gap-2 font-mono text-xs">
          <Show
            when={props.onInspect}
            fallback={
              <span class="font-semibold" style={{ color: "var(--text)" }}>
                {props.transition.host} / {props.transition.entity_key}
              </span>
            }
          >
            <button
              type="button"
              onClick={() => props.onInspect?.()}
              class="inline-flex min-h-[40px] items-center text-left font-semibold hover:underline sm:min-h-0"
              style={{ color: "var(--accent)" }}
            >
              {props.transition.host} / {props.transition.entity_key}
            </button>
          </Show>
          <span
            class="rounded px-1.5 py-0.5 text-[10.5px]"
            style={{ background: "var(--surface-elevated)", color: "var(--text-muted)" }}
          >
            {props.transition.kind}
          </span>
        </div>

        <time
          class="font-mono text-[11px] tabular-nums"
          style={{ color: "var(--text-muted)" }}
          title={formatExactTime(props.transition.changed_at)}
        >
          {formatAge(props.transition.changed_at, fleetStore.nowSecs())}
        </time>
      </div>

      <Show
        when={!diff().initial}
        fallback={
          <div class="mt-2 font-mono text-xs" style={{ color: "var(--info-text)" }}>
            Initial snapshot recorded
          </div>
        }
      >
        <div class="mt-2.5 flex flex-col gap-1 font-mono text-[11.5px]">
          <For each={diff().entries}>
            {(entry) => {
              const bg =
                entry.op === "added"
                  ? "var(--ok-soft)"
                  : entry.op === "removed"
                    ? "var(--crit-soft)"
                    : "var(--warn-soft)";
              const opColor =
                entry.op === "added"
                  ? "var(--ok-text)"
                  : entry.op === "removed"
                    ? "var(--crit-text)"
                    : "var(--warn-text)";
              const symbol = entry.op === "added" ? "+" : entry.op === "removed" ? "-" : "~";
              return (
                <div
                  class="grid grid-cols-[14px_minmax(96px,auto)_1fr] items-baseline gap-2 rounded px-2 py-1 break-all"
                  style={{ background: bg }}
                >
                  <span class="text-center font-bold" style={{ color: opColor }}>
                    {symbol}
                  </span>
                  <span class="font-semibold" style={{ color: "var(--text)" }}>
                    {entry.path}
                  </span>
                  <span style={{ color: "var(--text-secondary)" }}>
                    <Show when={entry.op === "added"}>{compactValue(entry.after)}</Show>
                    <Show when={entry.op === "removed"}>{compactValue(entry.before)}</Show>
                    <Show when={entry.op === "changed"}>
                      <span class="line-through opacity-80" style={{ color: "var(--crit-text)" }}>
                        {compactValue(entry.before)}
                      </span>
                      <span class="mx-1.5" style={{ color: "var(--text-muted)" }}>
                        -&gt;
                      </span>
                      <span style={{ color: "var(--ok-text)" }}>{compactValue(entry.after)}</span>
                    </Show>
                  </span>
                </div>
              );
            }}
          </For>
          <Show when={diff().truncated}>
            <div class="px-1 text-[11px]" style={{ color: "var(--text-muted)" }}>
              Additional field changes truncated — expand raw JSON below.
            </div>
          </Show>
        </div>
      </Show>

      <details
        class="mt-2"
        onToggle={(e) => setShowRaw(e.currentTarget.open)}
      >
        <summary class="cursor-pointer select-none font-mono text-[11px]" style={{ color: "var(--text-muted)" }}>
          Raw before / after JSON
        </summary>
        <Show when={showRaw()}>
          <div class="mt-2 grid grid-cols-1 gap-2 md:grid-cols-2">
            <div>
              <div class="mb-1 font-mono text-[10.5px]" style={{ color: "var(--text-muted)" }}>
                Previous ({props.transition.prev_hash ? props.transition.prev_hash.slice(0, 10) : "none"})
              </div>
              <pre
                class="max-h-56 overflow-auto rounded border p-2 font-mono text-[11px]"
                style={{ background: "var(--code-bg)", "border-color": "var(--border)", color: "var(--text-secondary)" }}
              >
                {prettyJson(props.transition.prev_payload_json)}
              </pre>
            </div>
            <div>
              <div class="mb-1 font-mono text-[10.5px]" style={{ color: "var(--text-muted)" }}>
                Next ({props.transition.next_hash.slice(0, 10)})
              </div>
              <pre
                class="max-h-56 overflow-auto rounded border p-2 font-mono text-[11px]"
                style={{ background: "var(--code-bg)", "border-color": "var(--border)", color: "var(--text-secondary)" }}
              >
                {prettyJson(props.transition.next_payload_json)}
              </pre>
            </div>
          </div>
        </Show>
      </details>
    </div>
  );
}
