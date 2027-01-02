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

function formatCompactCount(n: number): string {
  if (!Number.isFinite(n)) return "0";
  const abs = Math.abs(n);
  const sign = n < 0 ? "-" : "";
  if (abs >= 1_000_000_000) {
    return `${sign}${Number((abs / 1_000_000_000).toFixed(1))}B`;
  }
  if (abs >= 1_000_000) {
    return `${sign}${Number((abs / 1_000_000).toFixed(1))}M`;
  }
  if (abs >= 1_000) {
    return `${sign}${Number((abs / 1_000).toFixed(1))}K`;
  }
  return String(Math.round(n));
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

export function extractDomainMetrics(
  category: string,
  data: Record<string, unknown>,
  nowSecs = Math.floor(Date.now() / 1000),
): DomainMetrics {
  const chips: MetricChip[] = [];
  let bar: MetricBar | undefined;
  let matchedDomain = false;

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
  const resolveBudgetThresh = (k: string, fallback: number): number => {
    const v = num(k);
    return v !== undefined && v >= 0 ? v : fallback;
  };

  // Early domain detection predicates used to prevent generic pctFields / cloud_spend collisions
  const isTokenBurn =
    num("tokens_total") !== undefined ||
    num("tokens_baseline") !== undefined ||
    num("cost_cents") !== undefined ||
    num("cost_baseline_cents") !== undefined ||
    num("daily_tokens_warn") !== undefined ||
    num("daily_tokens_critical") !== undefined ||
    num("daily_cost_warn_cents") !== undefined ||
    num("daily_cost_critical_cents") !== undefined;
  const isAiQuota =
    num("http_429_count") !== undefined ||
    num("quota_used_pct") !== undefined ||
    bool("exhausted") !== undefined ||
    num("warn_429_count") !== undefined ||
    num("critical_429_count") !== undefined ||
    num("quota_warn_pct") !== undefined ||
    num("quota_critical_pct") !== undefined ||
    (str("model") !== undefined &&
      bool("health_passed") === undefined &&
      num("percentage_used") === undefined &&
      num("available_spare") === undefined &&
      (str("provider") !== undefined || num("remaining_pct") !== undefined || str("reset_at") !== undefined));
  const isStaticExpiry =
    bool("has_usage") !== undefined ||
    bool("has_expiry") !== undefined ||
    str("item_kind") !== undefined;
  const isCloudBudget =
    !isAiQuota &&
    !isTokenBurn &&
    !isStaticExpiry &&
    (num("spend_cents") !== undefined ||
      num("budget_cents") !== undefined ||
      num("noncurrent_gb") !== undefined ||
      num("noncurrent_pct") !== undefined ||
      num("noncurrent_warn_pct") !== undefined ||
      num("noncurrent_critical_pct") !== undefined ||
      (str("resource") !== undefined && (num("used") !== undefined || num("limit") !== undefined || num("used_pct") !== undefined)) ||
      (num("limit") !== undefined && num("used") !== undefined && str("provider") !== undefined));
  const isBackupStatus =
    num("last_success_ts") !== undefined ||
    num("snapshot_count") !== undefined ||
    str("snapshot_id") !== undefined ||
    bool("integrity_tracked") !== undefined ||
    bool("integrity_has_result") !== undefined ||
    bool("integrity_ok") !== undefined ||
    num("integrity_checked_ts") !== undefined;
  const isConfigSync =
    typeof data.checkout_path === "string" ||
    typeof data.commit_sha === "string" ||
    bool("dirty") !== undefined ||
    bool("check_dirty") !== undefined ||
    bool("align_across_hosts") !== undefined;
  const isStoragePool =
    !isBackupStatus &&
    !isCloudBudget &&
    !isConfigSync &&
    (num("quota_bytes") !== undefined ||
      num("free_bytes") !== undefined ||
      num("free_warn_gib") !== undefined ||
      num("free_critical_gib") !== undefined ||
      (num("used_bytes") !== undefined && (num("used_pct") !== undefined || str("backend") !== undefined)) ||
      (str("backend") !== undefined &&
        (bool("freshness_tracked") !== undefined || num("last_sync_ts") !== undefined || str("last_sync_at") !== undefined)));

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
    if (k === "quota_used_pct" && isAiQuota) continue;
    if (k === "used_pct" && (isCloudBudget || isStoragePool)) continue;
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
  const cycleCount = nonNeg("cycle_count");
  if (cycleCount !== undefined) chips.push({ label: "Cycles", value: String(cycleCount) });
  const tempC = nonNeg("temp_c");
  if (tempC !== undefined) {
    const isSmartTemp =
      bool("health_passed") !== undefined ||
      num("percentage_used") !== undefined ||
      num("available_spare") !== undefined ||
      num("smart_temp_warn_c") !== undefined ||
      num("smart_temp_critical_c") !== undefined;
    const tempWarn = pos("smart_temp_warn_c") ?? (isSmartTemp ? 70 : 85);
    const tempCrit = pos("smart_temp_critical_c") ?? (isSmartTemp ? 80 : 95);
    chips.push({ label: "Temp", value: `${tempC}°C`, tone: tempC >= tempCrit ? "crit" : tempC >= tempWarn ? "warn" : "normal" });
  }
  const freeGib = nonNeg("free_gib");
  if (freeGib !== undefined) chips.push({ label: "Free", value: `${freeGib} GiB` });
  const sizeBytes = nonNeg("size_bytes");
  if (sizeBytes !== undefined) chips.push({ label: "Size", value: formatBytes(sizeBytes) });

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
  const latencyMs = nonNeg("latency_ms");
  if (latencyMs !== undefined) chips.push({ label: "Latency", value: formatMs(latencyMs) });
  const ageSecs = nonNeg("age_secs");
  if (ageSecs !== undefined) chips.push({ label: "Age", value: formatDuration(ageSecs), tone: category === "stale" ? "warn" : "normal" });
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
  if (!telemetryMissing && !isTokenBurn && effSpike !== undefined) {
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

  // Kernel health, reboot-required, panic burst, and kernel error burst telemetry
  const runningKernel = str("running_kernel");
  const installedKernel = str("installed_kernel");
  const kernelMismatch = bool("kernel_mismatch");
  const rebootRequired = bool("reboot_required");
  const rebootReason = str("reboot_reason");
  const rebootPackages = Array.isArray(data.reboot_packages)
    ? data.reboot_packages.filter((x): x is string => typeof x === "string" && x.trim().length > 0).map((x) => x.trim())
    : [];
  const panicCount = nonNeg("panic_count");
  const panicBurstDelta = nonNeg("panic_burst_delta");
  const panicBurstSummary = str("panic_burst_summary");
  const errorBurstDelta = nonNeg("error_burst_delta");
  const errorLogSource = str("error_log_source");
  const errorBurstSummary = str("error_burst_summary");
  const isKernelHealth =
    runningKernel !== undefined ||
    installedKernel !== undefined ||
    kernelMismatch !== undefined ||
    rebootRequired !== undefined ||
    num("panic_burst_delta") !== undefined ||
    num("panic_count") !== undefined ||
    num("error_burst_delta") !== undefined ||
    errorLogSource !== undefined;

  if (isKernelHealth) {
    matchedDomain = true;
    const rawPanicWarn = num("panic_burst_warn");
    const rawPanicCrit = num("panic_burst_critical");
    const panicWarn =
      rawPanicWarn !== undefined && rawPanicWarn >= 0
        ? rawPanicWarn
        : rawPanicCrit !== undefined && rawPanicCrit >= 0
          ? 0
          : 1;
    const panicCrit =
      rawPanicCrit !== undefined && rawPanicCrit >= 0
        ? rawPanicCrit
        : rawPanicWarn !== undefined && rawPanicWarn >= 0
          ? 0
          : 3;
    const rawErrWarn = num("error_burst_warn");
    const rawErrCrit = num("error_burst_critical");
    const errWarn = rawErrWarn !== undefined && rawErrWarn >= 0 ? rawErrWarn : 5;
    const errCrit = rawErrCrit !== undefined && rawErrCrit >= 0 ? rawErrCrit : 20;

    if (kernelMismatch === true || (runningKernel !== undefined && installedKernel !== undefined && runningKernel !== installedKernel)) {
      const mismatchVal =
        runningKernel && installedKernel
          ? `${runningKernel} -> ${installedKernel}`
          : runningKernel || installedKernel || "Detected";
      chips.push({ label: "Kernel Mismatch", value: truncateText(mismatchVal, 64), tone: "warn" });
    } else if (runningKernel) {
      chips.push({ label: "Kernel", value: truncateText(runningKernel, 48) });
    }
    if (rebootRequired === true) {
      chips.push({ label: "Reboot", value: "Required", tone: "warn" });
    }
    if (rebootPackages.length > 0) {
      chips.push({
        label: "Reboot Packages",
        value: `${rebootPackages.length} (${truncateText(rebootPackages.join(", "), 44)})`,
        tone: "warn",
      });
    }
    if (rebootReason) {
      chips.push({ label: "Reboot Reason", value: truncateText(rebootReason), tone: "warn" });
    }
    if (panicBurstDelta !== undefined && panicBurstDelta > 0) {
      const pTone = panicCrit > 0 && panicBurstDelta >= panicCrit ? "crit" : panicWarn > 0 && panicBurstDelta >= panicWarn ? "warn" : "normal";
      chips.push({ label: "Panic Burst", value: `+${panicBurstDelta}`, tone: pTone });
    }
    if (panicCount !== undefined && (panicCount > 0 || (panicBurstDelta !== undefined && panicBurstDelta > 0))) {
      const pcTone =
        panicBurstDelta !== undefined && panicBurstDelta > 0
          ? panicCrit > 0 && panicBurstDelta >= panicCrit
            ? "crit"
            : "warn"
          : "normal";
      chips.push({ label: "Panics", value: String(panicCount), tone: pcTone });
    }
    if (panicBurstSummary) {
      chips.push({
        label: "Panic Summary",
        value: truncateText(panicBurstSummary),
        tone: panicBurstDelta !== undefined && panicCrit > 0 && panicBurstDelta >= panicCrit ? "crit" : "warn",
      });
    }
    if (errorBurstDelta !== undefined && errorBurstDelta > 0) {
      const eTone = errCrit > 0 && errorBurstDelta >= errCrit ? "crit" : errWarn > 0 && errorBurstDelta >= errWarn ? "warn" : "normal";
      chips.push({ label: "Error Burst", value: `+${errorBurstDelta}`, tone: eTone });
    }
    if (errorLogSource && ((errorBurstDelta !== undefined && errorBurstDelta > 0) || (panicBurstDelta !== undefined && panicBurstDelta > 0))) {
      chips.push({ label: "Log Source", value: errorLogSource, tone: "info" });
    }
    if (errorBurstSummary && errorBurstDelta !== undefined && errorBurstDelta > 0) {
      chips.push({
        label: "Error Summary",
        value: truncateText(errorBurstSummary),
        tone: errCrit > 0 && errorBurstDelta >= errCrit ? "crit" : "warn",
      });
    }
  }

  // macOS security & TCC posture telemetry
  const fvChecked = bool("filevault_checked");
  const fwChecked = bool("firewall_checked");
  const stealthChecked = bool("firewall_stealth_checked");
  const xpChecked = bool("xprotect_checked");
  const rawTccFailed = nonNeg("tcc_failed_count");
  const tccChecks = Array.isArray(data.tcc_checks) ? data.tcc_checks : undefined;
  const isMacosSecurity =
    fvChecked !== undefined ||
    fwChecked !== undefined ||
    stealthChecked !== undefined ||
    xpChecked !== undefined ||
    num("tcc_failed_count") !== undefined ||
    tccChecks !== undefined;

  if (isMacosSecurity) {
    matchedDomain = true;
    if (fvChecked === true) {
      const fvEnabled = bool("filevault_enabled");
      const fvStatus = str("filevault_status")?.toLowerCase();
      const fvVal =
        fvStatus === "encrypting"
          ? "Encrypting"
          : fvStatus === "decrypting"
            ? "Decrypting"
            : fvStatus === "unknown"
              ? "Unknown"
              : fvEnabled === true
                ? "On"
                : fvEnabled === false
                  ? "Off"
                  : str("filevault_status") || "Unknown";
      const fvTone =
        fvEnabled === true
          ? "ok"
          : fvStatus === "off" || fvStatus === "decrypting"
            ? "crit"
            : "warn";
      chips.push({ label: "FileVault", value: fvVal, tone: fvTone });
    }
    if (fwChecked === true) {
      const fwEnabled = bool("firewall_enabled");
      const fwStatus = str("firewall_status")?.toLowerCase();
      const fwVal =
        fwStatus === "block_all"
          ? "Block All"
          : fwStatus === "unknown"
            ? "Unknown"
            : fwEnabled === true
              ? "Enabled"
              : fwEnabled === false
                ? "Disabled"
                : str("firewall_status") || "Unknown";
      const fwTone =
        fwEnabled === true
          ? "ok"
          : fwStatus === "disabled" || !fwStatus
            ? "crit"
            : "warn";
      chips.push({ label: "Firewall", value: fwVal, tone: fwTone });
    }
    if (stealthChecked === true) {
      const stealthEnabled = bool("firewall_stealth_enabled");
      if (stealthEnabled !== undefined) {
        chips.push({
          label: "Stealth",
          value: stealthEnabled ? "Enabled" : "Disabled",
          tone: stealthEnabled ? "ok" : "normal",
        });
      }
    }
    if (xpChecked === true) {
      const xpVer = str("xprotect_version");
      const mrtVer = str("mrt_version");
      const xpTs = pos("xprotect_updated_at") ?? 0;
      const mrtTs = pos("mrt_updated_at") ?? 0;
      const latestTs = Math.max(xpTs, mrtTs);
      const warnDays = pos("xprotect_max_age_days") ?? 30;
      const critDays = Math.max(60, warnDays);

      if (!xpVer && !mrtVer && latestTs <= 0) {
        chips.push({ label: "XProtect", value: "Missing", tone: "warn" });
      } else {
        if (xpVer) {
          chips.push({ label: "XProtect", value: xpVer, tone: "info" });
        } else if (mrtVer) {
          chips.push({ label: "MRT", value: mrtVer, tone: "info" });
        }
        if (latestTs > 0 && nowSecs > latestTs) {
          const ageSecs = nowSecs - latestTs;
          const ageDays = Math.floor(ageSecs / 86400);
          const ageTone = ageDays >= critDays ? "crit" : ageDays >= warnDays ? "warn" : "ok";
          chips.push({
            label: "XProtect Age",
            value: ageDays >= 1 ? `${ageDays}d` : formatDuration(ageSecs),
            tone: ageTone,
          });
        }
      }
    }
    if (rawTccFailed !== undefined || (tccChecks && tccChecks.length > 0)) {
      const failedItems = (tccChecks ?? []).filter(
        (item): item is Record<string, unknown> =>
          typeof item === "object" && item !== null && (item as Record<string, unknown>).granted === false,
      );
      const failedCount = rawTccFailed !== undefined ? rawTccFailed : failedItems.length;
      const hasCritTcc = failedItems.some(
        (item) => typeof item.severity === "string" && item.severity.toLowerCase() === "critical",
      );
      if (failedCount > 0) {
        const tccTone = hasCritTcc ? "crit" : "warn";
        const total = tccChecks?.length ?? 0;
        chips.push({
          label: "TCC Failed",
          value: total > 0 ? `${failedCount}/${total}` : String(failedCount),
          tone: tccTone,
        });
        const failedNames = failedItems
          .map((item) => (typeof item.name === "string" ? item.name.trim() : ""))
          .filter((n) => n.length > 0);
        if (failedNames.length > 0) {
          chips.push({ label: "TCC Hooks", value: truncateText(failedNames.join(", "), 56), tone: tccTone });
        }
      } else if (tccChecks && tccChecks.length > 0) {
        chips.push({ label: "TCC Checks", value: `${tccChecks.length}/${tccChecks.length} ok`, tone: "ok" });
      }
    }
  }

  // SSD / NVMe SMART health telemetry
  const smartHealthPassed = bool("health_passed");
  const smartCritWarning = nonNeg("critical_warning");
  const smartPctUsed = nonNeg("percentage_used");
  const smartAvailSpare = nonNeg("available_spare");
  const smartSpareThresh = pos("available_spare_threshold");
  const smartMediaErrors = nonNeg("media_errors");
  const smartUnsafeDelta = nonNeg("unsafe_shutdowns_delta");
  const isDiskSmart =
    smartHealthPassed !== undefined ||
    num("percentage_used") !== undefined ||
    num("available_spare") !== undefined ||
    num("media_errors") !== undefined ||
    num("unsafe_shutdowns_delta") !== undefined ||
    num("critical_warning") !== undefined;

  if (isDiskSmart) {
    matchedDomain = true;
    const wearWarn = pos("smart_wear_warn_pct") ?? 80;
    const wearCrit = pos("smart_wear_critical_pct") ?? 95;
    const spareWarn = pos("smart_spare_warn_pct") ?? 20;
    const spareCrit = pos("smart_spare_critical_pct") ?? 10;
    const usWarn = pos("smart_unsafe_shutdowns_warn") ?? 1;
    const usCrit = pos("smart_unsafe_shutdowns_critical") ?? 5;

    if (smartHealthPassed !== undefined) {
      chips.push({
        label: "SMART Health",
        value: smartHealthPassed ? "Passed" : "Failed",
        tone: smartHealthPassed ? "ok" : "crit",
      });
    }
    if (smartCritWarning !== undefined && smartCritWarning > 0) {
      chips.push({ label: "Critical Warning", value: String(smartCritWarning), tone: "crit" });
    }
    if (smartPctUsed !== undefined) {
      const wearTone = smartPctUsed >= wearCrit ? "crit" : smartPctUsed >= wearWarn ? "warn" : "info";
      setBar({ label: "SSD Wear", pct: clampPct(smartPctUsed), tone: wearTone });
      chips.push({
        label: "Wear",
        value: `${smartPctUsed}%`,
        tone: wearTone === "info" ? "normal" : wearTone,
      });
    }
    if (smartAvailSpare !== undefined) {
      const isCrit = (smartSpareThresh !== undefined && smartAvailSpare <= smartSpareThresh) || smartAvailSpare <= spareCrit;
      const isWarn = !isCrit && smartAvailSpare <= spareWarn;
      chips.push({
        label: "Available Spare",
        value: `${smartAvailSpare}%`,
        tone: isCrit ? "crit" : isWarn ? "warn" : "ok",
      });
    }
    if (smartMediaErrors !== undefined && (smartMediaErrors > 0 || smartHealthPassed === false)) {
      chips.push({
        label: "Media Errors",
        value: String(smartMediaErrors),
        tone: smartMediaErrors > 0 ? "crit" : "normal",
      });
    }
    if (smartUnsafeDelta !== undefined && smartUnsafeDelta > 0) {
      chips.push({
        label: "Unsafe Shutdowns",
        value: `+${smartUnsafeDelta}`,
        tone: smartUnsafeDelta >= usCrit ? "crit" : smartUnsafeDelta >= usWarn ? "warn" : "normal",
      });
    }
  }

  // Btrfs integrity & Snapper snapshot telemetry
  const btrfsWriteErrs = nonNeg("write_io_errs") ?? 0;
  const btrfsReadErrs = nonNeg("read_io_errs") ?? 0;
  const btrfsFlushErrs = nonNeg("flush_io_errs") ?? 0;
  const btrfsCorrErrs = nonNeg("corruption_errs") ?? 0;
  const btrfsGenErrs = nonNeg("generation_errs") ?? 0;
  const rawBtrfsTotal = nonNeg("total_errs");
  const snapperCount = nonNeg("snapper_snapshots");
  const snapperUsedMib = nonNeg("snapper_used_mib");
  const isBtrfsHealth =
    num("total_errs") !== undefined ||
    num("corruption_errs") !== undefined ||
    num("write_io_errs") !== undefined ||
    num("read_io_errs") !== undefined ||
    num("flush_io_errs") !== undefined ||
    num("generation_errs") !== undefined ||
    num("snapper_snapshots") !== undefined ||
    num("snapper_used_mib") !== undefined;

  if (isBtrfsHealth) {
    matchedDomain = true;
    const sumErrs = btrfsWriteErrs + btrfsReadErrs + btrfsFlushErrs + btrfsCorrErrs + btrfsGenErrs;
    const effTotalErrs =
      rawBtrfsTotal !== undefined && rawBtrfsTotal > 0 ? rawBtrfsTotal : sumErrs > 0 ? sumErrs : rawBtrfsTotal;
    const snapCntWarn = pos("snapper_warn_count") ?? 50;
    const snapCntCrit = pos("snapper_critical_count") ?? 100;
    const snapGibWarn = pos("snapper_warn_gib") ?? 50;
    const snapGibCrit = pos("snapper_critical_gib") ?? 100;

    if (effTotalErrs !== undefined && (effTotalErrs > 0 || (snapperCount === undefined && snapperUsedMib === undefined))) {
      const errTone = btrfsCorrErrs > 0 || btrfsGenErrs > 0 || effTotalErrs >= 5 ? "crit" : effTotalErrs > 0 ? "warn" : "ok";
      chips.push({ label: "Btrfs Errors", value: String(effTotalErrs), tone: errTone });
    }
    if (btrfsCorrErrs > 0) {
      chips.push({ label: "Corruption Errors", value: String(btrfsCorrErrs), tone: "crit" });
    }
    if (btrfsGenErrs > 0) {
      chips.push({ label: "Generation Errors", value: String(btrfsGenErrs), tone: "crit" });
    }
    const btrfsIoErrs = btrfsWriteErrs + btrfsReadErrs + btrfsFlushErrs;
    if (btrfsIoErrs > 0) {
      chips.push({ label: "I/O Errors", value: String(btrfsIoErrs), tone: btrfsIoErrs >= 5 ? "crit" : "warn" });
    }
    if (snapperCount !== undefined) {
      const cntTone = snapperCount >= snapCntCrit ? "crit" : snapperCount >= snapCntWarn ? "warn" : "normal";
      chips.push({ label: "Snapshots", value: String(snapperCount), tone: cntTone });
    }
    if (snapperUsedMib !== undefined) {
      const usedTone =
        snapperUsedMib >= snapGibCrit * 1024 ? "crit" : snapperUsedMib >= snapGibWarn * 1024 ? "warn" : "normal";
      chips.push({ label: "Snapper Used", value: formatBytes(snapperUsedMib * 1024 * 1024), tone: usedTone });
    }
  }

  // Clock / NTP sync drift telemetry
  const ntpSynced = bool("synchronized");
  const ntpActive = bool("ntp_active");
  const rawOffsetMs = num("offset_ms");
  const hasOffset = bool("has_offset");
  const ntpStratum = nonNeg("stratum");
  const isClockSync =
    ntpSynced !== undefined ||
    ntpActive !== undefined ||
    rawOffsetMs !== undefined ||
    num("stratum") !== undefined;

  if (isClockSync) {
    matchedDomain = true;
    const warnOffsetMs = pos("warn_offset_ms") ?? 100;
    const critOffsetMs = pos("critical_offset_ms") ?? 1000;

    if (ntpSynced !== undefined) {
      chips.push({
        label: "NTP Sync",
        value: ntpSynced ? "Synced" : "Unsynced",
        tone: ntpSynced ? "ok" : "warn",
      });
    }
    if (ntpActive === false) {
      chips.push({ label: "NTP Service", value: "Inactive", tone: "warn" });
    }
    if (rawOffsetMs !== undefined && (hasOffset === true || (hasOffset === undefined && rawOffsetMs !== -1))) {
      const absMs = Math.abs(rawOffsetMs);
      const offsetTone = absMs >= critOffsetMs ? "crit" : absMs >= warnOffsetMs ? "warn" : "normal";
      const offsetVal = rawOffsetMs > 0 ? `+${formatMs(rawOffsetMs)}` : formatMs(rawOffsetMs);
      chips.push({ label: "Clock Offset", value: offsetVal, tone: offsetTone });
    }
    if (ntpStratum !== undefined) {
      chips.push({
        label: "Stratum",
        value: String(ntpStratum),
        tone: ntpStratum === 0 || ntpStratum >= 16 ? "warn" : "normal",
      });
    }
    if (str("reference")) {
      chips.push({ label: "Reference", value: truncateText(str("reference")!, 40) });
    }
    if (str("source")) {
      chips.push({ label: "Source", value: str("source")!, tone: "info" });
    }
  }

  // PostgreSQL read-only health telemetry
  const pgReady = bool("ready");
  const pgTotalConns = nonNeg("total_connections");
  const pgActiveConns = nonNeg("active_connections");
  const pgMaxConns = pos("max_connections");
  const rawPgConnPct = nonNeg("connections_used_pct");
  const rawPgDeadPct = nonNeg("dead_tuple_pct");
  const pgAutovacLag = nonNeg("autovacuum_lag_secs");
  const pgDrillChecked = bool("restore_drill_checked");
  const pgDrillOk = bool("restore_drill_ok");
  const rawPgDrillAge = nonNeg("restore_drill_age_secs");
  const isPostgresHealth =
    num("connections_used_pct") !== undefined ||
    num("dead_tuple_pct") !== undefined ||
    num("autovacuum_lag_secs") !== undefined ||
    pgDrillChecked !== undefined ||
    pgDrillOk !== undefined ||
    num("restore_drill_age_secs") !== undefined ||
    (pgReady !== undefined &&
      (category === "database" ||
        num("max_connections") !== undefined ||
        num("total_connections") !== undefined ||
        str("pg_version") !== undefined ||
        str("database") !== undefined ||
        str("ready_detail") !== undefined));

  if (isPostgresHealth) {
    matchedDomain = true;
    const connWarn = pos("conn_warn_pct") ?? 80;
    const connCrit = pos("conn_critical_pct") ?? 95;
    const deadWarn = pos("dead_tuple_warn_pct") ?? 20;
    const deadCrit = pos("dead_tuple_critical_pct") ?? 40;
    const autovacWarn = pos("autovacuum_max_age_secs") ?? 86400;
    const autovacCrit =
      pos("autovacuum_critical_age_secs") ??
      (pos("autovacuum_max_age_secs") !== undefined ? pos("autovacuum_max_age_secs")! * 3 : 259200);
    const drillWarn = pos("restore_drill_max_age_secs") ?? 2592000;
    const drillCrit =
      pos("restore_drill_critical_age_secs") ??
      (pos("restore_drill_max_age_secs") !== undefined ? pos("restore_drill_max_age_secs")! * 2 : 5184000);

    if (pgReady !== undefined) {
      chips.push({
        label: "Ready",
        value: pgReady ? "Ready" : "Unavailable",
        tone: pgReady ? "ok" : "crit",
      });
    }
    if (str("error")) {
      chips.push({ label: "Error", value: truncateText(str("error")!), tone: "crit" });
    } else if (pgReady === false && str("ready_detail")) {
      chips.push({ label: "Detail", value: truncateText(str("ready_detail")!), tone: "crit" });
    }

    const usedConns =
      pgTotalConns !== undefined && pgTotalConns > 0
        ? pgTotalConns
        : pgActiveConns !== undefined
          ? pgActiveConns
          : pgTotalConns;
    const effConnPct =
      rawPgConnPct !== undefined
        ? clampPct(rawPgConnPct)
        : pgMaxConns !== undefined && usedConns !== undefined
          ? clampPct(Math.floor((usedConns * 100) / pgMaxConns))
          : undefined;

    if (effConnPct !== undefined) {
      const connTone = effConnPct >= connCrit ? "crit" : effConnPct >= connWarn ? "warn" : "info";
      setBar({ label: "Connections", pct: effConnPct, tone: connTone });
      const connVal =
        pgMaxConns !== undefined && usedConns !== undefined
          ? `${usedConns}/${pgMaxConns} (${effConnPct}%)`
          : `${effConnPct}%`;
      chips.push({
        label: "Connections",
        value: connVal,
        tone: connTone === "info" ? "normal" : connTone,
      });
      if (pgActiveConns !== undefined && pgMaxConns !== undefined) {
        chips.push({ label: "Active Conns", value: String(pgActiveConns) });
      }
    }

    const pgDeadTuples = nonNeg("dead_tuples");
    const pgLiveTuples = nonNeg("live_tuples");
    const effDeadPct =
      rawPgDeadPct !== undefined
        ? clampPct(rawPgDeadPct)
        : pgDeadTuples !== undefined && pgDeadTuples > 0 && pgLiveTuples !== undefined && pgLiveTuples + pgDeadTuples > 0
          ? clampPct(Math.floor((pgDeadTuples * 100) / (pgLiveTuples + pgDeadTuples)))
          : undefined;
    if (effDeadPct !== undefined) {
      const deadTone = effDeadPct >= deadCrit ? "crit" : effDeadPct >= deadWarn ? "warn" : "normal";
      const worstTbl = str("worst_dead_tuple_table");
      chips.push({
        label: "Dead Tuples",
        value: worstTbl ? `${effDeadPct}% (${truncateText(worstTbl, 32)})` : `${effDeadPct}%`,
        tone: deadTone,
      });
    }

    if (pgAutovacLag !== undefined) {
      const vacTone = pgAutovacLag >= autovacCrit ? "crit" : pgAutovacLag > autovacWarn ? "warn" : "normal";
      chips.push({ label: "Autovacuum Lag", value: formatDuration(pgAutovacLag), tone: vacTone });
    }

    const pgDrillTs = pos("restore_drill_ts");
    const pgDrillErr = str("restore_drill_error");
    const showDrill =
      pgDrillChecked === true ||
      (pgDrillChecked === undefined &&
        (pgDrillOk !== undefined || rawPgDrillAge !== undefined || pgDrillTs !== undefined || pgDrillErr !== undefined));
    if (showDrill) {
      if (pgDrillOk === false || pgDrillErr) {
        chips.push({ label: "Restore Drill", value: "Failed", tone: "crit" });
        if (pgDrillErr) {
          chips.push({ label: "Drill Error", value: truncateText(pgDrillErr), tone: "crit" });
        }
      } else if (pgDrillOk === true) {
        chips.push({ label: "Restore Drill", value: "OK", tone: "ok" });
      }
      const effDrillAge =
        rawPgDrillAge !== undefined
          ? rawPgDrillAge
          : pgDrillTs !== undefined && nowSecs > pgDrillTs
            ? nowSecs - pgDrillTs
            : undefined;
      if (effDrillAge !== undefined) {
        const ageTone = effDrillAge >= drillCrit ? "crit" : effDrillAge > drillWarn ? "warn" : "normal";
        chips.push({ label: "Restore Drill Age", value: formatDuration(effDrillAge), tone: ageTone });
      }
    }

    const pgSizeMb = pos("db_size_mb") ?? (pos("db_size_bytes") !== undefined ? Math.floor(pos("db_size_bytes")! / 1_048_576) : undefined);
    if (pgSizeMb !== undefined) {
      const sizeWarn = pos("db_size_warn_mb");
      const sizeCrit = pos("db_size_critical_mb");
      const sizeTone =
        sizeCrit !== undefined && pgSizeMb >= sizeCrit
          ? "crit"
          : sizeWarn !== undefined && pgSizeMb >= sizeWarn
            ? "warn"
            : "normal";
      chips.push({ label: "DB Size", value: formatBytes(pgSizeMb * 1024 * 1024), tone: sizeTone });
    }
  }

  // Host security logs telemetry (sshd, vault, CI guard, hub auth)
  const isSecurityLogs =
    num("sshd_anomalies") !== undefined ||
    num("vault_auth_total") !== undefined ||
    num("ci_guard_refusals") !== undefined ||
    num("hub_auth_total") !== undefined ||
    num("total_security_events") !== undefined ||
    num("suppressed_noise_total") !== undefined;

  if (isSecurityLogs) {
    matchedDomain = true;
    const sshdAnom = nonNeg("sshd_anomalies");
    const sshdBreakin = nonNeg("sshd_breakin_warnings") ?? 0;
    const sshdFatal = nonNeg("sshd_fatal_errors") ?? 0;
    const sshdPwAccept = nonNeg("sshd_password_accepts") ?? 0;
    const vault401 = nonNeg("vault_auth_denials_401");
    const vault403 = nonNeg("vault_auth_denials_403");
    const vaultTotal =
      nonNeg("vault_auth_total") ??
      (vault401 !== undefined || vault403 !== undefined ? (vault401 ?? 0) + (vault403 ?? 0) : undefined);
    const ciGuardRefusals = nonNeg("ci_guard_refusals");
    const hub401 = nonNeg("hub_auth_errors_401");
    const hub403 = nonNeg("hub_auth_errors_403");
    const hubTotal =
      nonNeg("hub_auth_total") ??
      (hub401 !== undefined || hub403 !== undefined ? (hub401 ?? 0) + (hub403 ?? 0) : undefined);
    const totalSecEvents = nonNeg("total_security_events");
    const suppressedNoise = nonNeg("suppressed_noise_total");

    let anyCrit = false;
    let anyWarn = false;

    if ((sshdAnom !== undefined && sshdAnom > 0) || sshdBreakin > 0 || sshdFatal > 0 || sshdPwAccept > 0) {
      const count = sshdAnom ?? 0;
      const tone =
        sshdBreakin > 0 || sshdFatal > 0 || count >= 25
          ? "crit"
          : sshdPwAccept > 0 || count >= 5
            ? "warn"
            : "normal";
      if (tone === "crit") anyCrit = true;
      else if (tone === "warn") anyWarn = true;
      chips.push({ label: "sshd Anomalies", value: String(count), tone });
    }
    if (vaultTotal !== undefined && vaultTotal > 0) {
      const tone = vaultTotal >= 10 ? "crit" : "warn";
      if (tone === "crit") anyCrit = true;
      else anyWarn = true;
      chips.push({ label: "Vault Auth Denials", value: String(vaultTotal), tone });
    }
    if (ciGuardRefusals !== undefined && ciGuardRefusals > 0) {
      const tone = ciGuardRefusals >= 10 ? "crit" : "warn";
      if (tone === "crit") anyCrit = true;
      else anyWarn = true;
      chips.push({ label: "CI Guard Refusals", value: String(ciGuardRefusals), tone });
    }
    if (hubTotal !== undefined && hubTotal > 0) {
      const tone = hubTotal >= 20 ? "crit" : hubTotal >= 3 ? "warn" : "normal";
      if (tone === "crit") anyCrit = true;
      else if (tone === "warn") anyWarn = true;
      chips.push({ label: "Hub Auth Errors", value: String(hubTotal), tone });
    }
    if (totalSecEvents !== undefined) {
      const tone = totalSecEvents === 0 ? "ok" : anyCrit ? "crit" : anyWarn ? "warn" : "normal";
      chips.push({ label: "Security Events", value: String(totalSecEvents), tone });
    }
    if (suppressedNoise !== undefined && suppressedNoise > 0) {
      chips.push({ label: "Suppressed Noise", value: String(suppressedNoise), tone: "info" });
    }
  }

  // Firewall drop deltas & UFW status telemetry
  const ufwChecked = bool("ufw_checked");
  const ufwActive = bool("ufw_active");
  const isFirewallDrops =
    ufwChecked !== undefined ||
    ufwActive !== undefined ||
    num("unexpected_drop_delta_total") !== undefined ||
    num("nft_unexpected_drop_delta") !== undefined ||
    num("ufw_unexpected_drop_delta") !== undefined;

  if (isFirewallDrops) {
    matchedDomain = true;
    const fwBackend = str("backend");
    const nftDropDelta = nonNeg("nft_unexpected_drop_delta");
    const ufwDropDelta = nonNeg("ufw_unexpected_drop_delta");
    const rawDropTotal = nonNeg("unexpected_drop_delta_total");
    const effDropTotal =
      rawDropTotal !== undefined
        ? rawDropTotal
        : nftDropDelta !== undefined || ufwDropDelta !== undefined
          ? (nftDropDelta ?? 0) + (ufwDropDelta ?? 0)
          : undefined;
    const fwNoise = pos("ufw_scanner_noise_suppressed");

    if (fwBackend) {
      chips.push({ label: "Backend", value: fwBackend, tone: "info" });
    }
    if (ufwChecked === true && ufwActive !== undefined) {
      chips.push({
        label: "UFW",
        value: ufwActive ? "Active" : "Inactive",
        tone: ufwActive ? "ok" : "crit",
      });
    }
    if (effDropTotal !== undefined && (effDropTotal > 0 || !(ufwChecked === true && ufwActive === false))) {
      const dropTone = effDropTotal >= 100 ? "crit" : effDropTotal >= 10 ? "warn" : effDropTotal === 0 ? "ok" : "normal";
      chips.push({
        label: "Unexpected Drops",
        value: effDropTotal > 0 ? `+${effDropTotal}` : "0",
        tone: dropTone,
      });
    }
    if (nftDropDelta !== undefined && nftDropDelta > 0) {
      chips.push({
        label: "nft Drops",
        value: `+${nftDropDelta}`,
        tone: nftDropDelta >= 100 ? "crit" : nftDropDelta >= 10 ? "warn" : "normal",
      });
    }
    if (ufwDropDelta !== undefined && ufwDropDelta > 0) {
      chips.push({
        label: "UFW Drops",
        value: `+${ufwDropDelta}`,
        tone: ufwDropDelta >= 100 ? "crit" : ufwDropDelta >= 10 ? "warn" : "normal",
      });
    }
    if (fwNoise !== undefined) {
      chips.push({ label: "Suppressed Noise", value: String(fwNoise), tone: "info" });
    }
  }

  // CI quota headroom telemetry
  const isCiQuota =
    !isAiQuota &&
    (num("total_quota") !== undefined ||
      num("remaining") !== undefined ||
      num("paid_used") !== undefined ||
      num("remaining_warn_pct") !== undefined ||
      num("remaining_critical_pct") !== undefined ||
      num("remaining_warn_floor") !== undefined ||
      num("remaining_critical_floor") !== undefined ||
      (num("remaining_pct") !== undefined && (str("unit") !== undefined || str("period") !== undefined || str("account") !== undefined)));

  if (isCiQuota) {
    matchedDomain = true;
    const ciProvider = str("provider");
    const ciPeriod = str("period");
    const ciUnit = str("unit");

    if (!telemetryMissing) {
      const totalQuota = pos("total_quota");
      const ciUsed = nonNeg("used");
      const rawRem = nonNeg("remaining");
      const rawRemPct = nonNeg("remaining_pct");
      const paidUsed = pos("paid_used");

      const effRem =
        rawRem !== undefined
          ? rawRem
          : totalQuota !== undefined && ciUsed !== undefined
            ? Math.max(0, totalQuota - ciUsed)
            : undefined;
      const effRemPct =
        rawRemPct !== undefined
          ? clampPct(rawRemPct)
          : totalQuota !== undefined && effRem !== undefined
            ? clampPct(Math.floor((effRem * 100) / totalQuota))
            : undefined;

      const rawRemWarnPct = num("remaining_warn_pct");
      const rawRemCritPct = num("remaining_critical_pct");
      const remWarnPct = rawRemWarnPct !== undefined && rawRemWarnPct >= 0 ? rawRemWarnPct : 20;
      const remCritPct = rawRemCritPct !== undefined && rawRemCritPct >= 0 ? rawRemCritPct : 10;
      const remFloorWarn = pos("remaining_warn_floor") ?? 0;
      const remFloorCrit = pos("remaining_critical_floor") ?? 0;

      const ciExhausted = effRem === 0 && (totalQuota !== undefined || (ciUsed !== undefined && ciUsed > 0) || rawRem === 0);

      if (effRemPct !== undefined) {
        const pctTone: MetricBar["tone"] =
          ciExhausted || (remCritPct > 0 && effRemPct <= remCritPct)
            ? "crit"
            : remWarnPct > 0 && effRemPct <= remWarnPct
              ? "warn"
              : "info";
        setBar({ label: "CI Quota Remaining", pct: effRemPct, tone: pctTone });
        chips.push({
          label: "Remaining",
          value: `${effRemPct}%`,
          tone: pctTone === "info" ? "ok" : pctTone,
        });
      }

      if (effRem !== undefined) {
        const floorCrit = ciExhausted || (remFloorCrit > 0 && effRem <= remFloorCrit);
        const floorWarn = !floorCrit && remFloorWarn > 0 && effRem <= remFloorWarn;
        const pctCritHit = effRemPct !== undefined && remCritPct > 0 && effRemPct <= remCritPct;
        const pctWarnHit = effRemPct !== undefined && remWarnPct > 0 && effRemPct <= remWarnPct;
        const quotaTone = floorCrit || pctCritHit ? "crit" : floorWarn || pctWarnHit ? "warn" : "normal";
        const remLabel = effRemPct !== undefined ? "Quota" : "Remaining";
        const remVal =
          totalQuota !== undefined
            ? ciUnit
              ? `${effRem}/${totalQuota} ${ciUnit}`
              : `${effRem}/${totalQuota}`
            : ciUnit
              ? `${effRem} ${ciUnit}`
              : String(effRem);
        chips.push({ label: remLabel, value: remVal, tone: quotaTone });
      } else if (totalQuota !== undefined) {
        chips.push({ label: "Total Quota", value: ciUnit ? `${totalQuota} ${ciUnit}` : String(totalQuota) });
      }

      if (paidUsed !== undefined) {
        chips.push({ label: "Paid Used", value: ciUnit ? `${paidUsed} ${ciUnit}` : String(paidUsed), tone: "warn" });
      }
    }

    if (ciProvider) {
      chips.push({ label: "Provider", value: ciProvider, tone: "info" });
    }
    if (ciPeriod) {
      chips.push({ label: "Period", value: ciPeriod });
    }
  }

  // Cgroup v2 memory & PSI pressure telemetry
  const cgSlice = str("slice");
  const isCgroupPressure =
    cgSlice !== undefined ||
    num("oom_kill_delta") !== undefined ||
    num("high_delta") !== undefined ||
    num("max_delta") !== undefined;

  if (isCgroupPressure) {
    matchedDomain = true;
    const oomDelta = nonNeg("oom_kill_delta");
    const maxDelta = nonNeg("max_delta");
    const highDelta = nonNeg("high_delta");
    const psiMemFull = nonNeg("psi_mem_full_pct");
    const psiIoFull = nonNeg("psi_io_full_pct");

    if (cgSlice) {
      chips.push({ label: "Slice", value: truncateText(cgSlice, 48), tone: "info" });
    }
    if (oomDelta !== undefined && oomDelta > 0) {
      chips.push({ label: "OOM Kills", value: `+${oomDelta}`, tone: "crit" });
    }
    if (maxDelta !== undefined && maxDelta > 0) {
      chips.push({ label: "memory.max Hits", value: `+${maxDelta}`, tone: "warn" });
    }
    if (highDelta !== undefined && highDelta > 0) {
      chips.push({ label: "memory.high Hits", value: `+${highDelta}`, tone: "warn" });
    }
    const noEventDeltas = (oomDelta ?? 0) === 0 && (maxDelta ?? 0) === 0 && (highDelta ?? 0) === 0;
    if (psiMemFull !== undefined) {
      const memTone: MetricBar["tone"] = psiMemFull >= 40 ? "crit" : psiMemFull >= 15 ? "warn" : "info";
      if (psiMemFull > 0) {
        setBar({ label: "Memory PSI", pct: clampPct(psiMemFull), tone: memTone });
      }
      if (psiMemFull > 0 || noEventDeltas) {
        chips.push({
          label: "Mem PSI (full)",
          value: `${psiMemFull}%`,
          tone: memTone === "info" ? "normal" : memTone,
        });
      }
    }
    if (psiIoFull !== undefined) {
      const ioTone: MetricBar["tone"] = psiIoFull >= 50 ? "crit" : psiIoFull >= 20 ? "warn" : "info";
      if (psiIoFull > 0) {
        setBar({ label: "I/O PSI", pct: clampPct(psiIoFull), tone: ioTone });
      }
      if (psiIoFull > 0 || noEventDeltas) {
        chips.push({
          label: "I/O PSI (full)",
          value: `${psiIoFull}%`,
          tone: ioTone === "info" ? "normal" : ioTone,
        });
      }
    }
  }

  // Docker reclaimable disk usage telemetry
  const isDockerDiskUsage =
    num("total_reclaimable_bytes") !== undefined ||
    num("total_reclaimable_mb") !== undefined ||
    num("images_reclaimable_bytes") !== undefined ||
    num("containers_reclaimable_bytes") !== undefined ||
    num("volumes_reclaimable_bytes") !== undefined ||
    num("build_cache_reclaimable_bytes") !== undefined;

  if (isDockerDiskUsage) {
    matchedDomain = true;
    const imgRec = nonNeg("images_reclaimable_bytes");
    const cntRec = nonNeg("containers_reclaimable_bytes");
    const volRec = nonNeg("volumes_reclaimable_bytes");
    const bcRec = nonNeg("build_cache_reclaimable_bytes");
    const rawTotRec = nonNeg("total_reclaimable_bytes");
    const rawTotRecMb = pos("total_reclaimable_mb");
    const sumRec = (imgRec ?? 0) + (cntRec ?? 0) + (volRec ?? 0) + (bcRec ?? 0);
    const hasAnyRec =
      rawTotRec !== undefined ||
      rawTotRecMb !== undefined ||
      imgRec !== undefined ||
      cntRec !== undefined ||
      volRec !== undefined ||
      bcRec !== undefined;

    if (hasAnyRec) {
      const effTotRec =
        rawTotRec !== undefined
          ? rawTotRec
          : rawTotRecMb !== undefined
            ? rawTotRecMb * 1_048_576
            : sumRec;
      const dockerWarnBytes = (pos("warn_mb") ?? 5120) * 1_048_576;
      const dockerCritBytes = (pos("critical_mb") ?? 20480) * 1_048_576;
      const recTone = effTotRec >= dockerCritBytes ? "crit" : effTotRec >= dockerWarnBytes ? "warn" : "normal";
      chips.push({ label: "Reclaimable", value: formatBytes(effTotRec), tone: recTone });
    }
    const dockerTotalBytes = pos("total_size_bytes");
    if (dockerTotalBytes !== undefined) {
      chips.push({ label: "Docker Total", value: formatBytes(dockerTotalBytes) });
    }
    if (imgRec !== undefined && imgRec > 0) {
      chips.push({ label: "Images", value: formatBytes(imgRec) });
    }
    if (cntRec !== undefined && cntRec > 0) {
      chips.push({ label: "Containers", value: formatBytes(cntRec) });
    }
    if (volRec !== undefined && volRec > 0) {
      chips.push({ label: "Volumes", value: formatBytes(volRec) });
    }
    if (bcRec !== undefined && bcRec > 0) {
      chips.push({ label: "Build Cache", value: formatBytes(bcRec) });
    }
  }

  // systemd journald disk footprint telemetry
  const isJournaldUsage =
    !isStoragePool &&
    !isDockerDiskUsage &&
    (num("used_mb") !== undefined ||
      (num("used_bytes") !== undefined && (category === "resource" || num("warn_mb") !== undefined || num("critical_mb") !== undefined)));

  if (isJournaldUsage) {
    matchedDomain = true;
    const jUsedBytes = nonNeg("used_bytes");
    const jUsedMb = nonNeg("used_mb");
    const effUsedBytes =
      jUsedBytes !== undefined ? jUsedBytes : jUsedMb !== undefined ? jUsedMb * 1_048_576 : undefined;
    if (effUsedBytes !== undefined) {
      const jWarnBytes = (pos("warn_mb") ?? 1024) * 1_048_576;
      const jCritBytes = (pos("critical_mb") ?? 4096) * 1_048_576;
      const jTone = effUsedBytes >= jCritBytes ? "crit" : effUsedBytes >= jWarnBytes ? "warn" : "normal";
      chips.push({ label: "Journald Used", value: formatBytes(effUsedBytes), tone: jTone });
    }
  }

  // Repository CI & checkout/worktree hygiene telemetry
  const isRepoState =
    num("failing_ci") !== undefined ||
    num("stalled_prs") !== undefined ||
    bool("dirty_main") !== undefined ||
    num("stranded_worktrees") !== undefined ||
    num("unpushed_commits") !== undefined ||
    num("stale_branches") !== undefined;

  if (isRepoState) {
    matchedDomain = true;
    const failingCi = nonNeg("failing_ci");
    const failingChecks = Array.isArray(data.failing_checks)
      ? data.failing_checks.filter((x): x is string => typeof x === "string" && x.trim().length > 0).map((x) => x.trim())
      : [];
    const openPrs = nonNeg("open_prs");
    const rawStalledPrs = nonNeg("stalled_prs");
    const openPrUpdatedAt = Array.isArray(data.open_pr_updated_at)
      ? data.open_pr_updated_at.filter((x): x is number => typeof x === "number" && Number.isFinite(x) && x > 0)
      : [];
    const computedStalledPrs =
      openPrUpdatedAt.length > 0 && nowSecs > 0
        ? openPrUpdatedAt.filter((ts) => nowSecs > ts && nowSecs - ts >= 24 * 3600).length
        : undefined;
    const effStalledPrs =
      rawStalledPrs !== undefined && rawStalledPrs > 0
        ? rawStalledPrs
        : computedStalledPrs !== undefined
          ? computedStalledPrs
          : rawStalledPrs;
    const dirtyMain = bool("dirty_main");
    const strandedWorktrees = nonNeg("stranded_worktrees");
    const unpushedCommits = nonNeg("unpushed_commits");
    const staleBranches = nonNeg("stale_branches");

    if (failingCi !== undefined && failingCi > 0) {
      chips.push({ label: "Failing CI", value: String(failingCi), tone: "warn" });
    }
    if (failingChecks.length > 0) {
      chips.push({ label: "Failing Checks", value: truncateText(failingChecks.join(", "), 56), tone: "warn" });
    }
    if (effStalledPrs !== undefined && effStalledPrs > 0) {
      chips.push({
        label: "Stalled PRs",
        value: openPrs !== undefined && openPrs > 0 ? `${effStalledPrs}/${openPrs}` : String(effStalledPrs),
        tone: "warn",
      });
    }
    if (dirtyMain === true) {
      chips.push({ label: "Main Branch", value: "Dirty", tone: "warn" });
    }
    if (strandedWorktrees !== undefined && strandedWorktrees > 0) {
      chips.push({ label: "Stranded Worktrees", value: String(strandedWorktrees), tone: "warn" });
    }
    if (unpushedCommits !== undefined && unpushedCommits > 0) {
      chips.push({ label: "Unpushed Commits", value: String(unpushedCommits), tone: "warn" });
    }
    if (staleBranches !== undefined && staleBranches > 0) {
      chips.push({ label: "Stale Branches", value: String(staleBranches), tone: "warn" });
    }
    const repoBranch = str("default_branch") || str("current_branch");
    if (repoBranch && chips.length < 6) {
      chips.push({ label: "Branch", value: truncateText(repoBranch, 40) });
    }
  }

  // On-demand VM / KVM runtime, NoCoW, and eval license telemetry
  const vmNocowChecked = bool("nocow_checked");
  const vmEvalLicChecked = bool("eval_license_checked");
  const isVmState =
    num("running_secs") !== undefined ||
    num("max_running_secs") !== undefined ||
    vmNocowChecked !== undefined ||
    vmEvalLicChecked !== undefined ||
    (bool("running") !== undefined && str("runtime") !== undefined);

  if (isVmState) {
    matchedDomain = true;
    const vmRuntime = str("runtime");
    const vmRunning = bool("running");
    const vmRunningSecs = nonNeg("running_secs");
    const vmMaxSecs = pos("max_running_secs") ?? 14400;
    const vmNocowOk = bool("nocow_ok");
    const vmEvalDays = num("eval_license_days_left");
    const vmEvalWarn = pos("eval_license_warn_days") ?? 14;

    if (vmRuntime) {
      chips.push({ label: "Runtime", value: vmRuntime, tone: "info" });
    }
    if (vmRunning !== undefined) {
      const stateTone =
        vmRunning && vmRunningSecs !== undefined && vmRunningSecs >= vmMaxSecs * 2
          ? "crit"
          : vmRunning && vmRunningSecs !== undefined && vmRunningSecs >= vmMaxSecs
            ? "warn"
            : vmRunning
              ? "info"
              : "normal";
      chips.push({ label: "VM State", value: vmRunning ? "Running" : "Stopped", tone: stateTone });
    }
    if (vmRunning === true && vmRunningSecs !== undefined && vmRunningSecs > 0) {
      const runPct = Math.floor((vmRunningSecs * 100) / vmMaxSecs);
      const runTone: MetricBar["tone"] =
        vmRunningSecs >= vmMaxSecs * 2 ? "crit" : vmRunningSecs >= vmMaxSecs ? "warn" : "info";
      setBar({ label: "VM Runtime Limit", pct: Math.max(0, runPct), tone: runTone });
      chips.push({
        label: "Running",
        value: `${formatDuration(vmRunningSecs)} / ${formatDuration(vmMaxSecs)}`,
        tone: runTone === "info" ? "normal" : runTone,
      });
    }
    if (vmNocowChecked === true && vmNocowOk !== undefined) {
      chips.push({
        label: "NoCoW (+C)",
        value: vmNocowOk ? "OK" : "Missing",
        tone: vmNocowOk ? "ok" : "warn",
      });
      if (!vmNocowOk && str("nocow_detail")) {
        chips.push({ label: "NoCoW Detail", value: truncateText(str("nocow_detail")!, 56), tone: "warn" });
      }
    }
    if (vmEvalLicChecked === true && vmEvalDays !== undefined) {
      const licTone = vmEvalDays <= 0 ? "crit" : vmEvalDays <= vmEvalWarn ? "warn" : "ok";
      chips.push({
        label: "Eval License",
        value: vmEvalDays <= 0 ? "Expired" : `${vmEvalDays}d left`,
        tone: licTone,
      });
    }
  }

  // Token & cost burn anomaly telemetry
  if (isTokenBurn) {
    matchedDomain = true;
    const tbScope = str("scope");
    const tbWindow = str("window");

    if (!telemetryMissing) {
      const tokensTotal = nonNeg("tokens_total");
      const tokensBaseline = pos("tokens_baseline");
      const costCents = nonNeg("cost_cents");
      const costBaselineCents = pos("cost_baseline_cents");
      const tbCurrency = str("currency") ?? "USD";
      const tbSpikeWarn = resolveBudgetThresh("spike_warn_ratio_x100", 200);
      const tbSpikeCrit = resolveBudgetThresh("spike_critical_ratio_x100", 400);
      const tbTokWarn = resolveBudgetThresh("daily_tokens_warn", 50_000_000);
      const tbTokCrit = resolveBudgetThresh("daily_tokens_critical", 150_000_000);
      const tbCostWarn = resolveBudgetThresh("daily_cost_warn_cents", 5000);
      const tbCostCrit = resolveBudgetThresh("daily_cost_critical_cents", 15000);

      const tokRatio =
        tokensTotal !== undefined && tokensTotal > 0 && tokensBaseline !== undefined
          ? Math.floor((tokensTotal * 100) / tokensBaseline)
          : 0;
      const costRatio =
        costCents !== undefined && costCents > 0 && costBaselineCents !== undefined
          ? Math.floor((costCents * 100) / costBaselineCents)
          : 0;
      const rawTbSpike = pos("spike_ratio_x100") ?? 0;
      const effTbSpike = Math.max(tokRatio, costRatio) > 0 ? Math.max(tokRatio, costRatio) : rawTbSpike;

      if (tokensTotal !== undefined && (tokensTotal > 0 || tokensBaseline !== undefined)) {
        const tokTone =
          (tbTokCrit > 0 && tokensTotal >= tbTokCrit) || (tokRatio > 0 && tbSpikeCrit > 0 && tokRatio >= tbSpikeCrit)
            ? "crit"
            : (tbTokWarn > 0 && tokensTotal >= tbTokWarn) || (tokRatio > 0 && tbSpikeWarn > 0 && tokRatio >= tbSpikeWarn)
              ? "warn"
              : "normal";
        const tokVal =
          tokensBaseline !== undefined
            ? `${formatCompactCount(tokensTotal)} / ${formatCompactCount(tokensBaseline)}`
            : formatCompactCount(tokensTotal);
        chips.push({ label: "Tokens", value: tokVal, tone: tokTone });
      }
      if (costCents !== undefined && (costCents > 0 || costBaselineCents !== undefined)) {
        const costTone =
          (tbCostCrit > 0 && costCents >= tbCostCrit) || (costRatio > 0 && tbSpikeCrit > 0 && costRatio >= tbSpikeCrit)
            ? "crit"
            : (tbCostWarn > 0 && costCents >= tbCostWarn) || (costRatio > 0 && tbSpikeWarn > 0 && costRatio >= tbSpikeWarn)
              ? "warn"
              : "normal";
        const costVal =
          costBaselineCents !== undefined
            ? `${formatCents(costCents, tbCurrency)} / ${formatCents(costBaselineCents, tbCurrency)}`
            : formatCents(costCents, tbCurrency);
        chips.push({ label: "Cost", value: costVal, tone: costTone });
      }
      if (effTbSpike > 0) {
        const spTone =
          tbSpikeCrit > 0 && effTbSpike >= tbSpikeCrit
            ? "crit"
            : tbSpikeWarn > 0 && effTbSpike >= tbSpikeWarn
              ? "warn"
              : "normal";
        chips.push({ label: "Spike", value: formatRatioX100(effTbSpike), tone: spTone });
      }
    }

    if (tbScope) {
      chips.push({ label: "Scope", value: truncateText(tbScope, 40), tone: "info" });
    }
    if (tbWindow) {
      chips.push({ label: "Window", value: tbWindow });
    }
  }

  // AI provider rate-limit (HTTP 429) & quota exhaustion telemetry
  if (isAiQuota) {
    matchedDomain = true;
    const aiProvider = str("provider");
    const aiModel = str("model");
    const aiResetAt = str("reset_at");

    if (!telemetryMissing) {
      const aiExhausted = bool("exhausted") === true;
      const http429 = nonNeg("http_429_count");
      const rawQuotaUsedPct = nonNeg("quota_used_pct");
      const rawAiRemPct = nonNeg("remaining_pct");
      const effQuotaUsedPct =
        rawQuotaUsedPct !== undefined
          ? clampPct(rawQuotaUsedPct)
          : rawAiRemPct !== undefined
            ? 100 - clampPct(rawAiRemPct)
            : undefined;
      const effAiRemPct =
        rawAiRemPct !== undefined
          ? clampPct(rawAiRemPct)
          : effQuotaUsedPct !== undefined
            ? 100 - effQuotaUsedPct
            : undefined;

      const warn429 = resolveBudgetThresh("warn_429_count", 5);
      const crit429 = resolveBudgetThresh("critical_429_count", 20);
      const qWarn = resolveBudgetThresh("quota_warn_pct", 80);
      const qCrit = resolveBudgetThresh("quota_critical_pct", 95);

      if (aiExhausted) {
        chips.push({ label: "Quota", value: "Exhausted", tone: "crit" });
        if (effQuotaUsedPct === undefined) {
          setBar({ label: "AI Quota Used", pct: 100, tone: "crit" });
        }
      }
      if (effQuotaUsedPct !== undefined) {
        const qTone: MetricBar["tone"] =
          aiExhausted || (qCrit > 0 && effQuotaUsedPct >= qCrit)
            ? "crit"
            : qWarn > 0 && effQuotaUsedPct >= qWarn
              ? "warn"
              : "info";
        setBar({ label: "AI Quota Used", pct: effQuotaUsedPct, tone: qTone });
        chips.push({
          label: "Quota Used",
          value: `${effQuotaUsedPct}%`,
          tone: qTone === "info" ? "normal" : qTone,
        });
        if (effAiRemPct !== undefined && !aiExhausted) {
          chips.push({
            label: "Remaining",
            value: `${effAiRemPct}%`,
            tone: qTone === "info" ? "ok" : qTone,
          });
        }
      }
      if (http429 !== undefined && (http429 > 0 || (effQuotaUsedPct === undefined && !aiExhausted))) {
        const tone429 =
          crit429 > 0 && http429 >= crit429
            ? "crit"
            : warn429 > 0 && http429 >= warn429
              ? "warn"
              : http429 === 0
                ? "ok"
                : "normal";
        chips.push({ label: "HTTP 429s", value: String(http429), tone: tone429 });
      }
      if (aiResetAt) {
        chips.push({ label: "Resets", value: truncateText(aiResetAt, 32) });
      }
    }

    if (aiProvider) {
      chips.push({ label: "Provider", value: aiProvider, tone: "info" });
    }
    if (aiModel) {
      chips.push({ label: "Model", value: truncateText(aiModel, 40) });
    }
  }

  // Cloud storage / egress / noncurrent-version budget telemetry
  if (isCloudBudget && !isCiQuota) {
    matchedDomain = true;
    const cbProvider = str("provider");
    const cbResource = str("resource");
    const cbUnit = str("unit");

    if (!telemetryMissing) {
      const cbUsed = nonNeg("used");
      const cbLimit = pos("limit");
      const rawCbUsedPct = nonNeg("used_pct");
      const effCbUsedPct =
        rawCbUsedPct !== undefined
          ? rawCbUsedPct
          : cbLimit !== undefined && cbUsed !== undefined
            ? Math.floor((cbUsed * 100) / cbLimit)
            : undefined;
      const cbSpendCents = nonNeg("spend_cents");
      const cbBudgetCents = pos("budget_cents");
      const cbCurrency = str("currency") ?? "USD";
      const effCbSpendPct =
        cbBudgetCents !== undefined && cbSpendCents !== undefined
          ? Math.floor((cbSpendCents * 100) / cbBudgetCents)
          : undefined;
      const cbNoncurrentGb = pos("noncurrent_gb");
      const rawNcPct = nonNeg("noncurrent_pct");
      const effNcPct =
        rawNcPct !== undefined
          ? clampPct(rawNcPct)
          : cbNoncurrentGb !== undefined && cbUsed !== undefined && cbUsed > 0
            ? clampPct(Math.floor((cbNoncurrentGb * 100) / cbUsed))
            : undefined;

      const cbWarnPct = resolveBudgetThresh("warn_pct", 80);
      const cbCritPct = resolveBudgetThresh("critical_pct", 95);
      const cbSpendWarn = pos("spend_warn_cents");
      const cbSpendCrit = pos("spend_critical_cents");
      const ncWarnPct = resolveBudgetThresh("noncurrent_warn_pct", 30);
      const ncCritPct = resolveBudgetThresh("noncurrent_critical_pct", 60);

      if (effCbUsedPct !== undefined) {
        const uTone: MetricBar["tone"] =
          cbCritPct > 0 && effCbUsedPct >= cbCritPct
            ? "crit"
            : cbWarnPct > 0 && effCbUsedPct >= cbWarnPct
              ? "warn"
              : "info";
        setBar({ label: "Cloud Budget", pct: Math.max(0, effCbUsedPct), tone: uTone });
        chips.push({
          label: "Used",
          value: `${effCbUsedPct}%`,
          tone: uTone === "info" ? "normal" : uTone,
        });
      }
      if (cbUsed !== undefined && (cbLimit !== undefined || cbUsed > 0)) {
        const usageTone =
          effCbUsedPct !== undefined && cbCritPct > 0 && effCbUsedPct >= cbCritPct
            ? "crit"
            : effCbUsedPct !== undefined && cbWarnPct > 0 && effCbUsedPct >= cbWarnPct
              ? "warn"
              : "normal";
        const usageVal =
          cbLimit !== undefined
            ? cbUnit
              ? `${cbUsed}/${cbLimit} ${cbUnit}`
              : `${cbUsed}/${cbLimit}`
            : cbUnit
              ? `${cbUsed} ${cbUnit}`
              : String(cbUsed);
        chips.push({ label: "Usage", value: usageVal, tone: usageTone });
      }
      if (cbSpendCents !== undefined && (cbSpendCents > 0 || cbBudgetCents !== undefined)) {
        const spTone: MetricChip["tone"] =
          (cbSpendCrit !== undefined && cbSpendCents >= cbSpendCrit) ||
          (effCbSpendPct !== undefined && cbCritPct > 0 && effCbSpendPct >= cbCritPct)
            ? "crit"
            : (cbSpendWarn !== undefined && cbSpendCents >= cbSpendWarn) ||
                (effCbSpendPct !== undefined && cbWarnPct > 0 && effCbSpendPct >= cbWarnPct)
              ? "warn"
              : "normal";
        if (effCbSpendPct !== undefined) {
          setBar({
            label: "Cloud Spend Budget",
            pct: Math.max(0, effCbSpendPct),
            tone: spTone === "normal" ? "info" : spTone,
          });
        }
        const spVal =
          cbBudgetCents !== undefined
            ? `${formatCents(cbSpendCents, cbCurrency)} / ${formatCents(cbBudgetCents, cbCurrency)}`
            : formatCents(cbSpendCents, cbCurrency);
        chips.push({ label: "Spend", value: spVal, tone: spTone });
      }
      if (effNcPct !== undefined && (effNcPct > 0 || cbNoncurrentGb !== undefined)) {
        const ncTone: MetricBar["tone"] =
          ncCritPct > 0 && effNcPct >= ncCritPct
            ? "crit"
            : ncWarnPct > 0 && effNcPct >= ncWarnPct
              ? "warn"
              : "info";
        if (effNcPct > 0) {
          setBar({ label: "Noncurrent Versions", pct: effNcPct, tone: ncTone });
        }
        const ncVal = cbNoncurrentGb !== undefined ? `${effNcPct}% (${cbNoncurrentGb} GB)` : `${effNcPct}%`;
        chips.push({
          label: "Noncurrent",
          value: ncVal,
          tone: ncTone === "info" ? "normal" : ncTone,
        });
      }
    }

    if (cbProvider) {
      chips.push({ label: "Provider", value: cbProvider, tone: "info" });
    }
    if (cbResource) {
      chips.push({ label: "Resource", value: truncateText(cbResource, 40) });
    }
  }

  // Backup freshness & integrity verification telemetry
  if (isBackupStatus && !isFirewallDrops) {
    matchedDomain = true;
    const bkBackend = str("backend");
    const bkHealthy = bool("healthy");
    const bkStatus = str("status")?.toLowerCase();
    const bkLastTs = pos("last_success_ts");
    const bkMaxAge = pos("max_age_secs") ?? 86400;
    const bkCritAge = pos("critical_age_secs") ?? (pos("max_age_secs") !== undefined ? pos("max_age_secs")! * 2 : 172800);
    const bkSnapCount = nonNeg("snapshot_count");
    const bkIntTracked = bool("integrity_tracked");
    const bkIntHasResult = bool("integrity_has_result");
    const bkIntOk = bool("integrity_ok");
    const bkIntTs = pos("integrity_checked_ts");
    const bkIntMaxAge = pos("integrity_max_age_secs") ?? 0;
    const bkIntCritAge = pos("integrity_critical_age_secs") ?? (bkIntMaxAge > 0 ? bkIntMaxAge * 2 : 0);
    const bkErr = str("error");

    if (bkBackend) {
      chips.push({ label: "Backend", value: bkBackend, tone: "info" });
    }
    if (bkHealthy !== undefined || bkStatus !== undefined) {
      const isFailed = bkHealthy === false || bkStatus === "failed" || bkStatus === "error";
      const isMissing = !isFailed && bkStatus === "missing";
      const isDegraded = !isFailed && !isMissing && (bkStatus === "degraded" || bkStatus === "warning");
      chips.push({
        label: "Health",
        value: isFailed ? "Failed" : isMissing ? "Missing" : isDegraded ? "Degraded" : "Healthy",
        tone: isFailed || isMissing ? "crit" : isDegraded ? "warn" : "ok",
      });
    }
    if (bkLastTs !== undefined) {
      const age = Math.max(0, nowSecs - bkLastTs);
      const ageTone = bkCritAge > 0 && age >= bkCritAge ? "crit" : bkMaxAge > 0 && age > bkMaxAge ? "warn" : "ok";
      chips.push({ label: "Last Success", value: age > 0 ? `${formatDuration(age)} ago` : "just now", tone: ageTone });
    } else if (bkStatus === "missing" || num("last_success_ts") === 0) {
      chips.push({ label: "Last Success", value: "Never", tone: "crit" });
    }
    if (bkSnapCount !== undefined) {
      chips.push({ label: "Snapshots", value: String(bkSnapCount) });
    }
    if (bkIntTracked === true && bkIntHasResult === true) {
      if (bkIntOk === false) {
        chips.push({ label: "Integrity", value: "Failed", tone: "crit" });
      } else if (bkIntOk === true) {
        chips.push({ label: "Integrity", value: "OK", tone: "ok" });
      }
      if (bkIntTs !== undefined && nowSecs >= bkIntTs && bkIntMaxAge > 0) {
        const intAge = nowSecs - bkIntTs;
        if (intAge > bkIntMaxAge) {
          chips.push({
            label: "Integrity Age",
            value: formatDuration(intAge),
            tone: bkIntCritAge > 0 && intAge >= bkIntCritAge ? "crit" : "warn",
          });
        }
      }
    } else if (bkIntTracked === true && bkIntHasResult === false) {
      chips.push({ label: "Integrity", value: "Unverified", tone: "warn" });
    }
    if (bkErr) {
      chips.push({ label: "Error", value: truncateText(bkErr), tone: "crit" });
    }
  }

  // Storage pool quota utilization & sync freshness telemetry
  if (isStoragePool && !isFirewallDrops && !isDockerDiskUsage && !isJournaldUsage) {
    matchedDomain = true;
    const spBackend = str("backend");
    const spHealthy = bool("healthy");
    const spStatus = str("status")?.toLowerCase();
    const spUsedBytes = nonNeg("used_bytes");
    const spQuotaBytes = pos("quota_bytes");
    const spFreeBytes = nonNeg("free_bytes");
    const rawSpUsedPct = nonNeg("used_pct");
    const effSpUsedPct =
      rawSpUsedPct !== undefined
        ? clampPct(rawSpUsedPct)
        : spUsedBytes !== undefined && spQuotaBytes !== undefined
          ? clampPct(Math.floor((spUsedBytes * 100) / spQuotaBytes))
          : undefined;
    const spWarnPct = pos("warn_pct") ?? 80;
    const spCritPct = pos("critical_pct") ?? 92;
    const spFreeWarnGib = nonNeg("free_warn_gib");
    const spFreeCritGib = nonNeg("free_critical_gib");
    const spFreshTracked = bool("freshness_tracked");
    const spLastSyncTs = pos("last_sync_ts");
    const spMaxAge = pos("max_age_secs") ?? 86400;
    const spCritAge = pos("critical_age_secs") ?? spMaxAge * 2;

    if (spBackend) {
      chips.push({ label: "Backend", value: spBackend, tone: "info" });
    }
    const spBadStatuses = new Set(["degraded", "faulted", "offline", "unavail", "suspended", "removed", "failed", "error"]);
    const spIsBadStatus = spStatus !== undefined && spBadStatuses.has(spStatus);
    if (spHealthy === false || spIsBadStatus) {
      chips.push({
        label: "Health",
        value: spStatus === "degraded" ? "Degraded" : "Unhealthy",
        tone: spStatus === "degraded" ? "warn" : "crit",
      });
    }
    if (effSpUsedPct !== undefined) {
      const pctTone: MetricBar["tone"] =
        effSpUsedPct >= spCritPct ? "crit" : effSpUsedPct >= spWarnPct ? "warn" : "info";
      setBar({ label: "Pool Used", pct: effSpUsedPct, tone: pctTone });
      chips.push({
        label: "Used",
        value: `${effSpUsedPct}%`,
        tone: pctTone === "info" ? "normal" : pctTone,
      });
    }
    if (spUsedBytes !== undefined && spQuotaBytes !== undefined) {
      chips.push({ label: "Capacity", value: `${formatBytes(spUsedBytes)} / ${formatBytes(spQuotaBytes)}` });
    } else if (spUsedBytes !== undefined) {
      chips.push({ label: "Used Size", value: formatBytes(spUsedBytes) });
    } else if (spQuotaBytes !== undefined) {
      chips.push({ label: "Quota", value: formatBytes(spQuotaBytes) });
    }
    if (spFreeBytes !== undefined) {
      const freeGibVal = Math.floor(spFreeBytes / 1_073_741_824);
      const freeTone =
        spFreeCritGib !== undefined && freeGibVal <= spFreeCritGib
          ? "crit"
          : spFreeWarnGib !== undefined && freeGibVal <= spFreeWarnGib
            ? "warn"
            : "normal";
      chips.push({ label: "Free", value: formatBytes(spFreeBytes), tone: freeTone });
    }
    if (spFreshTracked === true) {
      if (spLastSyncTs !== undefined) {
        const age = Math.max(0, nowSecs - spLastSyncTs);
        const syncTone = spCritAge > 0 && age >= spCritAge ? "crit" : spMaxAge > 0 && age > spMaxAge ? "warn" : "ok";
        chips.push({ label: "Last Sync", value: age > 0 ? `${formatDuration(age)} ago` : "just now", tone: syncTone });
      } else {
        chips.push({ label: "Last Sync", value: "Never", tone: "crit" });
      }
    }
  }

  // SQLite database & WAL state-bloat telemetry
  const isSqliteState =
    !isPostgresHealth &&
    (bool("wal_exists") !== undefined ||
      num("wal_size_bytes") !== undefined ||
      num("wal_size_mb") !== undefined ||
      bool("shm_exists") !== undefined ||
      num("db_warn_mb") !== undefined ||
      num("db_critical_mb") !== undefined ||
      num("wal_warn_mb") !== undefined ||
      num("wal_critical_mb") !== undefined ||
      num("db_size_mb") !== undefined ||
      num("db_size_bytes") !== undefined);

  if (isSqliteState) {
    matchedDomain = true;
    const sqExists = bool("exists");
    const sqErr = str("error");
    const sqDbBytesRaw = nonNeg("db_size_bytes");
    const sqDbMbRaw = nonNeg("db_size_mb");
    const sqDbBytes =
      sqDbBytesRaw !== undefined && sqDbBytesRaw > 0
        ? sqDbBytesRaw
        : sqDbMbRaw !== undefined
          ? sqDbMbRaw * 1_048_576
          : sqDbBytesRaw;
    const sqWalExists = bool("wal_exists");
    const sqWalBytesRaw = nonNeg("wal_size_bytes");
    const sqWalMbRaw = nonNeg("wal_size_mb");
    const sqWalBytes =
      sqWalBytesRaw !== undefined && sqWalBytesRaw > 0
        ? sqWalBytesRaw
        : sqWalMbRaw !== undefined
          ? sqWalMbRaw * 1_048_576
          : sqWalBytesRaw;
    const dbWarnBytes = (pos("db_warn_mb") ?? 512) * 1_048_576;
    const dbCritBytes = (pos("db_critical_mb") ?? 2048) * 1_048_576;
    const walWarnBytes = (pos("wal_warn_mb") ?? 64) * 1_048_576;
    const walCritBytes = (pos("wal_critical_mb") ?? 256) * 1_048_576;

    if (sqExists === false) {
      chips.push({ label: "DB File", value: "Missing", tone: bool("optional") === true ? "normal" : "warn" });
    }
    if (sqErr) {
      chips.push({ label: "Error", value: truncateText(sqErr), tone: "warn" });
    }
    if (sqExists !== false && sqDbBytes !== undefined) {
      const dbTone = sqDbBytes >= dbCritBytes ? "crit" : sqDbBytes >= dbWarnBytes ? "warn" : "normal";
      chips.push({ label: "DB Size", value: formatBytes(sqDbBytes), tone: dbTone });
    }
    if (sqExists !== false && (sqWalExists === true || (sqWalBytes !== undefined && sqWalBytes > 0))) {
      const walSize = sqWalBytes ?? 0;
      const walTone = walSize >= walCritBytes ? "crit" : walSize >= walWarnBytes ? "warn" : "normal";
      chips.push({ label: "WAL Size", value: formatBytes(walSize), tone: walTone });
    }
    if (sqExists !== false && sqWalExists !== undefined) {
      const walSize = sqWalBytes ?? 0;
      const walStateTone = sqWalExists
        ? walSize >= walCritBytes
          ? "crit"
          : walSize >= walWarnBytes
            ? "warn"
            : "info"
        : "ok";
      chips.push({ label: "WAL", value: sqWalExists ? "Present" : "Absent", tone: walStateTone });
    }
  }

  // State/temp directory entry & size bloat telemetry
  const isStateDir =
    num("entry_count") !== undefined ||
    num("stale_entry_count") !== undefined ||
    num("scanned_entries") !== undefined ||
    num("entries_warn") !== undefined ||
    num("entries_critical") !== undefined ||
    num("stale_entries_warn") !== undefined ||
    num("stale_entries_critical") !== undefined;

  if (isStateDir) {
    matchedDomain = true;
    const sdExists = bool("exists");
    const sdErr = str("error");
    const sdEntries = nonNeg("entry_count");
    const sdStale = nonNeg("stale_entry_count");
    const sdBytesRaw = nonNeg("total_bytes");
    const sdMbRaw = nonNeg("total_mb");
    const sdBytes =
      sdBytesRaw !== undefined && sdBytesRaw > 0
        ? sdBytesRaw
        : sdMbRaw !== undefined && sdMbRaw > 0
          ? sdMbRaw * 1_048_576
          : sdBytesRaw;
    const sdTruncated = bool("truncated") === true;
    const entriesWarn = pos("entries_warn") ?? 500;
    const entriesCrit = pos("entries_critical") ?? 2000;
    const sizeWarnBytes = pos("size_warn_mb") !== undefined ? pos("size_warn_mb")! * 1_048_576 : 0;
    const sizeCritBytes = pos("size_critical_mb") !== undefined ? pos("size_critical_mb")! * 1_048_576 : 0;
    const staleWarn = pos("stale_entries_warn") ?? 0;
    const staleCrit = pos("stale_entries_critical") ?? 0;

    if (sdExists === false) {
      chips.push({ label: "Directory", value: "Missing", tone: bool("optional") === true ? "normal" : "warn" });
    }
    if (sdErr) {
      chips.push({ label: "Error", value: truncateText(sdErr), tone: "warn" });
    }
    if (sdExists !== false && sdEntries !== undefined) {
      const eTone = sdEntries >= entriesCrit ? "crit" : sdEntries >= entriesWarn ? "warn" : "normal";
      chips.push({ label: "Entries", value: String(sdEntries), tone: eTone });
    }
    if (sdExists !== false && sdStale !== undefined && sdStale > 0) {
      const stTone =
        staleCrit > 0 && sdStale >= staleCrit ? "crit" : staleWarn > 0 && sdStale >= staleWarn ? "warn" : "normal";
      chips.push({ label: "Stale Entries", value: String(sdStale), tone: stTone });
    }
    if (sdExists !== false && sdBytes !== undefined && (sdBytes > 0 || sizeWarnBytes > 0 || sizeCritBytes > 0)) {
      const szTone =
        sizeCritBytes > 0 && sdBytes >= sizeCritBytes
          ? "crit"
          : sizeWarnBytes > 0 && sdBytes >= sizeWarnBytes
            ? "warn"
            : "normal";
      chips.push({ label: "Dir Size", value: formatBytes(sdBytes), tone: szTone });
    }
    if (sdTruncated) {
      chips.push({ label: "Scan", value: "Truncated", tone: "warn" });
    }
  }

  // Vault / secret-agent / rendered template delivery telemetry
  const isSecretDelivery =
    bool("vault_checked") !== undefined ||
    bool("vault_sealed") !== undefined ||
    bool("vault_reachable") !== undefined ||
    bool("agent_checked") !== undefined ||
    bool("agent_active") !== undefined ||
    num("templates_checked") !== undefined ||
    num("templates_stale") !== undefined ||
    num("templates_missing") !== undefined ||
    num("templates_empty") !== undefined;

  if (isSecretDelivery) {
    matchedDomain = true;
    const sdVaultChecked = bool("vault_checked");
    const sdVaultReachable = bool("vault_reachable");
    const sdVaultInit = bool("vault_initialized");
    const sdVaultSealed = bool("vault_sealed");
    const sdVaultStandby = bool("vault_standby");
    const sdVaultAllowStandby = bool("vault_allow_standby");
    const sdVaultErr = str("vault_error");
    const sdAgentChecked = bool("agent_checked");
    const sdAgentActive = bool("agent_active");
    const sdAgentUnit = str("agent_unit");
    const sdAgentState = str("agent_state");
    const sdAgentErr = str("agent_error");
    const tplChecked = nonNeg("templates_checked");
    const tplStale = nonNeg("templates_stale");
    const tplMissing = nonNeg("templates_missing");
    const tplEmpty = nonNeg("templates_empty");
    const sdTopErr = str("error");

    if (sdVaultChecked === true) {
      if (sdVaultReachable === false || sdVaultErr) {
        chips.push({ label: "Vault", value: "Unreachable", tone: "crit" });
        if (sdVaultErr) {
          chips.push({ label: "Vault Error", value: truncateText(sdVaultErr), tone: "crit" });
        }
      } else if (sdVaultInit === false) {
        chips.push({ label: "Vault", value: "Uninitialized", tone: "crit" });
      } else if (sdVaultSealed === true) {
        chips.push({ label: "Vault", value: "Sealed", tone: "crit" });
      } else if (sdVaultStandby === true && sdVaultAllowStandby === false) {
        chips.push({ label: "Vault", value: "Standby", tone: "warn" });
      } else {
        chips.push({ label: "Vault", value: sdVaultStandby === true ? "Standby" : "Unsealed", tone: "ok" });
      }
    }
    if (sdAgentChecked === true) {
      const agentOk = sdAgentActive !== false && !sdAgentErr;
      const agentVal = agentOk
        ? sdAgentUnit
          ? `Active (${truncateText(sdAgentUnit, 28)})`
          : "Active"
        : sdAgentState
          ? sdAgentUnit
            ? `${sdAgentState} (${truncateText(sdAgentUnit, 24)})`
            : sdAgentState
          : sdAgentUnit
            ? `Inactive (${truncateText(sdAgentUnit, 28)})`
            : "Inactive";
      chips.push({ label: "Secret Agent", value: agentVal, tone: agentOk ? "ok" : "crit" });
      if (sdAgentErr) {
        chips.push({ label: "Agent Error", value: truncateText(sdAgentErr), tone: "crit" });
      }
    }
    if (tplMissing !== undefined && tplMissing > 0) {
      chips.push({ label: "Templates Missing", value: String(tplMissing), tone: "crit" });
    }
    if (tplEmpty !== undefined && tplEmpty > 0) {
      chips.push({ label: "Templates Empty", value: String(tplEmpty), tone: "crit" });
    }
    if (tplStale !== undefined && tplStale > 0) {
      chips.push({ label: "Templates Stale", value: String(tplStale), tone: "warn" });
    }
    if (
      tplChecked !== undefined &&
      tplChecked > 0 &&
      (tplMissing ?? 0) === 0 &&
      (tplEmpty ?? 0) === 0 &&
      (tplStale ?? 0) === 0
    ) {
      chips.push({ label: "Templates", value: `${tplChecked}/${tplChecked} fresh`, tone: "ok" });
    }
    if (sdTopErr) {
      chips.push({ label: "Error", value: truncateText(sdTopErr), tone: "crit" });
    }
  }

  // Cloudflared connector HA edge connection & post-quantum QUIC probe telemetry
  const isCloudflaredProbe =
    num("ha_connections") !== undefined ||
    num("min_ha_connections") !== undefined ||
    bool("metrics_reachable") !== undefined ||
    bool("quic_active") !== undefined ||
    bool("require_quic") !== undefined ||
    bool("post_quantum_active") !== undefined ||
    str("post_quantum_status") !== undefined;

  if (isCloudflaredProbe) {
    matchedDomain = true;
    const cfReachable = bool("metrics_reachable");
    const cfErr = str("error");
    const cfHa = nonNeg("ha_connections");
    const cfMinHa = pos("min_ha_connections") ?? 4;
    const cfCritHa = nonNeg("critical_ha_connections") ?? 1;
    const cfProtocol = str("protocol");
    const cfQuicActive = bool("quic_active");
    const cfReqQuic = bool("require_quic");
    const cfPqActive = bool("post_quantum_active");
    const cfPqStatus = str("post_quantum_status");
    const cfReqPq = bool("require_post_quantum");
    const cfEdges = Array.isArray(data.edge_locations)
      ? data.edge_locations.filter((x): x is string => typeof x === "string" && x.trim().length > 0).map((x) => x.trim())
      : [];

    if (cfReachable === false || cfErr) {
      chips.push({ label: "Metrics", value: "Unreachable", tone: "crit" });
      if (cfErr) {
        chips.push({ label: "Error", value: truncateText(cfErr), tone: "crit" });
      }
    } else {
      if (cfHa !== undefined) {
        const haTone = cfHa < cfCritHa ? "crit" : cfHa < cfMinHa ? "warn" : "ok";
        chips.push({ label: "HA Connections", value: `${cfHa}/${cfMinHa}`, tone: haTone });
      }
      if (cfProtocol) {
        const protoTone = cfReqQuic === true && cfQuicActive === false ? "warn" : "info";
        chips.push({ label: "Protocol", value: cfProtocol, tone: protoTone });
      }
      if (cfReqQuic === true && cfQuicActive !== undefined) {
        chips.push({
          label: "QUIC",
          value: cfQuicActive ? "Active" : "Inactive",
          tone: cfQuicActive ? "ok" : "warn",
        });
      }
      if (cfReqPq === true && (cfPqActive !== undefined || cfPqStatus !== undefined)) {
        const pqVal =
          cfPqActive === true
            ? "Active"
            : cfPqStatus && cfPqStatus.toLowerCase() !== "unknown"
              ? cfPqStatus
              : "Inactive";
        chips.push({
          label: "Post-Quantum",
          value: pqVal,
          tone: cfPqActive === true ? "ok" : "warn",
        });
      }
      if (cfEdges.length > 0) {
        chips.push({ label: "Edges", value: truncateText(cfEdges.join(", "), 40) });
      }
    }
  }

  const hasDomainMetrics = matchedDomain || chips.length > 0 || bar !== undefined;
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
