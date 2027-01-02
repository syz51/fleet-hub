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

  test("suppresses -1 unknown sentinels in generic extractors for cycle_count, free_gib, size_bytes, latency_ms, and age_secs", () => {
    const withSentinels = extractDomainMetrics("hardware", {
      ac_online: true,
      cycle_count: -1,
      free_gib: -1,
      size_bytes: -1,
      latency_ms: -1,
      age_secs: -1,
    });
    expect(withSentinels.chips).toEqual([{ label: "AC Power", value: "Online", tone: "ok" }]);

    const withValid = extractDomainMetrics("stale", {
      cycle_count: 0,
      free_gib: 12,
      size_bytes: 2048,
      latency_ms: 42,
      age_secs: 180,
    });
    expect(withValid.chips).toEqual([
      { label: "Cycles", value: "0" },
      { label: "Free", value: "12 GiB" },
      { label: "Size", value: "2.0 KiB" },
      { label: "Latency", value: "42 ms" },
      { label: "Age", value: "3m", tone: "warn" },
    ]);
  });

  test("extracts security_logs anomalies, vault/ci_guard/hub totals, and suppresses -1 sentinels", () => {
    const res = extractDomainMetrics("security", {
      sshd_anomalies: 12,
      sshd_root_attempts: 4,
      sshd_password_accepts: 1,
      sshd_breakin_warnings: 0,
      sshd_fatal_errors: 0,
      vault_auth_denials_401: 2,
      vault_auth_denials_403: 1,
      vault_auth_total: 3,
      ci_guard_refusals: 10,
      hub_auth_errors_401: 4,
      hub_auth_errors_403: 0,
      hub_auth_total: 4,
      total_security_events: 29,
      suppressed_noise_total: 140,
      sshd_samples: ["Failed password for admin"],
    });

    expect(res.bar).toBeUndefined();
    expect(res.chips).toEqual([
      { label: "sshd Anomalies", value: "12", tone: "warn" },
      { label: "Vault Auth Denials", value: "3", tone: "warn" },
      { label: "CI Guard Refusals", value: "10", tone: "crit" },
      { label: "Hub Auth Errors", value: "4", tone: "warn" },
      { label: "Security Events", value: "29", tone: "crit" },
      { label: "Suppressed Noise", value: "140", tone: "info" },
    ]);

    const breakin = extractDomainMetrics("security", {
      sshd_anomalies: 2,
      sshd_breakin_warnings: 1,
      vault_auth_total: -1,
      ci_guard_refusals: -1,
      hub_auth_total: -1,
      total_security_events: 2,
      suppressed_noise_total: -1,
    });
    expect(breakin.chips).toEqual([
      { label: "sshd Anomalies", value: "2", tone: "crit" },
      { label: "Security Events", value: "2", tone: "crit" },
    ]);
  });

  test("extracts firewall_drops backend, ufw_checked-gated UFW status, and drop delta breakdowns", () => {
    const drops = extractDomainMetrics("security", {
      backend: "nftables+ufw",
      ufw_checked: false,
      ufw_active: true,
      nft_unexpected_drop_delta: 18,
      ufw_unexpected_drop_delta: 4,
      unexpected_drop_delta_total: 22,
      ufw_scanner_noise_suppressed: 50,
    });
    expect(drops.bar).toBeUndefined();
    expect(drops.chips).toEqual([
      { label: "Backend", value: "nftables+ufw", tone: "info" },
      { label: "Unexpected Drops", value: "+22", tone: "warn" },
      { label: "nft Drops", value: "+18", tone: "warn" },
      { label: "UFW Drops", value: "+4", tone: "normal" },
      { label: "Suppressed Noise", value: "50", tone: "info" },
    ]);

    const ufwInactive = extractDomainMetrics("security", {
      backend: "ufw",
      ufw_checked: true,
      ufw_active: false,
      nft_unexpected_drop_delta: -1,
      ufw_unexpected_drop_delta: 0,
      unexpected_drop_delta_total: 0,
    });
    expect(ufwInactive.chips).toEqual([
      { label: "Backend", value: "ufw", tone: "info" },
      { label: "UFW", value: "Inactive", tone: "crit" },
    ]);
  });

  test("extracts ci_quota inverted remaining_pct bar, headroom/paid_used/provider/period, and guards -1 sentinels", () => {
    const lowCrit = extractDomainMetrics("budget", {
      provider: "github_actions",
      account: "example-org",
      unit: "minutes",
      period: "monthly",
      total_quota: 2000,
      used: 1840,
      remaining: 160,
      remaining_pct: 8,
      paid_used: 25,
      max_age_secs: -1,
      remaining_warn_pct: -1,
      remaining_critical_pct: -1,
      remaining_warn_floor: -1,
      remaining_critical_floor: -1,
    });

    expect(lowCrit.bar).toEqual({ label: "CI Quota Remaining", pct: 8, tone: "crit" });
    expect(lowCrit.chips).toEqual([
      { label: "Remaining", value: "8%", tone: "crit" },
      { label: "Quota", value: "160/2000 minutes", tone: "crit" },
      { label: "Paid Used", value: "25 minutes", tone: "warn" },
      { label: "Provider", value: "github_actions", tone: "info" },
      { label: "Period", value: "monthly" },
    ]);

    // Computes remaining and remaining_pct from total_quota/used when -1 sentinels are set
    const derivedWarn = extractDomainMetrics("budget", {
      provider: "circleci",
      account: "example-org",
      unit: "credits",
      period: "monthly",
      total_quota: 1000,
      used: 850,
      remaining: -1,
      remaining_pct: -1,
      paid_used: 0,
      max_age_secs: -1,
      remaining_warn_pct: 20,
      remaining_critical_pct: 10,
      remaining_warn_floor: -1,
      remaining_critical_floor: -1,
    });
    expect(derivedWarn.bar).toEqual({ label: "CI Quota Remaining", pct: 15, tone: "warn" });
    expect(derivedWarn.chips).toEqual([
      { label: "Remaining", value: "15%", tone: "warn" },
      { label: "Quota", value: "150/1000 credits", tone: "warn" },
      { label: "Provider", value: "circleci", tone: "info" },
      { label: "Period", value: "monthly" },
    ]);

    // Telemetry missing suppresses -1 sentinels and numeric quota chips
    const missing = extractDomainMetrics("budget", {
      provider: "github_actions",
      account: "example-org",
      unit: "minutes",
      period: "monthly",
      total_quota: 0,
      used: 0,
      remaining: -1,
      remaining_pct: -1,
      paid_used: 0,
      max_age_secs: -1,
      telemetry_missing: true,
      telemetry_error: "HTTP 403",
      remaining_warn_pct: -1,
      remaining_critical_pct: -1,
    });
    expect(missing.bar).toBeUndefined();
    expect(missing.chips).toEqual([
      { label: "Telemetry", value: "Missing", tone: "warn" },
      { label: "Error", value: "HTTP 403", tone: "warn" },
      { label: "Provider", value: "github_actions", tone: "info" },
      { label: "Period", value: "monthly" },
    ]);
  });

  test("extracts cgroup_pressure slice, OOM/high/max deltas, and PSI memory/IO bar", () => {
    const res = extractDomainMetrics("resource", {
      slice: "agent-workers.slice",
      high_delta: 4,
      max_delta: 2,
      oom_kill_delta: 1,
      high_total: 10,
      max_total: 3,
      oom_kill_total: 1,
      psi_mem_some_pct: 32,
      psi_mem_full_pct: 22,
      psi_io_some_pct: 60,
      psi_io_full_pct: 55,
    });

    // Critical I/O PSI (55% >= 50%) beats warn memory PSI (22% >= 15%) for the bar.
    expect(res.bar).toEqual({ label: "I/O PSI", pct: 55, tone: "crit" });
    expect(res.chips).toEqual([
      { label: "Slice", value: "agent-workers.slice", tone: "info" },
      { label: "OOM Kills", value: "+1", tone: "crit" },
      { label: "memory.max Hits", value: "+2", tone: "warn" },
      { label: "memory.high Hits", value: "+4", tone: "warn" },
      { label: "Mem PSI (full)", value: "22%", tone: "warn" },
      { label: "I/O PSI (full)", value: "55%", tone: "crit" },
    ]);

    const psiSentinels = extractDomainMetrics("resource", {
      slice: "system.slice",
      high_delta: 0,
      max_delta: 0,
      oom_kill_delta: 0,
      psi_mem_full_pct: -1,
      psi_io_full_pct: -1,
    });
    expect(psiSentinels.bar).toBeUndefined();
    expect(psiSentinels.chips).toEqual([{ label: "Slice", value: "system.slice", tone: "info" }]);
  });

  test("extracts docker_disk_usage total_reclaimable_bytes and component breakdown", () => {
    const GiB = 1024 * 1024 * 1024;
    const res = extractDomainMetrics("resource", {
      images_size_bytes: 12 * GiB,
      images_reclaimable_bytes: 8 * GiB,
      containers_size_bytes: 2 * GiB,
      containers_reclaimable_bytes: 1 * GiB,
      volumes_size_bytes: 5 * GiB,
      volumes_reclaimable_bytes: 0,
      build_cache_size_bytes: 15 * GiB,
      build_cache_reclaimable_bytes: 13 * GiB,
      total_size_bytes: 34 * GiB,
      total_reclaimable_bytes: 22 * GiB,
      total_reclaimable_mb: 22 * 1024,
    });

    expect(res.bar).toBeUndefined();
    expect(res.chips).toEqual([
      { label: "Reclaimable", value: "22 GiB", tone: "crit" },
      { label: "Docker Total", value: "34 GiB" },
      { label: "Images", value: "8.0 GiB" },
      { label: "Containers", value: "1.0 GiB" },
      { label: "Build Cache", value: "13 GiB" },
    ]);
  });

  test("extracts journald_usage from used_bytes or used_mb fallback and suppresses -1 sentinels", () => {
    const warn = extractDomainMetrics("resource", {
      used_bytes: 2 * 1024 * 1024 * 1024,
      used_mb: 2048,
    });
    expect(warn.bar).toBeUndefined();
    expect(warn.chips).toEqual([{ label: "Journald Used", value: "2.0 GiB", tone: "warn" }]);

    const critFromMb = extractDomainMetrics("resource", {
      used_bytes: -1,
      used_mb: 5120,
    });
    expect(critFromMb.chips).toEqual([{ label: "Journald Used", value: "5.0 GiB", tone: "crit" }]);

    const unknownSentinel = extractDomainMetrics("resource", {
      used_bytes: -1,
      used_mb: -1,
    });
    expect(unknownSentinel.chips).toEqual([]);
  });

  test("extracts repo_state CI failures, stalled PRs, and checkout/worktree hygiene drift", () => {
    const now = 1_800_000_000;
    const res = extractDomainMetrics(
      "hygiene",
      {
        repo: "example/app",
        default_branch: "main",
        default_sha: "abc1234",
        open_prs: 3,
        stalled_prs: 0,
        open_pr_updated_at: [now - 48 * 3600, now - 2 * 3600, now - 30 * 3600],
        failing_ci: 2,
        failing_checks: ["build", "lint"],
        dirty_main: true,
        stranded_worktrees: 2,
        unpushed_commits: 4,
        stale_branches: 3,
      },
      now,
    );

    expect(res.bar).toBeUndefined();
    expect(res.chips).toEqual([
      { label: "Failing CI", value: "2", tone: "warn" },
      { label: "Failing Checks", value: "build, lint", tone: "warn" },
      { label: "Stalled PRs", value: "2/3", tone: "warn" },
      { label: "Main Branch", value: "Dirty", tone: "warn" },
      { label: "Stranded Worktrees", value: "2", tone: "warn" },
      { label: "Unpushed Commits", value: "4", tone: "warn" },
      { label: "Stale Branches", value: "3", tone: "warn" },
    ]);
  });

  test("extracts vm_state runtime limit bar, running_secs vs max_running_secs, and checked-gated NoCoW and eval license", () => {
    const res = extractDomainMetrics("vm", {
      name: "win-build",
      runtime: "kvm",
      running: true,
      status: "running",
      running_secs: 21600,
      max_running_secs: 14400,
      storage_path: "/var/lib/libvirt/images/win-build.qcow2",
      nocow_checked: true,
      nocow_ok: false,
      nocow_detail: "missing +C flag",
      eval_license_checked: true,
      eval_license_days_left: 5,
      eval_license_warn_days: 14,
    });

    expect(res.bar).toEqual({ label: "VM Runtime Limit", pct: 150, tone: "warn" });
    expect(res.chips).toEqual([
      { label: "Runtime", value: "kvm", tone: "info" },
      { label: "VM State", value: "Running", tone: "warn" },
      { label: "Running", value: "6h / 4h", tone: "warn" },
      { label: "NoCoW (+C)", value: "Missing", tone: "warn" },
      { label: "NoCoW Detail", value: "missing +C flag", tone: "warn" },
      { label: "Eval License", value: "5d left", tone: "warn" },
      { label: "Status", value: "running" },
    ]);

    const expiredAndUnchecked = extractDomainMetrics("vm", {
      name: "dev-vm",
      runtime: "qemu",
      running: true,
      status: "running",
      running_secs: 32400,
      max_running_secs: 14400,
      nocow_checked: false,
      nocow_ok: false,
      eval_license_checked: true,
      eval_license_days_left: 0,
      eval_license_warn_days: 14,
    });
    expect(expiredAndUnchecked.bar).toEqual({ label: "VM Runtime Limit", pct: 225, tone: "crit" });
    expect(expiredAndUnchecked.chips).toEqual([
      { label: "Runtime", value: "qemu", tone: "info" },
      { label: "VM State", value: "Running", tone: "crit" },
      { label: "Running", value: "9h / 4h", tone: "crit" },
      { label: "Eval License", value: "Expired", tone: "crit" },
      { label: "Status", value: "running" },
    ]);

    const stoppedUnchecked = extractDomainMetrics("vm", {
      name: "idle-vm",
      runtime: "kvm",
      running: false,
      status: "shut off",
      running_secs: -1,
      max_running_secs: -1,
      nocow_checked: false,
      nocow_ok: true,
      eval_license_checked: false,
      eval_license_days_left: -1,
    });
    expect(stoppedUnchecked.bar).toBeUndefined();
    expect(stoppedUnchecked.chips).toEqual([
      { label: "Runtime", value: "kvm", tone: "info" },
      { label: "VM State", value: "Stopped", tone: "normal" },
      { label: "Status", value: "shut off" },
    ]);
  });

  test("extracts token_burn tokens/cost/spike vs thresholds, avoids cloud_spend collision, and suppresses -1 sentinels", () => {
    const res = extractDomainMetrics("budget", {
      scope: "example/app",
      scope_type: "project",
      window: "daily",
      tokens_total: 64_000_000,
      tokens_baseline: 20_000_000,
      cost_cents: 6200,
      cost_baseline_cents: 2000,
      currency: "USD",
      spike_ratio_x100: 320,
      max_age_secs: -1,
      telemetry_missing: false,
      telemetry_error: "",
      spike_warn_ratio_x100: -1,
      spike_critical_ratio_x100: -1,
      daily_tokens_warn: -1,
      daily_tokens_critical: -1,
      daily_cost_warn_cents: -1,
      daily_cost_critical_cents: -1,
    });

    expect(res.bar).toBeUndefined();
    // 3.20x is warn (< 400 token_burn crit, NOT cloud_spend's 300 crit) and appears only once.
    expect(res.chips).toEqual([
      { label: "Tokens", value: "64M / 20M", tone: "warn" },
      { label: "Cost", value: "$62.00 / $20.00", tone: "warn" },
      { label: "Spike", value: "3.20x", tone: "warn" },
      { label: "Scope", value: "example/app", tone: "info" },
      { label: "Window", value: "daily" },
    ]);

    const critPrecomputed = extractDomainMetrics("budget", {
      scope: "batch-eval",
      window: "rolling_24h",
      tokens_total: 0,
      tokens_baseline: 0,
      cost_cents: 18500,
      cost_baseline_cents: 0,
      currency: "EUR",
      spike_ratio_x100: 450,
      daily_cost_critical_cents: 15000,
      max_age_secs: -1,
    });
    expect(critPrecomputed.chips).toEqual([
      { label: "Cost", value: "EUR 185.00", tone: "crit" },
      { label: "Spike", value: "4.50x", tone: "crit" },
      { label: "Scope", value: "batch-eval", tone: "info" },
      { label: "Window", value: "rolling_24h" },
    ]);

    const missing = extractDomainMetrics("budget", {
      scope: "example/app",
      window: "daily",
      tokens_total: 0,
      tokens_baseline: 0,
      cost_cents: 0,
      spike_ratio_x100: 0,
      max_age_secs: -1,
      telemetry_missing: true,
      telemetry_error: "usage file missing",
      daily_tokens_warn: -1,
    });
    expect(missing.chips).toEqual([
      { label: "Telemetry", value: "Missing", tone: "warn" },
      { label: "Error", value: "usage file missing", tone: "warn" },
      { label: "Scope", value: "example/app", tone: "info" },
      { label: "Window", value: "daily" },
    ]);
  });

  test("extracts ai_quota bar, 429s, exhausted badge, provider/model/reset_at, and suppresses -1 sentinels", () => {
    // 93% is warn (< 95% default quota_critical_pct), proving generic pctFields (92% crit) does not preempt it.
    const warn = extractDomainMetrics("budget", {
      provider: "example-ai",
      model: "model-pro",
      exhausted: false,
      http_429_count: 8,
      quota_used_pct: 93,
      remaining_pct: 7,
      window_secs: 3600,
      reset_at: "2027-01-02T15:00:00Z",
      max_age_secs: -1,
      telemetry_missing: false,
      warn_429_count: -1,
      critical_429_count: -1,
      quota_warn_pct: -1,
      quota_critical_pct: -1,
    });

    expect(warn.bar).toEqual({ label: "AI Quota Used", pct: 93, tone: "warn" });
    expect(warn.chips).toEqual([
      { label: "Quota Used", value: "93%", tone: "warn" },
      { label: "Remaining", value: "7%", tone: "warn" },
      { label: "HTTP 429s", value: "8", tone: "warn" },
      { label: "Resets", value: "2027-01-02T15:00:00Z" },
      { label: "Provider", value: "example-ai", tone: "info" },
      { label: "Model", value: "model-pro" },
    ]);

    const exhaustedFromRem = extractDomainMetrics("budget", {
      provider: "example-ai",
      model: "model-fast",
      exhausted: true,
      http_429_count: 25,
      quota_used_pct: -1,
      remaining_pct: 0,
      max_age_secs: -1,
      warn_429_count: -1,
      critical_429_count: -1,
      quota_warn_pct: -1,
      quota_critical_pct: -1,
    });
    expect(exhaustedFromRem.bar).toEqual({ label: "AI Quota Used", pct: 100, tone: "crit" });
    expect(exhaustedFromRem.chips).toEqual([
      { label: "Quota", value: "Exhausted", tone: "crit" },
      { label: "Quota Used", value: "100%", tone: "crit" },
      { label: "HTTP 429s", value: "25", tone: "crit" },
      { label: "Provider", value: "example-ai", tone: "info" },
      { label: "Model", value: "model-fast" },
    ]);

    const missing = extractDomainMetrics("budget", {
      provider: "example-ai",
      model: "model-pro",
      exhausted: false,
      http_429_count: 0,
      quota_used_pct: -1,
      remaining_pct: -1,
      telemetry_missing: true,
      telemetry_error: "401 unauthorized",
      warn_429_count: -1,
    });
    expect(missing.bar).toBeUndefined();
    expect(missing.chips).toEqual([
      { label: "Telemetry", value: "Missing", tone: "warn" },
      { label: "Error", value: "401 unauthorized", tone: "warn" },
      { label: "Provider", value: "example-ai", tone: "info" },
      { label: "Model", value: "model-pro" },
    ]);
  });

  test("extracts cloud_budget used_pct bar, usage/limit, spend/budget, noncurrent_pct, and suppresses -1 sentinels", () => {
    // 93% is warn (< 95% default critical_pct), proving generic pctFields does not emit a duplicate Used chip or crit bar.
    const res = extractDomainMetrics("budget", {
      provider: "r2",
      resource: "backups-bucket",
      metric: "storage",
      unit: "gb",
      used: 930,
      limit: 1000,
      used_pct: 93,
      spend_cents: 4500,
      budget_cents: 5000,
      currency: "USD",
      noncurrent_gb: 600,
      noncurrent_pct: 65,
      max_age_secs: -1,
      telemetry_missing: false,
      warn_pct: -1,
      critical_pct: -1,
      spend_warn_cents: -1,
      spend_critical_cents: -1,
      noncurrent_warn_pct: -1,
      noncurrent_critical_pct: -1,
    });

    // Critical noncurrent (65% >= 60%) wins bar priority over warn storage used (93% < 95%).
    expect(res.bar).toEqual({ label: "Noncurrent Versions", pct: 65, tone: "crit" });
    expect(res.chips).toEqual([
      { label: "Used", value: "93%", tone: "warn" },
      { label: "Usage", value: "930/1000 gb", tone: "warn" },
      { label: "Spend", value: "$45.00 / $50.00", tone: "warn" },
      { label: "Noncurrent", value: "65% (600 GB)", tone: "crit" },
      { label: "Provider", value: "r2", tone: "info" },
      { label: "Resource", value: "backups-bucket" },
    ]);

    const derived = extractDomainMetrics("budget", {
      provider: "gdrive",
      resource: "daily-upload",
      metric: "upload_cap",
      unit: "gb",
      used: 720,
      limit: 750,
      used_pct: -1,
      spend_cents: 0,
      budget_cents: 0,
      noncurrent_gb: 0,
      noncurrent_pct: -1,
      max_age_secs: -1,
      warn_pct: -1,
      critical_pct: -1,
    });
    expect(derived.bar).toEqual({ label: "Cloud Budget", pct: 96, tone: "crit" });
    expect(derived.chips).toEqual([
      { label: "Used", value: "96%", tone: "crit" },
      { label: "Usage", value: "720/750 gb", tone: "crit" },
      { label: "Provider", value: "gdrive", tone: "info" },
      { label: "Resource", value: "daily-upload" },
    ]);
  });

  test("extracts backup_status backend, health, last_success_ts age, snapshot_count, gated integrity_ok, and error", () => {
    const now = 1_800_000_000;
    const failed = extractDomainMetrics(
      "backup",
      {
        name: "pg-nightly",
        backend: "restic",
        status: "failed",
        healthy: false,
        last_success_ts: now - 36 * 3600,
        snapshot_count: 14,
        max_age_secs: 86400,
        critical_age_secs: 172800,
        integrity_tracked: true,
        integrity_has_result: true,
        integrity_ok: false,
        error: "repository lock timeout",
      },
      now,
    );

    expect(failed.bar).toBeUndefined();
    expect(failed.chips).toEqual([
      { label: "Backend", value: "restic", tone: "info" },
      { label: "Health", value: "Failed", tone: "crit" },
      { label: "Last Success", value: "1d 12h ago", tone: "warn" },
      { label: "Snapshots", value: "14" },
      { label: "Integrity", value: "Failed", tone: "crit" },
      { label: "Error", value: "repository lock timeout", tone: "crit" },
      { label: "Status", value: "failed" },
    ]);

    // Untracked integrity with default integrity_ok=true and snapshot_count=-1 must not leak.
    const untracked = extractDomainMetrics(
      "backup",
      {
        name: "app-files",
        backend: "borg",
        status: "ok",
        healthy: true,
        last_success_ts: now - 1800,
        snapshot_count: -1,
        max_age_secs: 86400,
        integrity_tracked: false,
        integrity_has_result: false,
        integrity_ok: true,
        error: "",
      },
      now,
    );
    expect(untracked.chips).toEqual([
      { label: "Backend", value: "borg", tone: "info" },
      { label: "Health", value: "Healthy", tone: "ok" },
      { label: "Last Success", value: "30m ago", tone: "ok" },
      { label: "Status", value: "ok" },
    ]);

    // Tracked integrity without a result shows Unverified rather than leaking default integrity_ok=true.
    const unverified = extractDomainMetrics(
      "backup",
      {
        name: "db-archive",
        backend: "restic",
        status: "ok",
        healthy: true,
        last_success_ts: now - 3600,
        snapshot_count: -1,
        integrity_tracked: true,
        integrity_has_result: false,
        integrity_ok: true,
      },
      now,
    );
    expect(unverified.chips).toEqual([
      { label: "Backend", value: "restic", tone: "info" },
      { label: "Health", value: "Healthy", tone: "ok" },
      { label: "Last Success", value: "1h ago", tone: "ok" },
      { label: "Integrity", value: "Unverified", tone: "warn" },
      { label: "Status", value: "ok" },
    ]);
  });

  test("extracts storage_pool used_pct bar, capacity/free bytes, freshness_tracked sync age, and guards sentinels/journald", () => {
    const now = 1_800_000_000;
    const GiB = 1024 * 1024 * 1024;
    const res = extractDomainMetrics(
      "storage",
      {
        name: "tank",
        backend: "zfs",
        status: "degraded",
        healthy: false,
        used_bytes: 880 * GiB,
        quota_bytes: 1000 * GiB,
        free_bytes: 120 * GiB,
        used_pct: 88,
        warn_pct: 80,
        critical_pct: 92,
        free_warn_gib: 150,
        free_critical_gib: 50,
        freshness_tracked: true,
        last_sync_ts: now - 90_000,
        max_age_secs: 86400,
        critical_age_secs: 172800,
      },
      now,
    );

    expect(res.bar).toEqual({ label: "Pool Used", pct: 88, tone: "warn" });
    expect(res.chips).toEqual([
      { label: "Backend", value: "zfs", tone: "info" },
      { label: "Health", value: "Degraded", tone: "warn" },
      { label: "Used", value: "88%", tone: "warn" },
      { label: "Capacity", value: "880 GiB / 1000 GiB" },
      { label: "Free", value: "120 GiB", tone: "warn" },
      { label: "Last Sync", value: "1d 1h ago", tone: "warn" },
      { label: "Status", value: "degraded" },
    ]);

    // -1 sentinels and freshness_tracked=false must not emit bogus size/pct/sync chips or trigger journald_usage.
    const sentinels = extractDomainMetrics(
      "storage",
      {
        name: "cold-archive",
        backend: "rclone",
        status: "faulted",
        healthy: false,
        used_bytes: -1,
        quota_bytes: -1,
        free_bytes: -1,
        used_pct: -1,
        free_warn_gib: -1,
        free_critical_gib: -1,
        freshness_tracked: false,
        last_sync_ts: 0,
      },
      now,
    );
    expect(sentinels.bar).toBeUndefined();
    expect(sentinels.chips).toEqual([
      { label: "Backend", value: "rclone", tone: "info" },
      { label: "Health", value: "Unhealthy", tone: "crit" },
      { label: "Status", value: "faulted" },
    ]);
  });

  test("extracts sqlite_state db/wal sizes and wal_exists without colliding with postgres_health", () => {
    const bloated = extractDomainMetrics("resource", {
      name: "hub-state",
      path: "/var/lib/fleet-hub/state.db",
      exists: true,
      db_size_bytes: 768 * 1024 * 1024,
      db_size_mb: 768,
      wal_exists: true,
      wal_size_bytes: 300 * 1024 * 1024,
      wal_size_mb: 300,
      db_warn_mb: 512,
      db_critical_mb: 2048,
      wal_warn_mb: 64,
      wal_critical_mb: 256,
      error: "",
    });
    expect(bloated.bar).toBeUndefined();
    expect(bloated.chips).toEqual([
      { label: "DB Size", value: "768 MiB", tone: "warn" },
      { label: "WAL Size", value: "300 MiB", tone: "crit" },
      { label: "WAL", value: "Present", tone: "crit" },
    ]);

    const missing = extractDomainMetrics("resource", {
      name: "cache-db",
      path: "/var/lib/app/cache.db",
      exists: false,
      optional: false,
      db_size_bytes: 0,
      db_size_mb: 0,
      wal_exists: false,
      error: "permission denied",
    });
    expect(missing.chips).toEqual([
      { label: "DB File", value: "Missing", tone: "warn" },
      { label: "Error", value: "permission denied", tone: "warn" },
    ]);

    // Collision guard: postgres_health payload with db_size_mb must stay in postgres_health only.
    const pgWithSize = extractDomainMetrics("database", {
      name: "primary",
      database: "app",
      ready: true,
      connections_used_pct: 40,
      db_size_mb: 1024,
      db_size_warn_mb: 512,
    });
    expect(pgWithSize.chips.filter((c) => c.label === "DB Size")).toHaveLength(1);
    expect(pgWithSize.chips.find((c) => c.label === "WAL")).toBeUndefined();
  });

  test("extracts state_dir entry_count, stale_entry_count, total_mb, and truncated badge", () => {
    const bloated = extractDomainMetrics("resource", {
      name: "agent-tmp",
      path: "/var/tmp/agent-work",
      exists: true,
      entry_count: 2450,
      scanned_entries: 5000,
      stale_entry_count: 180,
      total_bytes: 1536 * 1024 * 1024,
      total_mb: 1536,
      truncated: true,
      entries_warn: 500,
      entries_critical: 2000,
      size_warn_mb: 1024,
      size_critical_mb: 4096,
      stale_entries_warn: 100,
      stale_entries_critical: 500,
      error: "",
    });

    expect(bloated.bar).toBeUndefined();
    expect(bloated.chips).toEqual([
      { label: "Entries", value: "2450", tone: "crit" },
      { label: "Stale Entries", value: "180", tone: "warn" },
      { label: "Dir Size", value: "1.5 GiB", tone: "warn" },
      { label: "Scan", value: "Truncated", tone: "warn" },
    ]);

    const missing = extractDomainMetrics("resource", {
      name: "spool",
      path: "/var/spool/app",
      exists: false,
      optional: false,
      entry_count: 0,
      stale_entry_count: 0,
      total_mb: 0,
      truncated: false,
      error: "stat failed",
    });
    expect(missing.chips).toEqual([
      { label: "Directory", value: "Missing", tone: "warn" },
      { label: "Error", value: "stat failed", tone: "warn" },
    ]);
  });

  test("extracts secret_delivery vault/agent gated on *_checked and rendered template counters", () => {
    const failing = extractDomainMetrics("security", {
      name: "prod-secrets",
      healthy: false,
      vault_checked: true,
      vault_reachable: true,
      vault_initialized: true,
      vault_sealed: true,
      agent_checked: true,
      agent_unit: "vault-agent.service",
      agent_active: false,
      agent_state: "failed",
      templates_checked: 4,
      templates_stale: 2,
      templates_missing: 1,
      templates_empty: 1,
    });

    expect(failing.bar).toBeUndefined();
    expect(failing.chips).toEqual([
      { label: "Vault", value: "Sealed", tone: "crit" },
      { label: "Secret Agent", value: "failed (vault-agent.service)", tone: "crit" },
      { label: "Templates Missing", value: "1", tone: "crit" },
      { label: "Templates Empty", value: "1", tone: "crit" },
      { label: "Templates Stale", value: "2", tone: "warn" },
    ]);

    // Unchecked vault/agent defaults must not leak chips.
    const templatesOnly = extractDomainMetrics("security", {
      name: "env-templates",
      healthy: true,
      vault_checked: false,
      vault_reachable: false,
      vault_sealed: true,
      agent_checked: false,
      agent_active: false,
      templates_checked: 3,
      templates_stale: 0,
      templates_missing: 0,
      templates_empty: 0,
    });
    expect(templatesOnly.chips).toEqual([{ label: "Templates", value: "3/3 fresh", tone: "ok" }]);
  });

  test("extracts cloudflared_probe HA connections, protocol, gated QUIC/post-quantum, and unreachable state", () => {
    const degraded = extractDomainMetrics("availability", {
      name: "edge-tunnel",
      healthy: false,
      metrics_reachable: true,
      ha_connections: 2,
      min_ha_connections: 4,
      critical_ha_connections: 1,
      protocol: "http2",
      quic_active: false,
      require_quic: true,
      post_quantum_active: false,
      post_quantum_status: "disabled",
      require_post_quantum: true,
      edge_locations: ["sjc", "lax"],
      error: "",
    });

    expect(degraded.bar).toBeUndefined();
    expect(degraded.chips).toEqual([
      { label: "HA Connections", value: "2/4", tone: "warn" },
      { label: "Protocol", value: "http2", tone: "warn" },
      { label: "QUIC", value: "Inactive", tone: "warn" },
      { label: "Post-Quantum", value: "disabled", tone: "warn" },
      { label: "Edges", value: "sjc, lax" },
    ]);

    // Optional QUIC / post-quantum disabled suppresses those chips; 0 HA is crit.
    const disconnectedOptional = extractDomainMetrics("availability", {
      name: "edge-tunnel",
      healthy: false,
      metrics_reachable: true,
      ha_connections: 0,
      min_ha_connections: 4,
      critical_ha_connections: 1,
      protocol: "quic",
      quic_active: false,
      require_quic: false,
      post_quantum_active: false,
      post_quantum_status: "unknown",
      require_post_quantum: false,
    });
    expect(disconnectedOptional.chips).toEqual([
      { label: "HA Connections", value: "0/4", tone: "crit" },
      { label: "Protocol", value: "quic", tone: "info" },
    ]);

    const unreachable = extractDomainMetrics("availability", {
      name: "edge-tunnel",
      healthy: false,
      metrics_reachable: false,
      ha_connections: 0,
      min_ha_connections: 4,
      error: "connection refused",
    });
    expect(unreachable.chips).toEqual([
      { label: "Metrics", value: "Unreachable", tone: "crit" },
      { label: "Error", value: "connection refused", tone: "crit" },
    ]);
  });

  test("does not hijack config_sync, static_expiry, agent_board_deploy_train, or notification_health payloads", () => {
    // Regression: ConfigSyncPayload serializes freshness_tracked/last_sync_at/last_sync_ts and must not trigger isStoragePool.
    const configSync = extractDomainMetrics("drift", {
      name: "dotfiles",
      role: "workstation",
      checkout_path: "/home/user/.dotfiles",
      resolved_path: "/home/user/.dotfiles",
      is_symlink: false,
      broken_symlink: false,
      healthy: false,
      status: "dirty",
      commit_sha: "abc1234",
      branch: "main",
      expected_sha: "def5678",
      upstream_sha: "def5678",
      dirty: true,
      check_dirty: true,
      align_across_hosts: true,
      freshness_tracked: true,
      last_sync_at: "2027-01-01T00:00:00Z",
      last_sync_ts: 1_798_761_600,
      max_age_secs: 86400,
      critical_age_secs: 172800,
      error: "uncommitted changes",
    });
    expect(configSync.bar).toBeUndefined();
    expect(configSync.chips.find((c) => c.label === "Last Sync")).toBeUndefined();
    expect(configSync.chips.find((c) => c.label === "Health")).toBeUndefined();
    expect(configSync.chips.some((c) => c.label === "checkout path" && c.value === "/home/user/.dotfiles")).toBe(true);
    expect(configSync.chips.some((c) => c.label === "Status" && c.value === "dirty")).toBe(true);

    // Regression: StaticExpiryPayload with has_usage=true, limit/used/provider, and warn_pct=0/critical_pct=0 must not trigger isCloudBudget.
    const staticExpiryUsage = extractDomainMetrics("budget", {
      name: "monthly-transfer",
      item_kind: "bandwidth_cap",
      provider: "example-isp",
      owner: "ops",
      auto_renew: false,
      has_expiry: false,
      expires_at: "",
      expires_ts: 0,
      has_usage: true,
      used: 960,
      limit: 1000,
      unit: "GB",
      used_pct: 96,
      period: "monthly",
      reset_day: 1,
      warn_pct: 0,
      critical_pct: 0,
      usage_observed_at: 1_800_000_000,
      usage_max_age_secs: 86400,
      severity: "",
      error: "",
    });
    expect(staticExpiryUsage.bar).toEqual({ label: "Used", pct: 96, tone: "crit" });
    expect(staticExpiryUsage.chips).toContainEqual({ label: "Used", value: "96%", tone: "crit" });
    expect(staticExpiryUsage.chips.find((c) => c.label === "Usage")).toBeUndefined();

    // Regression: AgentBoardDeployTrainPayload serializes last_success_at and must not trigger isBackupStatus.
    const deployTrain = extractDomainMetrics("deploy", {
      status: "failed",
      healthy: false,
      last_run_at: "2027-01-02T10:00:00Z",
      last_success_at: "2027-01-01T00:00:00Z",
      age_secs: -1,
      max_age_secs: 86400,
      failed_hosts_count: 2,
      failed_hosts_summary: "node-a, node-b",
      pending_commits: 5,
      error: "rollout failed",
      summary: "2 hosts failed",
    });
    expect(deployTrain.bar).toBeUndefined();
    expect(deployTrain.chips.find((c) => c.label === "Health")).toBeUndefined();
    expect(deployTrain.chips).toEqual([
      { label: "Status", value: "failed" },
      { label: "healthy", value: "false" },
      { label: "last run at", value: "2027-01-02T10:00:00Z" },
      { label: "last success at", value: "2027-01-01T00:00:00Z" },
      { label: "age secs", value: "-1" },
      { label: "max age secs", value: "86400" },
    ]);

    // Regression: NotificationHealthPayload serializes last_success_at and must not trigger isBackupStatus.
    const notifHealth = extractDomainMetrics("notification", {
      channel: "webhook",
      healthy: false,
      last_success_at: "2027-01-01T00:00:00Z",
      last_failure_at: "2027-01-02T10:00:00Z",
      consecutive_failures: 4,
      last_error: "502 bad gateway",
    });
    expect(notifHealth.chips.filter((c) => c.label === "Health")).toEqual([
      { label: "Health", value: "Failing", tone: "crit" },
    ]);
    expect(notifHealth.chips).toEqual([
      { label: "Channel", value: "webhook", tone: "info" },
      { label: "Health", value: "Failing", tone: "crit" },
      { label: "Consecutive Failures", value: "4", tone: "crit" },
      { label: "Last Error", value: "502 bad gateway", tone: "crit" },
    ]);
  });
});
