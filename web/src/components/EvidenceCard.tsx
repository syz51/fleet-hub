import { For, Show, createMemo, createSignal } from "solid-js";
import { compactValue, formatBytes, formatDuration, prettyJson, safeJsonParse } from "../lib/format";

interface MetricChip {
  label: string;
  value: string;
  tone?: "normal" | "warn" | "crit" | "ok" | "info";
}

function toneStyles(tone: MetricChip["tone"]): { bg: string; border: string; text: string } {
  if (tone === "crit") return { bg: "var(--crit-soft)", border: "oklch(0.665 0.21 25 / 0.4)", text: "var(--crit-text)" };
  if (tone === "warn") return { bg: "var(--warn-soft)", border: "oklch(0.81 0.155 78 / 0.4)", text: "var(--warn-text)" };
  if (tone === "ok") return { bg: "var(--ok-soft)", border: "oklch(0.755 0.165 150 / 0.35)", text: "var(--ok-text)" };
  if (tone === "info") return { bg: "var(--info-soft)", border: "oklch(0.755 0.14 230 / 0.35)", text: "var(--info-text)" };
  return { bg: "var(--surface-elevated)", border: "var(--border)", text: "var(--text)" };
}

function extractDomainMetrics(category: string, data: Record<string, unknown>): {
  bar?: { label: string; pct: number; tone: "warn" | "crit" | "info" };
  chips: MetricChip[];
} {
  const chips: MetricChip[] = [];
  let bar: { label: string; pct: number; tone: "warn" | "crit" | "info" } | undefined;

  const num = (k: string): number | undefined => {
    const v = data[k];
    return typeof v === "number" && Number.isFinite(v) ? v : undefined;
  };
  const str = (k: string): string | undefined => {
    const v = data[k];
    return typeof v === "string" && v.trim() ? v.trim() : undefined;
  };
  const bool = (k: string): boolean | undefined => {
    const v = data[k];
    return typeof v === "boolean" ? v : undefined;
  };

  // Resource / Storage / Quota gauges
  const pctFields: Array<[string, string]> = [
    ["disk_used_pct", "Disk"],
    ["used_pct", "Used"],
    ["mem_used_pct", "Memory"],
    ["swap_used_pct", "Swap"],
    ["quota_used_pct", "Quota"],
    ["battery_pct", "Battery"],
    ["wear_pct", "Battery Wear"],
  ];
  for (const [k, label] of pctFields) {
    const v = num(k);
    if (v !== undefined) {
      if (!bar) {
        const isBattery = k === "battery_pct";
        const tone = isBattery
          ? v <= 20
            ? "crit"
            : v <= 40
              ? "warn"
              : "info"
          : v >= 92
            ? "crit"
            : v >= 80
              ? "warn"
              : "info";
        bar = { label, pct: Math.max(0, Math.min(100, v)), tone };
      }
      chips.push({ label, value: `${v}%`, tone: v >= 92 && k !== "battery_pct" ? "crit" : "normal" });
    }
  }

  if (bool("ac_online") !== undefined) {
    chips.push({
      label: "AC Power",
      value: bool("ac_online") ? "Online" : "Discharging",
      tone: bool("ac_online") ? "ok" : "crit",
    });
  }
  if (num("cycle_count") !== undefined) chips.push({ label: "Cycles", value: String(num("cycle_count")) });
  if (num("temp_c") !== undefined) {
    const t = num("temp_c")!;
    chips.push({ label: "Temp", value: `${t}°C`, tone: t >= 95 ? "crit" : t >= 85 ? "warn" : "normal" });
  }
  if (num("free_gib") !== undefined) chips.push({ label: "Free", value: `${num("free_gib")} GiB` });
  if (num("size_bytes") !== undefined) chips.push({ label: "Size", value: formatBytes(num("size_bytes")!) });

  // Security & CVE Advisories
  if (str("advisory_id") || str("id")) {
    const aid = str("advisory_id") || str("id")!;
    if (aid.startsWith("CVE-") || aid.startsWith("GHSA-") || aid.startsWith("RUSTSEC-") || aid.startsWith("USN-") || aid.startsWith("MAL-")) {
      chips.push({ label: "Advisory", value: aid, tone: "crit" });
    }
  }
  if (bool("kev") === true) chips.push({ label: "CISA KEV", value: "Known Exploited", tone: "crit" });
  if (bool("malware") === true) chips.push({ label: "Malware", value: "Confirmed", tone: "crit" });
  if (str("installed_version") && str("fixed_version")) {
    chips.push({ label: "Upgrade", value: `${str("installed_version")} -> ${str("fixed_version")}`, tone: "warn" });
  }

  // Deploy / Git / SHA drift
  if (str("deployed_sha") && str("expected_sha")) {
    chips.push({
      label: "Commit Drift",
      value: `${str("deployed_sha")!.slice(0, 7)} != ${str("expected_sha")!.slice(0, 7)}`,
      tone: "warn",
    });
  }
  if (str("status")) chips.push({ label: "Status", value: str("status")! });
  if (str("manager")) chips.push({ label: "Manager", value: str("manager")! });
  if (num("exit_code") !== undefined && num("exit_code") !== 0) {
    chips.push({ label: "Exit Code", value: String(num("exit_code")), tone: "crit" });
  }

  // Certs / Probes / Expiry / Stale
  if (num("days_remaining") !== undefined) {
    const d = num("days_remaining")!;
    chips.push({ label: "Expires In", value: `${d}d`, tone: d <= 3 ? "crit" : d <= 14 ? "warn" : "info" });
  }
  if (num("http_status") !== undefined) {
    const s = num("http_status")!;
    chips.push({ label: "HTTP", value: String(s), tone: s >= 500 || s === 0 ? "crit" : s >= 400 ? "warn" : "ok" });
  }
  if (num("latency_ms") !== undefined) chips.push({ label: "Latency", value: `${num("latency_ms")} ms` });
  if (num("age_secs") !== undefined) chips.push({ label: "Age", value: formatDuration(num("age_secs")!), tone: category === "stale" ? "warn" : "normal" });
  if (num("expected_interval_secs") !== undefined) {
    chips.push({ label: "Expected", value: formatDuration(num("expected_interval_secs")!) });
  }

  // Fallback: pick up to 6 informative primitive fields if none matched
  if (chips.length === 0) {
    for (const [k, v] of Object.entries(data)) {
      if (chips.length >= 6) break;
      if (v === null || v === undefined || typeof v === "object") continue;
      chips.push({ label: k.replaceAll("_", " "), value: compactValue(v).replace(/^"|"$/g, "") });
    }
  }

  return { bar, chips: chips.slice(0, 8) };
}

