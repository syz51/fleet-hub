# fleet-hub Design

## 1. Philosophy

`fleet-hub` is built around two principles:

1. **Exhaustive fact capture with change-diff history:** Collectors push granular, structured snapshots of hosts, services, versions, repos, schedules, profilers, backups, and security counters. Every payload is stored verbatim alongside its hash; whenever a payload hash changes, an immutable transition record is appended.
2. **Management-by-exception UI:** Humans should not scan dozens of green tiles to find one drifting container or silent job failure. The default web view shows **only active anomalies** (and an "All clear" summary when count is 0). Raw entity facts and transition history remain queryable via the inspector drawer and JSON API.

## 2. Public Software vs. Private Deployment Split

- **`syz51/fleet-hub` (public):** Generic Blood server, SQLite store, pure anomaly engine, generic collector scripts/binaries, minimal HTML UI, `config.example.toml`, and hygiene checks. Zero private hostnames, tailnet domains, internal IPs, private repo names, or secrets.
- **Private infrastructure repo (e.g. `vps/infra/fleet-hub/`):** Live host deployment unit/Compose stack, real collector target lists, reverse-proxy / Tailscale Serve configuration, firewall rules, secret delivery, and backups.

## 3. Security Boundary

- Binds to `127.0.0.1` by default (loopback-only HTTP). External/tailnet TLS termination and identity enforcement are delegated to a battle-tested proxy (such as `tailscale serve`, nginx, or Traefik), avoiding unaudited pre-alpha TLS stacks.
- Optional bearer token authentication (`FLEET_HUB_INGEST_TOKEN`) protects `POST /v1/ingest` and mutation endpoints (`ack`/`snooze`/`resolve`).
- Request bodies are strictly size-bounded (`max_body = 1 MiB`) and rejected cleanly on malformed JSON.

## 4. Storage Model (`bsqlite`)

Stored in a single SQLite 3 database managed by Blood's native `bsqlite` package (`PRAGMA journal_mode=WAL`, `PRAGMA synchronous=NORMAL`, schema initialized/migrated once at startup, and read-only SQLite handles for `GET`/`HEAD` requests):

- **`sources`**: `(source_id PRIMARY KEY, host, expected_interval_secs, last_seen_at, last_status, meta_json)`
  - Tracks every registered collector and its heartbeat deadline.
- **`entities`**: `(host, source_id, entity_key, PRIMARY KEY (host, source_id, entity_key), kind, payload_json, payload_hash, first_seen_at, last_seen_at, updated_at)`
  - Holds the latest full granular detail for every tracked object across the fleet, scoped by `source_id` so multiple collectors on the same host never overwrite or prune each other's entities on `replace_source: true`.
- **`transitions`**: `(id INTEGER PRIMARY KEY AUTOINCREMENT, host, source_id, entity_key, kind, prev_hash, next_hash, prev_payload_json, next_payload_json, changed_at)`
  - Append-only diff history written **only** when `payload_hash` changes, keeping steady-state 60-second heartbeats nearly zero-cost in storage.
- **`anomalies`**: `(id INTEGER PRIMARY KEY AUTOINCREMENT, dedup_key UNIQUE, severity, category, host, entity_key, title, summary, evidence_json, state, first_seen_at, last_seen_at, resolved_at, acked_at, snoozed_until)`
  - Normalized lifecycle table (`active` | `acked` | `snoozed` | `resolved`), queried with SQL-side `WHERE` predicates and bounded `LIMIT`/`OFFSET`.

## 5. Universal Ingest Envelope (`POST /v1/ingest`)

```json
{
  "source_id": "host-snapshot@node-a",
  "host": "node-a",
  "expected_interval_secs": 300,
  "observed_at": 1767000000,
  "facts": [
    {
      "entity_key": "service/docker:app",
      "kind": "service",
      "payload": {
        "name": "app",
        "manager": "docker",
        "status": "running",
        "healthy": true,
        "image_digest": "sha256:..."
      }
    }
  ]
}
```

### Standard `kind` schemas (v0)

