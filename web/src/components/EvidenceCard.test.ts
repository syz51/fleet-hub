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

  test("extracts kernel_health mismatch, reboot packages/reason, and suppresses -1 threshold sentinels", () => {
    const res = extractDomainMetrics("stability", {
      os_family: "linux",
      running_kernel: "6.12.1-arch1-1",
      installed_kernel: "6.12.4-arch1-1",
      kernel_package: "linux",
      kernel_mismatch: true,
      reboot_required: true,
      reboot_reason: "kernel updated on disk",
      reboot_packages: ["linux", "systemd", "glibc"],
      panic_count: 0,
      panic_burst_delta: 0,
      panic_burst_summary: "",
      panic_burst_warn: -1,
      panic_burst_critical: -1,
      error_log_source: "journalctl",
      error_burst_delta: 0,
      error_burst_summary: "",
      error_burst_warn: -1,
      error_burst_critical: -1,
    });

    expect(res.bar).toBeUndefined();
    expect(res.chips).toEqual([
      { label: "Kernel Mismatch", value: "6.12.1-arch1-1 -> 6.12.4-arch1-1", tone: "warn" },
      { label: "Reboot", value: "Required", tone: "warn" },
      { label: "Reboot Packages", value: "3 (linux, systemd, glibc)", tone: "warn" },
      { label: "Reboot Reason", value: "kernel updated on disk", tone: "warn" },
    ]);
  });

  test("extracts kernel_health panic burst and kernel error burst with semantic tones", () => {
    const res = extractDomainMetrics("stability", {
      os_family: "macos",
      running_kernel: "24.3.0",
      installed_kernel: "",
      kernel_mismatch: false,
      reboot_required: false,
      reboot_packages: [],
      panic_count: 4,
      panic_burst_delta: 3,
      panic_burst_summary: "panic-2027-01-01.ips (watchdog timeout)",
      panic_burst_warn: -1,
      panic_burst_critical: -1,
      error_log_source: "DiagnosticReports",
      error_burst_delta: 8,
      error_burst_summary: "IOKit reset failed",
      error_burst_warn: 5,
      error_burst_critical: 20,
    });

    expect(res.bar).toBeUndefined();
    expect(res.chips).toEqual([
      { label: "Kernel", value: "24.3.0" },
      { label: "Panic Burst", value: "+3", tone: "crit" },
      { label: "Panics", value: "4", tone: "crit" },
      { label: "Panic Summary", value: "panic-2027-01-01.ips (watchdog timeout)", tone: "crit" },
      { label: "Error Burst", value: "+8", tone: "warn" },
      { label: "Log Source", value: "DiagnosticReports", tone: "info" },
      { label: "Error Summary", value: "IOKit reset failed", tone: "warn" },
    ]);
  });

  test("extracts macos_security_posture only when *_checked is true, plus XProtect version/age and TCC failures", () => {
    const now = 1_800_000_000;
    const res = extractDomainMetrics(
      "security",
      {
        filevault_checked: true,
        filevault_enabled: false,
        filevault_status: "off",
        firewall_checked: true,
        firewall_enabled: true,
        firewall_state: 2,
        firewall_stealth_checked: true,
        firewall_stealth_enabled: false,
        firewall_status: "block_all",
        xprotect_checked: true,
        xprotect_version: "5284",
        xprotect_updated_at: now - 45 * 86400,
        mrt_version: "",
        mrt_updated_at: 0,
        xprotect_max_age_days: 30,
        tcc_checks: [
          { name: "screen-capture", permission: "ScreenCapture", granted: false, status: "denied", severity: "warn" },
          { name: "full-disk", permission: "FullDiskAccess", granted: true, status: "ok", severity: "warn" },
        ],
        tcc_failed_count: 1,
      },
      now,
    );

    expect(res.bar).toBeUndefined();
    expect(res.chips).toEqual([
      { label: "FileVault", value: "Off", tone: "crit" },
      { label: "Firewall", value: "Block All", tone: "ok" },
      { label: "Stealth", value: "Disabled", tone: "normal" },
      { label: "XProtect", value: "5284", tone: "info" },
      { label: "XProtect Age", value: "45d", tone: "warn" },
      { label: "TCC Failed", value: "1/2", tone: "warn" },
      { label: "TCC Hooks", value: "screen-capture", tone: "warn" },
    ]);
  });

  test("suppresses unchecked macos_security_posture fields and firewall_state -1 sentinel", () => {
    const res = extractDomainMetrics("security", {
      filevault_checked: false,
      filevault_enabled: false,
      filevault_status: "off",
      firewall_checked: false,
      firewall_enabled: false,
      firewall_state: -1,
      firewall_stealth_checked: false,
      firewall_stealth_enabled: false,
      xprotect_checked: false,
      xprotect_version: "",
      xprotect_updated_at: 0,
      tcc_checks: [],
      tcc_failed_count: 0,
    });

    expect(res.bar).toBeUndefined();
    expect(res.chips).toEqual([]);
  });

  test("suppresses temp_c = -1 sentinel on DiskSmartPayload and renders SMART chips and wear bar", () => {
    const res = extractDomainMetrics("hardware", {
      device: "/dev/nvme0n1",
      model: "NVMe Example 1TB",
      source: "smartctl",
      health_passed: false,
      critical_warning: 1,
      percentage_used: 96,
      available_spare: 8,
      available_spare_threshold: 10,
      media_errors: 4,
      unsafe_shutdowns: 12,
      unsafe_shutdowns_delta: 2,
      temp_c: -1,
      smart_wear_warn_pct: -1,
      smart_wear_critical_pct: -1,
      smart_spare_warn_pct: -1,
      smart_spare_critical_pct: -1,
      smart_temp_warn_c: -1,
      smart_temp_critical_c: -1,
      smart_unsafe_shutdowns_warn: -1,
      smart_unsafe_shutdowns_critical: -1,
      detail: "",
    });

    expect(res.bar).toEqual({ label: "SSD Wear", pct: 96, tone: "crit" });
    expect(res.chips.find((c) => c.label === "Temp")).toBeUndefined();
    expect(res.chips).toEqual([
      { label: "SMART Health", value: "Failed", tone: "crit" },
      { label: "Critical Warning", value: "1", tone: "crit" },
      { label: "Wear", value: "96%", tone: "crit" },
      { label: "Available Spare", value: "8%", tone: "crit" },
      { label: "Media Errors", value: "4", tone: "crit" },
      { label: "Unsafe Shutdowns", value: "+2", tone: "warn" },
    ]);
  });

  test("renders valid DiskSmartPayload temp_c with SMART temperature thresholds and ignores other -1 sentinels", () => {
    const res = extractDomainMetrics("hardware", {
      device: "/dev/nvme0n1",
      health_passed: true,
      percentage_used: -1,
      available_spare: -1,
      media_errors: 0,
      unsafe_shutdowns_delta: 0,
      temp_c: 74,
      smart_temp_warn_c: -1,
      smart_temp_critical_c: -1,
    });

    expect(res.bar).toBeUndefined();
    expect(res.chips).toEqual([
      { label: "Temp", value: "74°C", tone: "warn" },
      { label: "SMART Health", value: "Passed", tone: "ok" },
    ]);
  });

  test("extracts btrfs_health error counters and snapper usage while suppressing -1 sentinels", () => {
    const res = extractDomainMetrics("hardware", {
      mount: "/",
      device_count: 1,
      write_io_errs: 1,
      read_io_errs: 2,
      flush_io_errs: 0,
      corruption_errs: 1,
      generation_errs: 0,
      total_errs: 4,
      snapper_config: "root",
      snapper_snapshots: 64,
      snapper_used_mib: 61440,
      snapper_warn_count: -1,
      snapper_critical_count: -1,
      snapper_warn_gib: -1,
      snapper_critical_gib: -1,
    });

    expect(res.bar).toBeUndefined();
    expect(res.chips).toEqual([
      { label: "Btrfs Errors", value: "4", tone: "crit" },
      { label: "Corruption Errors", value: "1", tone: "crit" },
      { label: "I/O Errors", value: "3", tone: "warn" },
      { label: "Snapshots", value: "64", tone: "warn" },
      { label: "Snapper Used", value: "60 GiB", tone: "warn" },
    ]);

    const onlyBtrfs = extractDomainMetrics("hardware", {
      mount: "/data",
      total_errs: 2,
      corruption_errs: 0,
      write_io_errs: 2,
      snapper_snapshots: -1,
      snapper_used_mib: -1,
      snapper_warn_count: -1,
      snapper_critical_count: -1,
    });
    expect(onlyBtrfs.chips).toEqual([
      { label: "Btrfs Errors", value: "2", tone: "warn" },
      { label: "I/O Errors", value: "2", tone: "warn" },
    ]);
  });

  test("extracts clock_sync synchronized/offset_ms/stratum and suppresses -1 sentinels", () => {
    const drifted = extractDomainMetrics("hardware", {
      source: "chronyc",
      synchronized: true,
      ntp_active: true,
      offset_ms: -1250,
      has_offset: true,
      stratum: 3,
      reference: "192.0.2.1",
      warn_offset_ms: -1,
      critical_offset_ms: -1,
    });

    expect(drifted.bar).toBeUndefined();
    expect(drifted.chips).toEqual([
      { label: "NTP Sync", value: "Synced", tone: "ok" },
      { label: "Clock Offset", value: "-1250 ms", tone: "crit" },
      { label: "Stratum", value: "3", tone: "normal" },
      { label: "Reference", value: "192.0.2.1" },
      { label: "Source", value: "chronyc", tone: "info" },
    ]);

    const unsynced = extractDomainMetrics("hardware", {
      source: "timedatectl",
      synchronized: false,
      ntp_active: false,
      offset_ms: 0,
      has_offset: false,
      stratum: -1,
      warn_offset_ms: -1,
      critical_offset_ms: -1,
    });
    expect(unsynced.chips).toEqual([
      { label: "NTP Sync", value: "Unsynced", tone: "warn" },
      { label: "NTP Service", value: "Inactive", tone: "warn" },
      { label: "Source", value: "timedatectl", tone: "info" },
    ]);
  });

  test("extracts postgres_health ready, connections bar, dead tuples, autovacuum lag, and restore drill", () => {
    const res = extractDomainMetrics("database", {
      name: "primary",
      database: "app",
      ready: true,
      active_connections: 42,
      total_connections: 96,
      max_connections: 100,
      connections_used_pct: 96,
      dead_tuple_pct: 28,
      worst_dead_tuple_table: "public.events",
      autovacuum_lag_secs: 100800,
      restore_drill_checked: true,
      restore_drill_ok: true,
      restore_drill_age_secs: 3_024_000,
      conn_warn_pct: 0,
      conn_critical_pct: 0,
    });

    expect(res.bar).toEqual({ label: "Connections", pct: 96, tone: "crit" });
    expect(res.chips).toEqual([
      { label: "Ready", value: "Ready", tone: "ok" },
      { label: "Connections", value: "96/100 (96%)", tone: "crit" },
      { label: "Active Conns", value: "42" },
      { label: "Dead Tuples", value: "28% (public.events)", tone: "warn" },
      { label: "Autovacuum Lag", value: "1d 4h", tone: "warn" },
      { label: "Restore Drill", value: "OK", tone: "ok" },
      { label: "Restore Drill Age", value: "35d", tone: "warn" },
    ]);
  });

  test("suppresses postgres_health -1 sentinels and unchecked restore drill defaults when unreachable", () => {
    const res = extractDomainMetrics("database", {
      name: "primary",
      database: "app",
      ready: false,
      ready_detail: "connection refused",
      connections_used_pct: -1,
      dead_tuple_pct: -1,
      autovacuum_lag_secs: -1,
      restore_drill_checked: false,
      restore_drill_ok: true,
      restore_drill_age_secs: -1,
      error: "",
    });

    expect(res.bar).toBeUndefined();
    expect(res.chips).toEqual([
      { label: "Ready", value: "Unavailable", tone: "crit" },
      { label: "Detail", value: "connection refused", tone: "crit" },
    ]);

    const failedDrill = extractDomainMetrics("database", {
      name: "primary",
      ready: true,
      connections_used_pct: -1,
      dead_tuple_pct: -1,
      autovacuum_lag_secs: -1,
      restore_drill_checked: true,
      restore_drill_ok: false,
      restore_drill_age_secs: -1,
      restore_drill_error: "pg_restore checksum mismatch",
    });

    expect(failedDrill.chips).toEqual([
      { label: "Ready", value: "Ready", tone: "ok" },
      { label: "Restore Drill", value: "Failed", tone: "crit" },
      { label: "Drill Error", value: "pg_restore checksum mismatch", tone: "crit" },
    ]);
  });
});
