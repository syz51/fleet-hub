# fleet-hub Design

## 1. Philosophy

`fleet-hub` is built around two principles:

1. **Exhaustive fact capture with change-diff history:** Collectors push granular, structured snapshots of hosts, services, versions, repos, schedules, profilers, backups, and security counters. Every payload is stored verbatim alongside its hash; whenever a payload hash changes, an immutable transition record is appended.
2. **Management-by-exception UI:** Humans should not scan dozens of green tiles to find one drifting container or silent job failure. The default web view shows **only active anomalies** (and an "All clear" summary when count is 0). Raw entity facts and transition history remain queryable via the inspector drawer and JSON API.

## 2. Public Software vs. Private Deployment Split

- **`syz51/fleet-hub` (public):** Blood `0.0.27` workspace (`workspace.blood`) separating `pkg/core` (shared models, TOML helpers, HTTP/query client), `pkg/collectors` (all collector implementations), `pkg/agent` (`fleet-agent` collector/query binary with zero SQLite/HTTP-server/UI dependencies), and `pkg/hub` (`fleet-hub` server, SQLite store, pure anomaly engine, embedded web UI, local+remote query/MCP), plus `config.example.toml` and hygiene checks. Zero private hostnames, tailnet domains, internal IPs, private repo names, or secrets.
- **Private infrastructure repo (e.g. `vps/infra/fleet-hub/`):** Live host deployment unit/Compose stack, real collector target lists, reverse-proxy / Tailscale Serve configuration, firewall rules, secret delivery, and backups.

## 3. Security Boundary

- Binds to `127.0.0.1` by default (loopback-only HTTP). External/tailnet TLS termination and identity enforcement are delegated to a battle-tested proxy (such as `tailscale serve`, nginx, or Traefik), avoiding unaudited pre-alpha TLS stacks.
- **Scoped Bearer Auth & Roles (`[auth]`):**
  - `admin` tokens may ingest for any host/source, perform anomaly mutations (`ack`/`snooze`/`resolve`), retire sources (`DELETE /v1/sources`), and read all endpoints.
  - `ingest` tokens may only call `POST /v1/ingest` and can be scoped to exact `hosts` (or trailing `*` wildcards), `host_prefixes`, and `source_prefixes`. Scoped ingest tokens are validated against top-level `host`, every per-fact `host`, existing `sources` ownership, and `replace_source = true` prune targets inside the write transaction, preventing cross-host writes or pruning as well as admin mutations.
  - `read` tokens grant read-only access to protected `GET`/`HEAD` endpoints and cannot ingest or mutate state.
  - Legacy single-token (`server.ingest_token_env`) and dual env-var (`server.ingest_token_envs`) configurations remain supported as `admin` tokens for smooth migration.
- **Zero-Downtime Rotation (`SIGHUP` & File Reload):**
  - Every token entry supports multiple simultaneous secrets (`tokens` / `token_envs`) for dual-token overlap.
  - Setting `auth.tokens_file` loads token rules from a separate TOML file (e.g., rendered by Vault Agent) and reloads atomically both on `SIGHUP` (which also re-reads `[auth]` in `--config`) and automatically when the file changes on disk (atomic rename, content edit, or symlink swap). Reload failures preserve the last known good policy and never fail open.