| `kind` | Granular details tracked | Anomaly rules triggered |
| --- | --- | --- |
| `host_resources` | CPU/load, RAM used/avail %, root disk used %, OOM kill count, kernel/OS | `resource_pressure` (disk >= 85% warn / >= 92% crit; RAM >= 90% warn; OOM delta > 0 crit) |
| `service` | Unit/container name, manager (`systemd`/`systemd-user`/`launchd`/`docker`), status, healthy flag, optional `expected_stopped` flag | `service_unhealthy` (inactive/failed/unhealthy/restarting; skips allowlisted expected-stopped containers when cleanly stopped) |
| `tool_version` | Tool name, version string, host | `version_skew` (same tool differs across active hosts) |
| `os_updates` | Package manager (`apt`/`pacman`/`softwareupdate`), pending security/critical/total counts, restart flag, package list | `security_updates` (security or critical count > 0) |
| `vm_state` | On-demand VM name, runtime (`docker`/`libvirt`/`qemu`), running state & duration, storage NoCoW (`+C`) check, optional eval-license days left | `vm_leak`, `vm_nocow`, `vm_license` |
| `thermal_health` | CPU temperature (°C), Linux thermal throttle counts, RAPL powercap throttle state, macOS `pmset` speed/scheduler limits | `thermal_throttle` (overheating, thermal/RAPL throttle, or speed limit degradation) |
| `health_hook` | Hook name, category (`desktop`/`security`/`hardware`/`network`), healthy flag, severity, status, exit code, summary/detail | `health_hook` (UFW inactive, TCC permission denied, VNC/proxy/desktop daemon failures) |
| `profiler_finding` | Profiler code, severity (`RED`/`YELLOW`), subject, details | `profiler_anomaly` (`RED` -> critical, `YELLOW` -> warn) |
| `repo_state` | Repo slug, default branch SHA, open PR count, stalled PRs (>24h), failing CI count, dirty worktrees | `ci_failing`, `pr_stalled`, `worktree_hygiene` |
| `deploy_target` | Service name, repo slug, expected `main` SHA, live deployed SHA/digest | `deploy_drift` (`expected_sha != deployed_sha`) |
| `schedule_run` | Job ID, host, exit code, duration, warnings array, overdue flag | `schedule_failed`, `schedule_overdue`, `schedule_silent_warning` |

## 6. Pure Deterministic Anomaly Engine

The evaluator is a pure Blood function taking `(snapshot_state, now_unix_secs, rules_config)` and returning the complete set of desired active anomaly findings keyed by `dedup_key`.

- **Reconciliation:**
  - Findings present in the evaluated set upsert into `anomalies`: new `dedup_key` inserts as `active`; previously `resolved` reopens as `active`; `acked` stays `acked` unless severity escalates (`warn` -> `critical`); `snoozed` reactivates automatically once `now >= snoozed_until` or on severity escalation.
  - Previously `active`/`acked`/`snoozed` rows absent from the evaluated set transition to `resolved` with `resolved_at = now`.
- **Staleness & retention background tick:** Any source where `now - last_seen_at > expected_interval_secs + stale_grace_secs` emits `source_stale:<source_id>` automatically on the server's periodic maintenance tick inside a single atomic `BEGIN IMMEDIATE` transaction (alongside snooze expiry and retention sweeps), keeping `GET /v1/healthz`, `/metrics`, and `/v1/anomalies` strictly read-only.

## 7. Staged Collector Roadmap

- **v0 (initial end-to-end slices):** Host/service/version/OS-update snapshot collector, deterministic profiler digest bridge, Git/GitHub PR + CI + deploy-drift collector.
- **v1+ (tracked as separate board tasks):** Prometheus/Alertmanager bridge, `agent-board` health/runs/asks collector, lockfile CVE/malware/USN/DSA security audit collector, host security log & nftables delta collector, cockpit session/worktree/silent-job-warning collector, Tailscale mesh & backup freshness collector, agent CLI/MCP query tool, Linux `x86_64` release packaging, and flapping/maintenance/digest notifications.
