import { describe, expect, test } from "vite-plus/test";
import { extractDomainMetrics } from "./EvidenceCard";

describe("extractDomainMetrics", () => {
  test("extracts Tailscale peer RTT and DERP fallback metrics including when status is present", () => {
    const res = extractDomainMetrics("network", {
      name: "node-b",
      status: "degraded",
      present: true,
      online: true,
      connection_mode: "derp",
      active_derp_relay: "tok",
      rtt_ms: 220,
      rtt_p90_ms: 260,
      rtt_max_ms: 290,
      high_rtt_streak: 3,
      derp_fallback_pct: 30,
      derp_samples: 3,
      derp_window_samples: 10,
    });

    expect(res.bar).toEqual({ label: "DERP Fallback", pct: 30, tone: "warn" });
    expect(res.chips).toEqual([
      { label: "RTT", value: "220 ms", tone: "warn" },
      { label: "RTT p90", value: "260 ms", tone: "warn" },
      { label: "RTT Max", value: "290 ms", tone: "warn" },
      { label: "High RTT Streak", value: "3", tone: "warn" },
      { label: "DERP Fallback", value: "30%", tone: "warn" },
      { label: "DERP Samples", value: "3/10" },
      { label: "DERP Relay", value: "tok", tone: "warn" },
      { label: "Status", value: "degraded" },
    ]);
  });

  test("computes Tailscale DERP fallback ratio from samples, supports relay alias, and ignores -1 sentinels", () => {
    const res = extractDomainMetrics("network", {
      rtt_ms: -1,
      rtt_p90_ms: -1,
      rtt_max_ms: -1,
      high_rtt_streak: -1,
      derp_fallback_pct: -1,
      derp_samples: 7,
      derp_window_samples: 10,
      relay: "sfo",
    });

    expect(res.bar).toEqual({ label: "DERP Fallback", pct: 70, tone: "crit" });
    expect(res.chips).toEqual([
      { label: "DERP Fallback", value: "70%", tone: "crit" },
      { label: "DERP Samples", value: "7/10" },
      { label: "DERP Relay", value: "sfo", tone: "warn" },
    ]);
  });

  test("extracts CI velocity fail/pass rates, run counts, queue/duration quantiles, and merged PRs with status present", () => {
    const res = extractDomainMetrics("ci", {
      provider: "github_actions",
      scope: "example/app",
      status: "warn",
      fail_rate_pct: 45,
      pass_rate_pct: 55,
      runs_total: 20,
      runs_failed: 9,
      runs_passed: 11,
      queue_wait_p90_secs: 420,
      duration_p90_secs: 1500,
      merged_prs_24h: 3,
    });

    expect(res.bar).toEqual({ label: "CI Fail Rate", pct: 45, tone: "crit" });
    expect(res.chips).toEqual([
      { label: "Fail Rate", value: "45%", tone: "crit" },
      { label: "Pass Rate", value: "55%", tone: "crit" },
      { label: "Failed Runs", value: "9/20", tone: "crit" },
      { label: "Queue p90", value: "7m", tone: "warn" },
      { label: "Duration p90", value: "25m", tone: "warn" },
      { label: "Merged PRs (24h)", value: "3", tone: "normal" },
      { label: "Status", value: "warn" },
    ]);
  });

  test("derives CI velocity rates from run counts and formats multi-unit durations", () => {
    const res = extractDomainMetrics("ci", {
      runs_total: 20,
      runs_passed: 15,
      runs_failed: 5,
      fail_rate_pct: -1,
      pass_rate_pct: -1,
      queue_wait_p90_secs: 95,
      duration_p90_secs: 4200,
      merged_prs_24h: 1,
      merged_prs_24h_warn_min: 3,
    });

    expect(res.bar).toEqual({ label: "CI Fail Rate", pct: 25, tone: "warn" });
    expect(res.chips).toEqual([
      { label: "Fail Rate", value: "25%", tone: "warn" },
      { label: "Pass Rate", value: "75%", tone: "warn" },
      { label: "Failed Runs", value: "5/20", tone: "warn" },
      { label: "Queue p90", value: "1m 35s", tone: "normal" },
      { label: "Duration p90", value: "1h 10m", tone: "crit" },
      { label: "Merged PRs (24h)", value: "1", tone: "warn" },
    ]);
  });

  test("extracts cloud spend formatted currency, ceiling bar, and spike multiplier with status present", () => {
    const res = extractDomainMetrics("budget", {
      provider: "aws",
      account: "prod",
      status: "critical",
      amount_cents: 12550,
      ceiling_cents: 10000,
      baseline_cents: 5000,
      currency: "USD",
      ceiling_pct: 126,
      spike_ratio_x100: 251,
    });

    expect(res.bar).toEqual({ label: "Spend Ceiling", pct: 126, tone: "crit" });
    expect(res.chips).toEqual([
      { label: "Spend", value: "$125.50", tone: "crit" },
      { label: "Ceiling", value: "$100.00" },
      { label: "Ceiling Used", value: "126%", tone: "crit" },
      { label: "Baseline", value: "$50.00" },
      { label: "Spike", value: "2.51x", tone: "warn" },
      { label: "Status", value: "critical" },
    ]);
  });

  test("formats non-USD cloud spend and computes ceiling/spike when precomputed fields are absent", () => {
    const res = extractDomainMetrics("budget", {
      amount_cents: 18005,
      ceiling_cents: 20000,
      baseline_cents: 6000,
      currency: "eur",
      ceiling_pct: -1,
      spike_ratio_x100: 0,
    });

    expect(res.bar).toEqual({ label: "Spend Ceiling", pct: 90, tone: "warn" });
    expect(res.chips).toEqual([
      { label: "Spend", value: "EUR 180.05", tone: "warn" },
      { label: "Ceiling", value: "EUR 200.00" },
      { label: "Ceiling Used", value: "90%", tone: "warn" },
      { label: "Baseline", value: "EUR 60.00" },
      { label: "Spike", value: "3.00x", tone: "crit" },
    ]);
  });

  test("extracts link quality Wi-Fi RSSI, signal, disconnects, and gateway metrics with status present", () => {
    const res = extractDomainMetrics("network", {
      interface: "wlan0",
      status: "degraded",
      wifi_checked: true,
      connected: true,
      has_rssi: true,
      rssi_dbm: -88,
      signal_pct: 15,
      disconnects_count: 5,
      gateway_checked: true,
      gateway_reachable: true,
      gateway_loss_pct: 25,
      gateway_rtt_ms: 140,
    });

    // Critical Wi-Fi signal takes bar priority over warn gateway loss.
    expect(res.bar).toEqual({ label: "Wi-Fi Signal", pct: 15, tone: "crit" });
    expect(res.chips).toEqual([
      { label: "RSSI", value: "-88 dBm", tone: "crit" },
      { label: "Signal", value: "15%", tone: "crit" },
      { label: "Disconnects", value: "5", tone: "warn" },
      { label: "Gateway", value: "Reachable", tone: "ok" },
      { label: "Gateway Loss", value: "25%", tone: "warn" },
      { label: "Gateway RTT", value: "140 ms", tone: "warn" },
      { label: "Status", value: "degraded" },
    ]);
  });

  test("avoids bogus RSSI/gateway chips when only gateway probe failed in Blood LinkQualityPayload", () => {
    const res = extractDomainMetrics("network", {
      interface: "wifi",
      wifi_checked: false,
      connected: true,
      has_rssi: false,
      rssi_dbm: 0,
      signal_pct: -1,
      disconnects_count: 0,
      gateway_checked: true,
      gateway_reachable: false,
      gateway_loss_pct: 100,
      gateway_rtt_ms: -1,
      gateway_error: "100% packet loss",
    });

    expect(res.bar).toEqual({ label: "Gateway Loss", pct: 100, tone: "crit" });
    expect(res.chips).toEqual([
      { label: "Gateway", value: "Unreachable", tone: "crit" },
      { label: "Gateway Loss", value: "100%", tone: "crit" },
      { label: "Gateway Error", value: "100% packet loss", tone: "crit" },
    ]);
  });

  test("extracts notification health channel, health, consecutive failures, and truncated error with status present", () => {
    const longErr = "webhook POST failed: " + "x".repeat(100);
    const res = extractDomainMetrics("availability", {
      channel: "webhook",
      healthy: false,
      consecutive_failures: 4,
      last_error: longErr,
      status: "failing",
    });

    expect(res.bar).toBeUndefined();
    expect(res.chips).toEqual([
      { label: "Channel", value: "webhook", tone: "info" },
      { label: "Health", value: "Failing", tone: "crit" },
      { label: "Consecutive Failures", value: "4", tone: "crit" },
      { label: "Last Error", value: longErr.slice(0, 77) + "...", tone: "crit" },
      { label: "Status", value: "failing" },
    ]);
  });

  test("uses warn tone for single notification failure with last_error", () => {
    const res = extractDomainMetrics("availability", {
      channel: "email",
      healthy: false,
      consecutive_failures: 1,
      last_error: "SMTP timeout",
    });

    expect(res.chips).toEqual([
      { label: "Channel", value: "email", tone: "info" },
      { label: "Health", value: "Failing", tone: "warn" },
      { label: "Consecutive Failures", value: "1", tone: "warn" },
      { label: "Last Error", value: "SMTP timeout", tone: "warn" },
    ]);
  });

  test("still runs primitive fallback when an unknown payload includes status", () => {
    const res = extractDomainMetrics("custom", {
      status: "degraded",
      queue_depth: 42,
      region: "us-west",
    });

    expect(res.bar).toBeUndefined();
    expect(res.chips).toEqual([
      { label: "Status", value: "degraded" },
      { label: "queue depth", value: "42" },
      { label: "region", value: "us-west" },
    ]);
  });
});
