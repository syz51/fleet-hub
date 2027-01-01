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
