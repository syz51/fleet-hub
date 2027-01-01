import { For, Show, createMemo, createSignal } from "solid-js";
import {
  compactValue,
  formatBytes,
  formatCents,
  formatDuration,
  formatMs,
  formatRatioX100,
  prettyJson,
  safeJsonParse,
} from "../lib/format";

export interface MetricChip {
  label: string;
  value: string;
  tone?: "normal" | "warn" | "crit" | "ok" | "info";
}

export interface MetricBar {
  label: string;
  pct: number;
  tone: "warn" | "crit" | "info";
}

export interface DomainMetrics {
  bar?: MetricBar;
  chips: MetricChip[];
}

function clampPct(v: number): number {
  return Math.max(0, Math.min(100, v));
}

function truncateText(s: string, maxLen = 80): string {
  return s.length > maxLen ? `${s.slice(0, maxLen - 3)}...` : s;
}

function barSeverityRank(tone: MetricBar["tone"]): number {
  if (tone === "crit") return 3;
  if (tone === "warn") return 2;
  return 1;
}

function toneStyles(tone: MetricChip["tone"]): { bg: string; border: string; text: string } {
  if (tone === "crit") return { bg: "var(--crit-soft)", border: "oklch(0.665 0.21 25 / 0.4)", text: "var(--crit-text)" };
  if (tone === "warn") return { bg: "var(--warn-soft)", border: "oklch(0.81 0.155 78 / 0.4)", text: "var(--warn-text)" };
  if (tone === "ok") return { bg: "var(--ok-soft)", border: "oklch(0.755 0.165 150 / 0.35)", text: "var(--ok-text)" };
  if (tone === "info") return { bg: "var(--info-soft)", border: "oklch(0.755 0.14 230 / 0.35)", text: "var(--info-text)" };
  return { bg: "var(--surface-elevated)", border: "var(--border)", text: "var(--text)" };
}