- **Optional Read Auth:**
  - `auth.require_read_auth = true` requires a `read` or `admin` bearer token on `GET /v1/anomalies`, `/v1/entities`, `/v1/entity`, `/v1/entities/{host}/{key}`, and `/v1/sources` (rejecting unauthenticated requests with `401` and `ingest`-only tokens with `403`).
  - `/v1/healthz` and `/metrics` remain independently configurable via `auth.protect_healthz` and `auth.protect_metrics` (default `false` for liveness/scrape probes), while `GET /` serves only the static HTML shell without opening SQLite.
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
| `host_resources` | CPU/load, RAM used/avail %, root disk used %, OOM kill count, kernel/OS, macOS runner AC/battery (`pmset`), Linux `/sys/class/power_supply/*` AC/battery/cycles/wear/health, `pmset` sleep policy, APFS local snapshot count | `resource_pressure` (disk >= 85% warn / >= 92% crit; RAM >= 90% warn; OOM delta > 0 crit; APFS local snapshot bloat), `runner_power` (unplugged AC / low battery), `battery_wear` (design-vs-full battery wear / kernel health fault / cycle count), `runner_sleep_policy` (power-management drift) |
| `service` / `service_state` | Unit/container/LaunchAgent/container-VM name, manager (`systemd`/`systemd-user`/`launchd`/`docker`/`colima`), status, healthy flag, optional `pid`, `exit_code`, `keep_alive`, `loaded`, `expected_stopped` | `service_unhealthy` (inactive/failed/crashed/unloaded/missing/unhealthy/restarting; skips allowlisted expected-stopped containers when cleanly stopped) |
| `tool_version` | Tool name, version string, host | `version_skew` (same tool differs across active hosts) |
| `os_updates` | Package manager (`apt`/`pacman`/`softwareupdate`), pending security/critical/total counts, restart flag, package list | `security_updates` (security or critical count > 0) |
| `vm_state` | On-demand VM name, runtime (`docker`/`libvirt`/`qemu`), running state & duration, storage NoCoW (`+C`) check, optional eval-license days left | `vm_leak`, `vm_nocow`, `vm_license` |
| `thermal_health` | CPU temperature (°C), Linux thermal throttle counts, RAPL powercap throttle state, macOS `pmset` speed/scheduler limits | `thermal_throttle` (overheating, thermal/RAPL throttle, or speed limit degradation) |
| `health_hook` | Hook name, category (`desktop`/`security`/`hardware`/`network`), healthy flag, severity, status, exit code, summary/detail | `health_hook` (UFW inactive, TCC permission denied, VNC/proxy/desktop daemon failures) |
| `profiler_finding` | Profiler code, severity (`RED`/`YELLOW`), subject, details | `profiler_anomaly` (`RED` -> critical, `YELLOW` -> warn) |
| `repo_state` | Repo slug, default branch SHA, open PR count, stalled PRs (>24h), failing CI count, dirty worktrees | `ci_failing`, `pr_stalled`, `worktree_hygiene` |
| `deploy_target` | Service name, repo slug, expected `main` SHA, live deployed SHA/digest | `deploy_drift` (`expected_sha != deployed_sha`) |
| `schedule_run` | Job ID, host, exit code, duration, warnings array, overdue flag | `schedule_failed`, `schedule_overdue`, `schedule_silent_warning` |
| `tailscale_status` / `tailscale_peer` | Tailscale backend state/health warnings, peer online & always-on status, direct vs active DERP relay mode, node key expiry timestamp | `tailscale_backend`, `tailscale_health`, `tailscale_peer_offline`, `tailscale_derp_relay`, `tailscale_key_expiry` |
| `backup_status` | Backup target, backend (`restic`/`json`/`path`), status, fixed `last_success_ts`, snapshot ID/count, max-age thresholds | `backup_failed`, `backup_stale` |
| `storage_pool` | Pool backend (`zfs`/`mount`/`object`/`json`), health state, used/quota/free bytes & %, optional `last_sync_ts` freshness | `storage_pool_unhealthy`, `storage_pool_quota`, `storage_pool_stale` |
| `sqlite_state` / `state_dir` | Metadata-only (`stat()`/`lstat()`) SQLite DB + `-wal` sizes and temp/state directory entry/stale/size counts | `state_bloat` (WAL/DB MB or directory entry/inode thresholds exceeded) |
| `runner_parity_tools` / `runner_parity_skills` / `config_sync` / `runner_parity_projects` | Non-interactive `PATH` tools, skill symlinks, direct/symlinked dotfiles/`config-sync` freshness & SHA, and runner `[projects]` git checkouts vs active/retired boards (with per-role exceptions) | `runner_parity_drift` (missing tools/skills/broken symlinks, stale/dirty/misaligned `config-sync` across hosts, missing/non-git/retired `[projects]` mappings) |
| `deploy_drift` | Container image digest, service build commit, or installed binary version vs configured `origin/main` or upstream release | `deploy_drift` (running version/digest/commit lags target) |
| `security_advisory` | Canonical CVE/GHSA/RUSTSEC/USN/DSA/AVG/MAL ID, aliases, sources, target, ecosystem, exact installed & fixed versions, exposure tier, CISA KEV / malware flags | `security_advisory` (exposure- & version-gated; KEV & malware always `critical`) |
| `container_image_drift` | Container name, image tag, live vs expected digest, base OS version & EOL status | `container_image_drift` (digest drift or outdated/EOL base OS) |
| `http_probe` | HTTP/HTTPS status code, latency, body marker match, TLS verification, and remote TLS cert `notAfter` days remaining (via system `curl`/`openssl`) | `http_probe_failed`, `http_probe_latency`, `tls_cert_expiry` |
| `cert_expiry` | Local client/mTLS/server X.509 certificate expiry (`notAfter`, days remaining, subject/issuer; strictly refuses private key paths) | `cert_expiry` (missing/invalid/expired or below warn/critical days remaining) |
| `auth_probe` | Non-secret CLI/OAuth auth probe status (e.g. `gh auth status`), exit code, optional expiry timestamp, strictly redacted summary | `auth_probe` (logged out, invalid/expired session, or approaching expiry) |
| `secret_delivery` | Vault `/v1/sys/health` seal/init/standby state, secret-agent unit health, and metadata-only (`stat()`/`lstat()`) rendered template freshness/size | `secret_delivery_vault`, `secret_delivery_agent`, `secret_delivery_template` |
| `postgres_health` | Read-only PostgreSQL readiness (`pg_isready`), DB size, active/total/max connections, dead-tuple ratio & autovacuum lag, optional backup restore-drill freshness marker | `postgres_down`, `postgres_connections`, `postgres_db_size`, `postgres_autovacuum`, `postgres_restore_drill` |
| `terraform_drift` | Read-only `terraform plan -detailed-exitcode` or `terraform show -json` summary per root (exit code, add/change/destroy/replace counts, sample resources, plan timestamp) | `terraform_error`, `terraform_drift`, `terraform_stale` |
| `static_expiry` | Declarative static expiry/renewal calendar (manual PATs/API keys, VPS renewals) and monthly bandwidth/traffic caps (`[[probe.expiry]]`, optional live `usage_file`) | `static_expiry`, `static_usage_cap`, `static_usage_stale`, `static_expiry_error` |
| `meta_process_compliance` | Active board-backed repo compliance (`AGENTS.md`/`GEMINI.md`, SHA-pinned `pull_request` CI, portable/unset `[lab.loop] home`, `config-sync` `repos.txt` parity, public-repo Tier-1 hygiene CI gate), skipping paused/closed/retired/inbox/owner-paced/unboarded/`local://` repos | `meta_process_compliance` (two-tier `active+autopilot` vs `active+manual`; defaults to `enforce_autopilot` mode — `warn` for `active+autopilot`, `info` warn-only for `active+manual`) |

