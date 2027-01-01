import { createSignal } from "solid-js";
import { Icon } from "./Icon";

const SNOOZE_PRESETS = [
  { label: "15m", secs: 900 },
  { label: "1h", secs: 3600 },
  { label: "4h", secs: 14400 },
  { label: "24h", secs: 86400 },
  { label: "7d", secs: 604800 },
] as const;

let nextPopoverSeq = 0;

/**
 * Lightweight Snooze duration picker using native HTML Popover API + CSS Anchor Positioning
 * (with automatic top-layer Escape dismiss & click-outside close, zero @floating-ui JS overhead).
 */
export function SnoozePopover(props: {
  onSnooze: (durationSecs: number) => void;
  disabled?: boolean;
}) {
  const id = `snooze-pop-${++nextPopoverSeq}`;
  const anchorName = `--snooze-anchor-${nextPopoverSeq}`;
  const [customHours, setCustomHours] = createSignal("2");
  let popRef: HTMLDivElement | undefined = undefined;

  const pick = (secs: number) => {
    popRef?.hidePopover?.();
    props.onSnooze(secs);
  };

  const applyCustom = (e: SubmitEvent) => {
    e.preventDefault();
    const hours = Number(customHours());
    if (Number.isFinite(hours) && hours > 0) {
      pick(Math.max(60, Math.min(2_592_000, Math.round(hours * 3600))));
    }
  };

  return (
    <div class="relative inline-block">
      <button
        type="button"
        disabled={props.disabled}
        popovertarget={id}
        style={{
          "anchor-name": anchorName,
          background: "var(--surface-elevated)",
          "border-color": "var(--border)",
          color: "var(--text-secondary)",
        }}
        class="inline-flex min-h-[40px] min-w-[40px] items-center justify-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors hover:border-[var(--border-strong)] sm:min-h-8 sm:min-w-0"
      >
        <Icon name="clock" size={13} />
        <span>Snooze</span>
      </button>

      <div
        id={id}
        ref={(el) => {
          popRef = el;
        }}
        popover="auto"
        data-ui-role="popover"
        class="anchor-popover surface-enter m-0 w-56 rounded-xl border p-3"
        style={{
          "position-anchor": anchorName,
          "position-area": "bottom span-left",
          "margin-top": "6px",
          background: "var(--surface)",
          "border-color": "var(--border-strong)",
          color: "var(--text)",
          "box-shadow": "var(--shadow-popover)",
        }}
      >
        <div class="mb-2 text-[11px] font-semibold uppercase tracking-wider" style={{ color: "var(--text-muted)" }}>
          Snooze Duration
        </div>
        <div class="grid grid-cols-5 gap-1">
          {SNOOZE_PRESETS.map((p) => (
            <button
              type="button"
              onClick={() => pick(p.secs)}
              class="rounded-md border px-1.5 py-1.5 font-mono text-xs font-medium transition-colors hover:border-[var(--accent-border)]"
              style={{
                background: "var(--surface-elevated)",
                "border-color": "var(--border)",
                color: "var(--text)",
              }}
            >
              {p.label}
            </button>
          ))}
        </div>
        <form
          class="mt-2.5 flex items-center gap-1.5 border-t pt-2.5"
          style={{ "border-color": "var(--border)" }}
          onSubmit={applyCustom}
        >
          <input
            type="number"
            min="0.1"
            max="720"
            step="0.5"
            aria-label="Custom snooze hours"
            value={customHours()}
            onInput={(e) => setCustomHours(e.currentTarget.value)}
            class="w-16 rounded-md border px-2 py-1 font-mono text-xs tabular-nums"
            style={{
              background: "var(--code-bg)",
              "border-color": "var(--border)",
              color: "var(--text)",
            }}
          />
          <span class="text-xs" style={{ color: "var(--text-muted)" }}>
            hours
          </span>
          <button
            type="submit"
            class="ml-auto rounded-md border px-2 py-1 text-xs font-medium"
            style={{
              background: "var(--accent-soft)",
              "border-color": "var(--accent-border)",
              color: "var(--accent)",
            }}
          >
            Apply
          </button>
        </form>
      </div>
    </div>
  );
}