export function EvidenceCard(props: { category: string; evidenceJson: string }) {
  const [showRaw, setShowRaw] = createSignal(false);
  const parsed = createMemo(() => safeJsonParse<Record<string, unknown>>(props.evidenceJson));
  const structured = createMemo(() => {
    const d = parsed();
    return d ? extractDomainMetrics(props.category, d) : null;
  });

  return (
    <div class="mt-3 border-t pt-3" style={{ "border-color": "var(--border)" }}>
      <Show when={structured()}>
        {(s) => (
          <div class="flex flex-col gap-2.5">
            <Show when={s().bar}>
              {(bar) => (
                <div class="flex flex-col gap-1">
                  <div class="flex items-center justify-between font-mono text-[11px] tabular-nums">
                    <span style={{ color: "var(--text-muted)" }}>{bar().label}</span>
                    <span style={{ color: "var(--text)" }}>{bar().pct}%</span>
                  </div>
                  <div class="h-1.5 w-full overflow-hidden rounded-full" style={{ background: "var(--surface-elevated)" }}>
                    <div
                      class="h-full rounded-full transition-all"
                      style={{
                        width: `${bar().pct}%`,
                        background:
                          bar().tone === "crit"
                            ? "var(--crit)"
                            : bar().tone === "warn"
                              ? "var(--warn)"
                              : "var(--info)",
                      }}
                    />
                  </div>
                </div>
              )}
            </Show>

            <Show when={s().chips.length > 0}>
              <div class="flex flex-wrap gap-1.5">
                <For each={s().chips}>
                  {(chip) => {
                    const st = toneStyles(chip.tone);
                    return (
                      <div
                        class="inline-flex items-center gap-1.5 rounded-md border px-2 py-1 font-mono text-[11px] tabular-nums"
                        style={{ background: st.bg, "border-color": st.border }}
                      >
                        <span style={{ color: "var(--text-muted)" }}>{chip.label}</span>
                        <span class="font-semibold" style={{ color: st.text }}>
                          {chip.value}
                        </span>
                      </div>
                    );
                  }}
                </For>
              </div>
            </Show>
          </div>
        )}
      </Show>

      <div class="mt-2.5 flex items-center justify-between">
        <button
          type="button"
          onClick={() => setShowRaw((v) => !v)}
          class="rounded px-1.5 py-0.5 font-mono text-[11px] transition-colors hover:underline"
          style={{ color: "var(--text-muted)" }}
        >
          {showRaw() ? "Hide raw JSON" : "Show raw JSON"}
        </button>
      </div>

      <Show when={showRaw()}>
        <pre
          class="mt-2 max-h-72 overflow-auto rounded-lg border p-3 font-mono text-[11.5px] leading-relaxed"
          style={{
            background: "var(--code-bg)",
            "border-color": "var(--border)",
            color: "var(--text-secondary)",
          }}
        >
          {prettyJson(props.evidenceJson)}
        </pre>
      </Show>
    </div>
  );
}