## 6. Pure Deterministic Anomaly Engine

The evaluator is a pure Blood function taking `(snapshot_state, now_unix_secs, rules_config)` and returning the complete set of desired active anomaly findings keyed by `dedup_key`.

- **Reconciliation:**
  - Findings present in the evaluated set upsert into `anomalies`: new `dedup_key` inserts as `active`; previously `resolved` reopens as `active`; `acked` stays `acked` unless severity escalates (`warn` -> `critical`); `snoozed` reactivates automatically once `now >= snoozed_until` or on severity escalation.
  - Previously `active`/`acked`/`snoozed` rows absent from the evaluated set transition to `resolved` with `resolved_at = now`.
- **Staleness & retention background tick:** Any source where `now - last_seen_at > expected_interval_secs + stale_grace_secs` emits `source_stale:<source_id>` automatically on the server's periodic maintenance tick inside a single atomic `BEGIN IMMEDIATE` transaction (alongside snooze expiry and retention sweeps), keeping `GET /v1/healthz`, `/metrics`, and `/v1/anomalies` strictly read-only.

## 7. Staged Collector Roadmap

- **v0 (initial end-to-end slices):** Host/service/version/OS-update snapshot collector, deterministic profiler digest bridge, Git/GitHub PR + CI + deploy-drift collector.
- **v1+ (tracked as separate board tasks):** Prometheus/Alertmanager bridge, `agent-board` health/runs/asks collector, lockfile CVE/malware/USN/DSA security audit collector, host security log & nftables delta collector, cockpit session/worktree/silent-job-warning collector, Tailscale mesh & backup freshness collector, agent CLI/MCP query tool, Linux `x86_64` release packaging, and flapping/maintenance/digest notifications.