export function extractDomainMetrics(category: string, data: Record<string, unknown>): DomainMetrics {
  const chips: MetricChip[] = [];
  let bar: MetricBar | undefined;

  const num = (k: string): number | undefined => {
    const v = data[k];
    return typeof v === "number" && Number.isFinite(v) ? v : undefined;
  };
  const nonNeg = (k: string): number | undefined => {
    const v = num(k);
    return v !== undefined && v >= 0 ? v : undefined;
  };
  const pos = (k: string): number | undefined => {
    const v = num(k);
    return v !== undefined && v > 0 ? v : undefined;
  };
  const neg = (k: string): number | undefined => {
    const v = num(k);
    return v !== undefined && v < 0 ? v : undefined;
  };
  const str = (k: string): string | undefined => {
    const v = data[k];
    return typeof v === "string" && v.trim() ? v.trim() : undefined;
  };
  const bool = (k: string): boolean | undefined => {
    const v = data[k];
    return typeof v === "boolean" ? v : undefined;
  };
  const setBar = (candidate: MetricBar) => {
    if (!bar || barSeverityRank(candidate.tone) > barSeverityRank(bar.tone)) {
      bar = candidate;
    }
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
    const v = nonNeg(k);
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
        bar = { label, pct: clampPct(v), tone };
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
  if (num("latency_ms") !== undefined) chips.push({ label: "Latency", value: formatMs(num("latency_ms")!) });
  if (num("age_secs") !== undefined) chips.push({ label: "Age", value: formatDuration(num("age_secs")!), tone: category === "stale" ? "warn" : "normal" });
  if (num("expected_interval_secs") !== undefined) {
    chips.push({ label: "Expected", value: formatDuration(num("expected_interval_secs")!) });
  }

  // Tailscale peer RTT & DERP relay telemetry
  const rttMs = nonNeg("rtt_ms");
  const rttP90Ms = nonNeg("rtt_p90_ms");
  const rttMaxMs = nonNeg("rtt_max_ms");
  const highRttStreak = pos("high_rtt_streak");
  const rttWarnMs = pos("rtt_warn_ms") ?? 150;
  const rttCritMs = pos("rtt_critical_ms") ?? 350;
  const rttSustained = pos("rtt_sustained_samples") ?? 3;
  const derpSamples = nonNeg("derp_samples");
  const derpWindow = pos("derp_window_samples");
  const rawDerpPct = nonNeg("derp_fallback_pct");
  const effDerpPct =
    rawDerpPct !== undefined
      ? clampPct(rawDerpPct)
      : derpSamples !== undefined && derpWindow !== undefined
        ? clampPct(Math.floor((derpSamples * 100) / derpWindow))
        : undefined;
  const derpWarnPct = pos("derp_fallback_warn_pct") ?? 25;
  const derpCritPct = pos("derp_fallback_critical_pct") ?? 60;
  const derpRelay = str("active_derp_relay") || str("derp_relay") || str("relay");
  const allowDerp = bool("allow_derp") === true;

  if (rttMs !== undefined) {
    chips.push({
      label: "RTT",
      value: formatMs(rttMs),
      tone: rttMs >= rttCritMs ? "crit" : rttMs >= rttWarnMs ? "warn" : "normal",
    });
  }
  if (rttP90Ms !== undefined) {
    chips.push({
      label: "RTT p90",
      value: formatMs(rttP90Ms),
      tone: rttP90Ms >= rttCritMs ? "crit" : rttP90Ms >= rttWarnMs ? "warn" : "normal",
    });
  }
  if (rttMaxMs !== undefined) {
    chips.push({
      label: "RTT Max",
      value: formatMs(rttMaxMs),
      tone: rttMaxMs >= rttCritMs ? "crit" : rttMaxMs >= rttWarnMs ? "warn" : "normal",
    });
  }
  if (highRttStreak !== undefined) {
    const streakTone =
      highRttStreak >= rttSustained
        ? rttMs !== undefined && rttMs >= rttCritMs
          ? "crit"
          : "warn"
        : "normal";
    chips.push({ label: "High RTT Streak", value: String(highRttStreak), tone: streakTone });
  } else if (rttMs !== undefined && pos("rtt_samples") !== undefined) {
    chips.push({ label: "RTT Samples", value: String(pos("rtt_samples")!) });
  }
  if (effDerpPct !== undefined && (effDerpPct > 0 || rttMs === undefined)) {
    const derpTone = effDerpPct >= derpCritPct ? "crit" : effDerpPct >= derpWarnPct ? "warn" : "info";
    if (effDerpPct > 0) {
      setBar({ label: "DERP Fallback", pct: effDerpPct, tone: derpTone });
    }
    chips.push({
      label: "DERP Fallback",
      value: `${effDerpPct}%`,
      tone: derpTone === "info" ? "normal" : derpTone,
    });
  }
  if (derpSamples !== undefined && derpWindow !== undefined && (derpSamples > 0 || (effDerpPct !== undefined && effDerpPct > 0))) {
    chips.push({ label: "DERP Samples", value: `${derpSamples}/${derpWindow}` });
  }
  if (derpRelay) {
    chips.push({ label: "DERP Relay", value: derpRelay, tone: allowDerp ? "info" : "warn" });
  } else if (str("connection_mode")?.toLowerCase() === "derp") {
    chips.push({ label: "Relay", value: "DERP", tone: allowDerp ? "info" : "warn" });
  }

  // CI velocity & queue/duration telemetry
  const runsTotal = pos("runs_total");
  const runsFailed = nonNeg("runs_failed");
  const runsPassed = nonNeg("runs_passed");
  const rawFailPct = nonNeg("fail_rate_pct");
  const rawPassPct = nonNeg("pass_rate_pct");
  const effFailPct =
    rawFailPct !== undefined
      ? clampPct(rawFailPct)
      : runsTotal !== undefined && runsFailed !== undefined
        ? clampPct(Math.floor((runsFailed * 100) / runsTotal))
        : rawPassPct !== undefined
          ? 100 - clampPct(rawPassPct)
          : undefined;
  const effPassPct =
    rawPassPct !== undefined
      ? clampPct(rawPassPct)
      : runsTotal !== undefined && runsPassed !== undefined
        ? clampPct(Math.floor((runsPassed * 100) / runsTotal))
        : effFailPct !== undefined
          ? 100 - effFailPct
          : undefined;
  const ciFailWarn = pos("fail_rate_warn_pct") ?? 20;
  const ciFailCrit = pos("fail_rate_critical_pct") ?? 40;
  const qwP90 = nonNeg("queue_wait_p90_secs");
  const qwMax = nonNeg("queue_wait_max_secs");
  const qwP90Warn = pos("queue_wait_p90_warn_secs") ?? 300;
  const qwP90Crit = pos("queue_wait_p90_critical_secs") ?? 900;
  const qwMaxWarn = pos("queue_wait_max_warn_secs") ?? 600;
  const qwMaxCrit = pos("queue_wait_max_critical_secs") ?? 1800;
  const durP90 = nonNeg("duration_p90_secs");
  const durMax = nonNeg("duration_max_secs");
  const durP90Warn = pos("duration_p90_warn_secs") ?? 1200;
  const durP90Crit = pos("duration_p90_critical_secs") ?? 2400;
  const durMaxWarn = pos("duration_max_warn_secs") ?? 1800;
  const durMaxCrit = pos("duration_max_critical_secs") ?? 3600;
  const mergedPrs24h = nonNeg("merged_prs_24h");
  const prWarnMin = pos("merged_prs_24h_warn_min") ?? 0;
  const prCritMin = pos("merged_prs_24h_critical_min") ?? 0;

  if (effFailPct !== undefined) {
    const failTone = effFailPct >= ciFailCrit ? "crit" : effFailPct >= ciFailWarn ? "warn" : "info";
    if (effFailPct > 0) {
      setBar({ label: "CI Fail Rate", pct: effFailPct, tone: failTone });
    }
    chips.push({
      label: "Fail Rate",
      value: `${effFailPct}%`,
      tone: failTone === "info" ? "normal" : failTone,
    });
  }
  if (effPassPct !== undefined) {
    chips.push({
      label: "Pass Rate",
      value: `${effPassPct}%`,
      tone: effFailPct !== undefined && effFailPct >= ciFailCrit ? "crit" : effFailPct !== undefined && effFailPct >= ciFailWarn ? "warn" : "ok",
    });
  }
  if (runsTotal !== undefined && runsFailed !== undefined) {
    chips.push({
      label: "Failed Runs",
      value: `${runsFailed}/${runsTotal}`,
      tone: runsFailed > 0 && effFailPct !== undefined && effFailPct >= ciFailCrit ? "crit" : runsFailed > 0 && effFailPct !== undefined && effFailPct >= ciFailWarn ? "warn" : "normal",
    });
  }
  if (qwP90 !== undefined) {
    chips.push({
      label: "Queue p90",
      value: formatDuration(qwP90),
      tone: qwP90 >= qwP90Crit ? "crit" : qwP90 >= qwP90Warn ? "warn" : "normal",
    });
  }
  if (durP90 !== undefined) {
    chips.push({
      label: "Duration p90",
      value: formatDuration(durP90),
      tone: durP90 >= durP90Crit ? "crit" : durP90 >= durP90Warn ? "warn" : "normal",
    });
  }
  if (mergedPrs24h !== undefined) {
    chips.push({
      label: "Merged PRs (24h)",
      value: String(mergedPrs24h),
      tone: prCritMin > 0 && mergedPrs24h < prCritMin ? "crit" : prWarnMin > 0 && mergedPrs24h < prWarnMin ? "warn" : "normal",
    });
  }
  if (qwMax !== undefined && (qwP90 === undefined || qwMax >= qwMaxWarn)) {
    chips.push({
      label: "Queue Max",
      value: formatDuration(qwMax),
      tone: qwMax >= qwMaxCrit ? "crit" : qwMax >= qwMaxWarn ? "warn" : "normal",
    });
  }
  if (durMax !== undefined && (durP90 === undefined || durMax >= durMaxWarn)) {
    chips.push({
      label: "Duration Max",
      value: formatDuration(durMax),
      tone: durMax >= durMaxCrit ? "crit" : durMax >= durMaxWarn ? "warn" : "normal",
    });
  }

  // Cloud billing / invoice spend telemetry
  const telemetryMissing = bool("telemetry_missing") === true;
  if (telemetryMissing) {
    chips.push({ label: "Telemetry", value: "Missing", tone: "warn" });
    if (str("telemetry_error")) {
      chips.push({ label: "Error", value: truncateText(str("telemetry_error")!), tone: "warn" });
    }
  }
  const amountCents = num("amount_cents");
  const ceilingCents = pos("ceiling_cents");
  const baselineCents = pos("baseline_cents");
  const forecastCents = pos("forecast_cents");
  const currency = str("currency") ?? "USD";
  const rawCeilPct = nonNeg("ceiling_pct");
  const effCeilPct =
    rawCeilPct !== undefined
      ? rawCeilPct
      : ceilingCents !== undefined && amountCents !== undefined && amountCents >= 0
        ? Math.floor((amountCents * 100) / ceilingCents)
        : undefined;
  const rawSpike = pos("spike_ratio_x100");
  const effSpike =
    baselineCents !== undefined && amountCents !== undefined && amountCents > 0
      ? Math.floor((amountCents * 100) / baselineCents)
      : rawSpike;
  const spendWarnPct = pos("warn_pct") ?? 80;
  const spendCritPct = pos("critical_pct") ?? 100;
  const spikeWarn = pos("spike_warn_ratio_x100") ?? 200;
  const spikeCrit = pos("spike_critical_ratio_x100") ?? 300;
  const spendWarnCents = pos("spend_warn_cents");
  const spendCritCents = pos("spend_critical_cents");

  if (
    !telemetryMissing &&
    amountCents !== undefined &&
    (amountCents > 0 || ceilingCents !== undefined || baselineCents !== undefined || effCeilPct !== undefined || effSpike !== undefined)
  ) {
    const spendTone =
      (spendCritCents !== undefined && amountCents >= spendCritCents) ||
      (effCeilPct !== undefined && effCeilPct >= spendCritPct)
        ? "crit"
        : (spendWarnCents !== undefined && amountCents >= spendWarnCents) ||
            (effCeilPct !== undefined && effCeilPct >= spendWarnPct)
          ? "warn"
          : "normal";
    chips.push({ label: "Spend", value: formatCents(amountCents, currency), tone: spendTone });
  }
  if (!telemetryMissing && ceilingCents !== undefined) {
    chips.push({ label: "Ceiling", value: formatCents(ceilingCents, currency) });
  }
  if (!telemetryMissing && effCeilPct !== undefined) {
    const ceilTone = effCeilPct >= spendCritPct ? "crit" : effCeilPct >= spendWarnPct ? "warn" : "info";
    setBar({ label: "Spend Ceiling", pct: Math.max(0, effCeilPct), tone: ceilTone });
    chips.push({
      label: "Ceiling Used",
      value: `${effCeilPct}%`,
      tone: ceilTone === "info" ? "normal" : ceilTone,
    });
  }
  if (!telemetryMissing && baselineCents !== undefined) {
    chips.push({ label: "Baseline", value: formatCents(baselineCents, currency) });
  }
  if (!telemetryMissing && effSpike !== undefined) {
    chips.push({
      label: "Spike",
      value: formatRatioX100(effSpike),
      tone: effSpike >= spikeCrit ? "crit" : effSpike >= spikeWarn ? "warn" : "normal",
    });
  }
  if (!telemetryMissing && forecastCents !== undefined) {
    chips.push({ label: "Forecast", value: formatCents(forecastCents, currency) });
  }

  // Wi-Fi & LAN gateway link quality telemetry
  const wifiChecked = bool("wifi_checked");
  const wifiConnected = bool("connected");
  const rawRssi = num("rssi_dbm");
  const hasRssi = bool("has_rssi") === true || (rawRssi !== undefined && rawRssi < 0);
  const rssiWarn = neg("rssi_warn_dbm") ?? -75;
  const rssiCrit = neg("rssi_critical_dbm") ?? -85;
  const signalPct = nonNeg("signal_pct");
  const sigWarn = pos("signal_warn_pct") ?? 35;
  const sigCrit = pos("signal_critical_pct") ?? 20;
  const disconnectsCount = pos("disconnects_count");
  const discWarn = pos("disconnects_warn") ?? 3;
  const discCrit = pos("disconnects_critical") ?? 10;
  const gwChecked = bool("gateway_checked");
  const gwReachable = bool("gateway_reachable");
  const gwLossPct = nonNeg("gateway_loss_pct");
  const gwLossWarn = pos("gateway_loss_warn_pct") ?? 20;
  const gwLossCrit = pos("gateway_loss_critical_pct") ?? 50;
  const gwRttMs = nonNeg("gateway_rtt_ms");
  const gwRttWarn = pos("gateway_rtt_warn_ms") ?? 50;
  const gwRttCrit = pos("gateway_rtt_critical_ms") ?? 200;

  if (wifiChecked === true && wifiConnected === false) {
    chips.push({
      label: "Wi-Fi",
      value: "Disconnected",
      tone: gwChecked === true && gwReachable === false ? "crit" : "warn",
    });
  }
  if (hasRssi && rawRssi !== undefined) {
    chips.push({
      label: "RSSI",
      value: `${rawRssi} dBm`,
      tone: rawRssi <= rssiCrit ? "crit" : rawRssi <= rssiWarn ? "warn" : "normal",
    });
  }
  if (signalPct !== undefined) {
    const sigTone = signalPct <= sigCrit ? "crit" : signalPct <= sigWarn ? "warn" : "info";
    setBar({ label: "Wi-Fi Signal", pct: clampPct(signalPct), tone: sigTone });
    chips.push({
      label: "Signal",
      value: `${signalPct}%`,
      tone: sigTone === "info" ? "ok" : sigTone,
    });
  }
  if (disconnectsCount !== undefined) {
    chips.push({
      label: "Disconnects",
      value: String(disconnectsCount),
      tone: disconnectsCount >= discCrit ? "crit" : disconnectsCount >= discWarn ? "warn" : "normal",
    });
  }
  if (gwReachable !== undefined && gwChecked !== false) {
    chips.push({
      label: "Gateway",
      value: gwReachable ? "Reachable" : "Unreachable",
      tone: gwReachable ? "ok" : "crit",
    });
  }
  if (gwLossPct !== undefined) {
    const lossTone = gwLossPct >= gwLossCrit ? "crit" : gwLossPct >= gwLossWarn ? "warn" : "info";
    if (gwLossPct > 0) {
      setBar({ label: "Gateway Loss", pct: clampPct(gwLossPct), tone: lossTone });
    }
    chips.push({
      label: "Gateway Loss",
      value: `${gwLossPct}%`,
      tone: lossTone === "info" ? "normal" : lossTone,
    });
  }
  if (gwRttMs !== undefined) {
    chips.push({
      label: "Gateway RTT",
      value: formatMs(gwRttMs),
      tone: gwRttMs >= gwRttCrit ? "crit" : gwRttMs >= gwRttWarn ? "warn" : "normal",
    });
  }
  if (gwReachable === false && str("gateway_error")) {
    chips.push({ label: "Gateway Error", value: truncateText(str("gateway_error")!), tone: "crit" });
  }

  // Notification delivery health telemetry
  const notifChannel = str("channel");
  const notifHealthy = bool("healthy");
  const consecFailures = nonNeg("consecutive_failures");
  const lastError = str("last_error");
  const isNotificationHealth =
    (notifChannel !== undefined && (notifHealthy !== undefined || consecFailures !== undefined || lastError !== undefined)) ||
    (consecFailures !== undefined && (notifHealthy !== undefined || lastError !== undefined || consecFailures > 0));

  if (isNotificationHealth) {
    if (notifChannel) {
      chips.push({ label: "Channel", value: notifChannel, tone: "info" });
    }
    if (notifHealthy !== undefined) {
      chips.push({
        label: "Health",
        value: notifHealthy ? "Healthy" : "Failing",
        tone: notifHealthy ? "ok" : (consecFailures ?? 1) >= 3 ? "crit" : "warn",
      });
    }
    if (consecFailures !== undefined && (consecFailures > 0 || notifHealthy === false || notifChannel !== undefined)) {
      chips.push({
        label: "Consecutive Failures",
        value: String(consecFailures),
        tone: consecFailures >= 3 ? "crit" : consecFailures >= 1 ? "warn" : "ok",
      });
    }
    if (lastError) {
      chips.push({
        label: "Last Error",
        value: truncateText(lastError),
        tone: (consecFailures ?? 0) >= 3 ? "crit" : "warn",
      });
    }
  }

  const hasDomainMetrics = chips.length > 0 || bar !== undefined;
  if (str("status")) {
    chips.push({ label: "Status", value: str("status")! });
  }

  // Fallback: pick up to 6 informative primitive fields if no structured domain metrics matched
  if (!hasDomainMetrics) {
    for (const [k, v] of Object.entries(data)) {
      if (chips.length >= 6) break;
      if (k === "status") continue;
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
                        width: `${clampPct(bar().pct)}%`,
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
