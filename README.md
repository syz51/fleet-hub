# fleet-hub

**Track every granular detail across your fleet; show only what is anomalous or going wrong.**

`fleet-hub` is a centralized fleet observability hub built in [Blood](https://blood-lang.org/) (`anomalyco/blood` `v0.0.27`). Hosts, schedulers, profilers, and repo/CI adapters push structured snapshots and events into a single SQLite-backed store with automatic change-diff history. A pure, deterministic anomaly engine evaluates every signal continuously, and a minimal web UI renders **only active anomalies**—hiding healthy noise while keeping every underlying detail searchable and queryable via HTTP API for humans and coding agents.

## Why anomaly-only visibility?

Traditional dashboards drown real problems in dozens of green cards across multiple tabs, while soft operational drift (deploy lag, version skew across hosts, silent scheduled-job warnings, stalled PRs, stale collectors, profiler anomalies) ends up trapped in ad-hoc scripts or daily LLM checklists.

`fleet-hub` separates **collection** from **attention**:

1. **Collect everything:** Every host, service, package version, container digest, schedule, PR, and profiler finding is stored as a typed entity snapshot, with an append-only transition log whenever a payload changes.
2. **Silence is an anomaly:** Every source declares an `expected_interval_secs` heartbeat. If a collector stops reporting, `source_stale` fires automatically.
3. **Display only anomalies:** When the fleet is healthy, the web UI shows a calm **"All clear"** banner. When something breaks or drifts, it presents a tight, prioritized anomaly queue with elapsed time, evidence/diffs, and Ack/Snooze controls. Full entity state and change history live one click (or API call) away in the inspector.

## Workspace binaries

`fleet-hub` is a Blood `0.0.27` workspace (`workspace.blood`) producing two cleanly separated binaries backed by shared core libraries:

- **`fleet-hub` (`pkg/hub`, entry `fleet_hub.main`)** — Central observability server (`serve`, `init-db`, SQLite store, anomaly engine, HTTP/SSE server, auth, alerting, embedded web UI, plus local/remote `query`, `mcp`, and `source retire`).
- **`fleet-agent` (`pkg/agent`, entry `fleet_agent.main`)** — Lightweight collector & remote query CLI (`collect *`, remote `query --hub`, remote `mcp --hub`, remote `source retire --hub`) with **zero** dependency on `bsqlite`, `html`, HTTP server/SSE, anomaly engine, or embedded web UI assets.

## Quick start

Requires [Blood `0.0.27`](https://blood-lang.org/).

```sh
blood check
blood lint
blood test
blood build fleet_hub.main -o ./fleet-hub
blood build fleet_agent.main -o ./fleet-agent

# Start the central hub server:
./fleet-hub serve --config ./config.example.toml
# Or override specific flags directly:
./fleet-hub serve --port 9490 --db ./fleet-hub.db

# Collect a host snapshot from any node (dry-run prints the ingest JSON to stdout):
./fleet-agent collect host --host node-a --tool blood --tool restic --mount /var/lib/data --dry-run

# Retire a decommissioned collector source (via API from fleet-agent or API/local SQLite DB from fleet-hub):
./fleet-agent source retire --host node-a --source-id host@node-a --hub http://127.0.0.1:9490

# Query active anomalies, entity facts, recent diffs, or sources as compact bounded JSON:
./fleet-hub query anomalies --db ./fleet-hub.db
./fleet-hub query diff --db ./fleet-hub.db --since 3600 --limit 25
./fleet-agent query anomalies --hub http://127.0.0.1:9490

# Or start the read-only MCP stdio server for coding agents (local DB on hub, or remote HTTP via fleet-agent):
./fleet-hub mcp --db ./fleet-hub.db
./fleet-agent mcp --hub http://127.0.0.1:9490
```

Then open `http://127.0.0.1:9490/`.

### Container images (GHCR & multi-target Dockerfile)

The `Dockerfile` builds both binaries and provides `runtime-hub` (default `runtime` stage, backward-compatible) and `runtime-agent` targets:

```sh
docker build -t fleet-hub:local .
docker build --target runtime-agent -t fleet-agent:local .
```

Release tags publish `linux/amd64` multi-stage container images to GitHub Container Registry (`ghcr.io/syz51/fleet-hub:<tag>` and `:latest` for stable releases, with immutable `sha256` digest output in the Release workflow summary) alongside standalone `fleet-hub-linux-x86_64` and `fleet-agent-linux-x86_64` binaries:

```sh
docker run --rm -p 127.0.0.1:9490:9490 ghcr.io/syz51/fleet-hub:latest
# Or pin an immutable digest:
docker run --rm -p 127.0.0.1:9490:9490 ghcr.io/syz51/fleet-hub@sha256:<digest>
```

## Built-in collectors (`fleet-agent`)

- `fleet-agent collect host --host node-a [--hub URL] [--tool NAME]... [--mount PATH]... [--cgroup-slice NAME]... [--expect-io-scheduler DEV=SCHED]... [--expected-stopped NAME]... [--dry-run]` — OS kernel, primary + extra mount usage (macOS `/System/Volumes/Data`, free-GiB floors, inodes, Btrfs space), real memory/swap/OOM/load/runaway-CPU, Linux cgroup v2/PSI/block I/O scheduler drift, uptime-normalized Docker containers (with optional expected-stopped allowlist), `systemd` system and `--user` units/timers, pending OS updates (`apt`, Arch `pacman`/`checkupdates`, macOS `softwareupdate -l --no-scan`), and tool versions (with `--version` -> `version` fallback and commit SHA fidelity).
- `fleet-agent collect workstation [--config PATH] [--host node-a] [--hub URL] [--expected-stopped NAME]... [--watch-user-unit UNIT]... [--check-ufw] [--require-ac] [--no-power] [--dry-run]` — Full workstation, desktop automation host, and on-demand KVM/Docker VM collector: `systemd --user` units/timers, Arch/macOS/Debian OS updates, expected-stopped container allowlists, on-demand VM leak / Btrfs NoCoW (`+C`) / eval-license expiry checks, CPU thermal & RAPL / macOS `pmset` throttling, Linux `/sys/class/power_supply/*` AC-power & battery health/wear monitoring, UFW status, and configurable desktop/TCC/VNC/proxy health probe hooks.
- `fleet-agent collect schedule [--config PATH] [--host node-a] [--hub URL] [--launchd-prefix PREFIX]... [--launchd-label LABEL]... [--launchd-keepalive LABEL]... [--launchd-schedule LABEL]... [--macos-runner] [--linux-power] [--container-vm NAME]... [--systemd-user] [--systemd-unit UNIT]... [--systemd-timer TIMER]... [--timer-max-age-secs N] [--dry-run]` — Scheduled daemon, macOS/Linux always-on runner, and systemd timer collector: macOS `launchctl` LaunchAgent exit codes / KeepAlive PID liveness / unloaded-label checks, macOS runner AC power & battery (`pmset -g batt`), sleep-policy drift (`pmset -g`), container VM liveness (`colima` / `docker`), APFS local snapshot bloat (`tmutil listlocalsnapshots`), Linux `/sys/class/power_supply/*` AC-power & battery wear/health checks, and Linux `systemd` system/`--user` timers & oneshot/daemon units (failed exit results and overdue triggers).
- `fleet-agent collect profiler --host node-a --input PATH [--hub URL] [--dry-run]` — Fleet profiler Markdown, JSON, and `agentprof` JSONL digest bridge with stable semantic keys, collision disambiguation, and target-host attribution.
- `fleet-agent collect repo --host node-a [--repo example/app] [--branch main] [--path DIR] [--service NAME --deployed-sha SHA] [--hub URL] [--dry-run]` — Repo checkout hygiene, PR stall, default-branch HEAD CI (Check Runs, legacy Commit Statuses, and latest workflow runs), and deploy-drift collector.
- `fleet-agent collect security [--config PATH] [--host node-a] [--snapshot-file PATH | --snapshot-dir DIR] [--state-file PATH] [--hub URL] [--dry-run]` — Least-privilege read-only host security collector summarizing `sshd` anomalies (with scanner-noise suppression), Vault/Vault-Agent `401`/`403` denials, CI runner guard refusals, hub auth errors, and `nftables` + `ufw` unexpected drop deltas with strict secret redaction and zero-byte-open secret-path isolation (designed to consume output from the narrowly scoped Linux helper/textfile pattern in `deploy/fleet-hub-security-helper.*.example`).
- `fleet-agent collect security-audit [--config PATH] [--host node-a] [--repo [NAME=]PATH[:EXPOSURE]]... [--cargo-audit-json [NAME=]PATH]... [--bun-audit-json [NAME=]PATH]... [--dpkg-file PATH | --probe-dpkg] [--pacman-file PATH | --probe-pacman] [--softwareupdate-file PATH | --probe-softwareupdate] [--docker-images-file PATH | --probe-docker] [--kev-file PATH] [--usn-file PATH] [--dsa-file PATH] [--arch-file PATH] [--malware-file PATH] [--advisory-file PATH]... [--hub URL] [--dry-run]` — Lockfile CVE, malware advisory, OS security feed, and container image drift collector correlating `Cargo.lock` / `cargo-audit`, `bun.lock` / `bun audit`, `uv.lock` / PyPI, Blood `package.lock`, Ubuntu USN, Debian DSA, Arch Security Tracker (`pacman`), macOS `softwareupdate`, CISA KEV, GitHub malware advisories, and Docker base-OS/digest drift with exact version gating, exposure-tier gating, and canonical CVE/GHSA/RUSTSEC deduplication.
- `fleet-agent collect prometheus --host node-a [--alertmanager-url URL] [--prometheus-url URL] [--watchdog-name Watchdog] [--no-require-watchdog] [--ignore-job JOB]... [--hub URL] [--interval SECS] [--dry-run]` — Generic Prometheus & Alertmanager bridge collector polling Alertmanager `/api/v2/alerts` (active, silenced, inhibited) and Prometheus `/api/v1/targets` + `/api/v1/alerts`, deduplicating Watchdog heartbeats while surfacing missing Watchdog beats, down scrape targets, and unreachable endpoints as anomalies.
- `fleet-agent collect agent-board --host node-a [--board-bin board | --board-url URL] [--schedule-json PATH]... [--watch-log [HOST=]PATH]... [--deploy-train-json PATH] [--hub URL] [--dry-run]` — Polls `agent-board` server reachability, active/paused boards, failed/orphaned/stuck runs, open asks across active and paused boards, stale file leases, runner device capacity/offline/stale-heartbeat state (cross-checked against live `fleet-hub` host heartbeats), broken task blockers, schedule snapshots, cross-host `watch.log` WARN/ERROR storms, and deploy-train status; raises a critical outage anomaly when `agent-board` itself is unreachable.
- `fleet-agent collect budget [--config PATH] [--host node-a] [--input PATH]... [--token-json PATH]... [--ai-quota-json PATH]... [--ci-quota-json PATH]... [--cloud-budget-json PATH]... [--max-age-secs SECS] [--hub URL] [--dry-run]` — Ingests normalized daily/rolling token & cost totals per project/task/host (from generic profiler/board stats JSON), AI provider HTTP 429 bursts & quota exhaustion (e.g. Antigravity/Gemini), CI credit/minute headroom (GitHub Actions monthly minutes, CircleCI rolling credits), and cloud storage/egress/noncurrent-version/upload-cap utilization (e.g. COS noncurrent-version & egress spend, Google Drive 750 GB/day upload cap), surfacing spikes, low-headroom floors, and missing/stale telemetry in the anomaly queue.
- `fleet-agent collect mesh-storage [--config PATH] [--host node-a] [--always-on-peer NAME]... [--allow-derp-peer NAME]... [--tailscale-status-file PATH] [--restic-json [NAME=]PATH]... [--backup-json [NAME=]PATH]... [--backup-path NAME=PATH[:MAX_AGE]]... [--pool-json [NAME=]PATH]... [--pool-path NAME=PATH[:WARN:CRIT]]... [--zpool-file PATH | --probe-zpool] [--hub URL] [--dry-run]` — Tailscale mesh, backup freshness, and storage pool collector: monitors Tailscale backend health, offline/missing always-on peers (by name or tag), unexpected active DERP relays, expiring/expired node keys, backup freshness (`restic snapshots --json`, generic backup JSON, or marker file/directory mtimes), and storage pool health, quota utilization, and sync freshness (ZFS `zpool`, JSON pool reports, or local mounts).
- `fleet-agent collect drift [--config PATH] [--host NAME] [--role ROLE] [--sqlite [NAME=]PATH]... [--state-dir [NAME=]PATH]... [--require-tool NAME]... [--skill-dir DIR]... [--require-skill NAME]... [--config-sync-path DIR] [--config-sync-status PATH] [--runner-config PATH] [--active-boards-file PATH] [--terraform-json [ROOT=]PATH]... [--terraform-max-age-secs N] [--hub URL] [--dry-run]` — Local state growth, runner parity matrix, config-sync, deploy drift, and Terraform IaC drift collector: measures SQLite database/`-wal` sizes strictly via `stat()`/`lstat()` metadata and temp/state directory entry/inode bloat, evaluates a declarative Runner Parity Matrix with per-role exceptions (non-interactive shell `PATH` CLIs/toolchains, agent skill symlinks, direct or symlinked dotfiles/`config-sync` freshness and fleet-wide SHA alignment, and runner `[projects]` git checkouts vs active/retired boards), emits `deploy_drift` facts comparing running container digests/service commits/installed binaries against configured targets, and ingests read-only `terraform plan -detailed-exitcode` JSON/status summaries per root (`terraform_drift`) raising drift, plan-error, and stale-plan anomalies.
- `fleet-agent collect cockpit [--config PATH] [--host node-a] [--since 24h] [--worktree-root DIR]... [--schedule-config PATH] [--schedule-state-dir DIR] [--hub URL] [--dry-run]` — Read-only cockpit diagnostics collector querying `session-search`, `orca search`, git worktree roots, and `agent-schedule` run artifacts to detect stuck/failed sessions, repeated tool/hook error loops, stranded worktrees, and exit-0 jobs containing semantic warnings, with strict secret/path redaction and hard guards refusing off-limits raw cockpit SQLite DBs.
- `fleet-agent collect probe [--config PATH] [--host NAME] [--http [NAME=]URL]... [--cert [NAME=]PATH]... [--gh-auth] [--auth-file [NAME=]PATH]... [--vault-addr URL] [--vault-health-file PATH] [--secret-agent-unit UNIT] [--secret-template [NAME=]PATH[:MAX_AGE_SECS]]... [--postgres [NAME=]DSN]... [--postgres-file [NAME=]PATH]... [--expiry NAME=DATE]... [--expiry-file PATH]... [--hub URL] [--dry-run]` — Generic endpoint, credential/cert expiry, secret-delivery, PostgreSQL health, and static expiry/renewal calendar probe collector: probes HTTP/HTTPS health endpoints and remote TLS certificate expiry via system `curl`/`openssl`, inspects local client/mTLS X.509 certificate files via `openssl x509 -enddate` (strictly refusing private key paths), runs non-secret CLI/OAuth auth health probes (e.g. `gh auth status`) with strict token/secret redaction, checks Vault `/v1/sys/health` seal status / secret-agent units / rendered template freshness via `stat()`/`lstat()`, probes read-only PostgreSQL health (`pg_isready`, DB size, active/max connections, dead-tuple/autovacuum lag, optional restore-drill marker), and evaluates declarative static expiry/renewal calendars and monthly bandwidth/traffic caps (`[[probe.expiry]]`).
- `fleet-agent collect meta-process [--config PATH] [--host NAME] [--boards-file PATH | --board-bin PATH] [--repos-txt PATH] [--repo-root DIR]... [--public-repo SLUG]... [--exclude-board SLUG]... [--exclude-repo SLUG]... [--hub URL] [--dry-run]` — Meta-process compliance collector across active board-backed repositories only (skipping paused, closed/retired, inbox, owner-paced, unboarded, and `local://` repos), verifying `AGENTS.md`/`GEMINI.md` presence, active SHA-pinned `pull_request` CI, valid/unset `[lab.loop] home`, `config-sync` `repos.txt` parity, and public-repo Tier-1 hygiene CI gates with two-tier enforcement (`active+autopilot` enforced at `warn`, `active+manual` kept warn-only at `info`).

## HTTP API overview

| Method & Path | Purpose |
| --- | --- |
| `POST /v1/ingest` | Ingest a batch of typed facts/events + source heartbeat (optional bearer auth) |
| `GET /v1/anomalies` | List anomalies (defaults to `state=active`; SQL-filtered by `state`, `severity`, `category`, `host`, `limit`, `offset`) |
| `POST /v1/anomalies/{id}/ack` | Acknowledge an active anomaly |
| `POST /v1/anomalies/{id}/snooze` | Snooze an anomaly for a bounded duration |
| `POST /v1/anomalies/{id}/resolve` | Manually resolve an anomaly |
| `GET /v1/entities` | List tracked entities across hosts (SQL-filtered by `host`, `kind`, `source_id`, `q`, `limit`, `offset`) |
| `GET /v1/entity?host=H&key=K` | Inspect full granular payload + change-diff transition history for one entity (optional `source_id`, `limit`; also `/v1/entities/{host}/{key}` for slash-free keys) |
| `GET /v1/diffs` | List recent fleet-wide or filtered change-diff transitions (`host`, `key`, `source_id`, `kind`, `since_ts`, `limit`, `offset`) |
| `GET /v1/sources` | Inspect collector freshness and missed heartbeats |
| `DELETE /v1/sources?host=H&source_id=S` | Atomically retire a source, prune its entities, and resolve its open anomalies (optional bearer auth) |
| `GET /v1/events` | Real-time Server-Sent Events (`hello`, `fleet_delta`, `ping`) backed by Blood `http.SseHub` (supports Bearer read auth) |
| `GET /v1/healthz` | Liveness and store health check |
| `GET /metrics` | Prometheus exposition metrics for self-monitoring |
| `GET /` (and SPA routes `/fleet`, `/entities`, `/diffs`, `/sources`) | Anomaly-first web UI (Solid 2.0, TanStack DB/Router, Kobalte 2, Tailwind v4) served pre-gzipped from embedded binary assets or `--ui-dir` / `[server] ui_dir` static disk directory with `.gz` sidecars, `Vary: Accept-Encoding`, `ETag`/`304`, and CSP |

## Web UI Development & Packaging

Production assets are pre-gzipped and embedded in `pkg/hub/src/ui_assets.blood`, so `blood build fleet_hub.main -o ./fleet-hub` produces a self-contained single binary with zero runtime JS/Bun dependency (while `fleet-agent` has zero UI asset weight). To develop, rebuild embedded assets, or build a standalone `--ui-dir` static bundle under `web/`:

```sh
bun install --cwd web --frozen-lockfile
bun run --cwd web dev           # Vite+ HMR on :5173 proxying /v1/* to 127.0.0.1:9490
bun run --cwd web check         # TypeScript 7 (tsgo) + Oxlint
bun run --cwd web test          # Vitest unit tests
bun run --cwd web build:dist    # Vite+ production build + deterministic .gz sidecars in web/dist/ for --ui-dir
bun run --cwd web build:embed   # Vite+ (Rolldown) production build -> pkg/hub/src/ui_assets.blood + bundle profile
```

### Static `--ui-dir` deploys

For fast frontend-only deploys without recompiling the Blood binary, build `web/dist/` with `bun run --cwd web build:dist` (or `bun run scripts/embed_ui.ts --emit-gz [--dist-dir PATH]`) and point `fleet-hub serve --ui-dir /path/to/dist` (or `[server] ui_dir = "/path/to/dist"`) at the directory. Disk-served assets match embedded asset delivery:

- Pre-compressed `<file>.gz` sidecar negotiation when `Accept-Encoding: gzip` is sent (including SPA `index.html.gz` fallback for extensionless routes), falling back cleanly to uncompressed files when absent or rejected, with `Vary: Accept-Encoding`.
- Deterministic SHA-256 content `ETag` and `304 Not Modified` responses preserving `ETag`, `Cache-Control`, `Vary`, and security/CSP headers.
- Strict non-symlink `lstat` directory/file checks and `O_NOFOLLOW` bounded reads on both uncompressed files and `.gz` sidecars.

## Agent Query CLI & MCP

Coding agents and daily review jobs can inspect fleet state in a single read-only call (either directly against a local SQLite database opened read-only via `fleet-hub query --db` / `--config`, or against a remote hub via `fleet-agent query --hub` or `fleet-hub query --hub` with optional `FLEET_HUB_READ_TOKEN`):

- `fleet-hub|fleet-agent query anomalies [--state active|open|acked|snoozed|suppressed|resolved|all] [--severity ...] [--category ...] [--host ...] [--limit N] [--max-bytes N]`
- `fleet-hub|fleet-agent query entity [--host H --key K [--transitions-limit N] | --kind K --q SUBSTR] [--limit N] [--max-bytes N]`
- `fleet-hub|fleet-agent query diff [--host H] [--key K] [--kind K] [--source-id ID] [--since SECS | --since-ts EPOCH] [--limit N] [--max-bytes N]`
- `fleet-hub|fleet-agent query sources [--host H] [--source-id ID] [--stale-only] [--limit N] [--max-bytes N]`
- `fleet-hub mcp [--db PATH | --config PATH | --hub URL] [--token-env ENV] [--max-bytes N]` (or `fleet-agent mcp [--hub URL] [--token-env ENV] [--max-bytes N]` for remote-only hosts) — Read-only stdio MCP server exposing `fleet_anomalies`, `fleet_entity`, `fleet_diff`, and `fleet_sources` with `structuredContent`, compact JSON fallback text, and strict `max_bytes` output bounds (default `32768`, hard cap `262144`).

## Public vs. private deployment split

This repository contains strictly generic, open-source software and example configurations (`config.example.toml`). Host-specific deployment configs, live repo/host lists, Tailscale/reverse-proxy wiring, and ingest tokens belong in your private infrastructure repository—never commit private hostnames, tailnet domains, IPs, or credentials here.

Run the public-repo hygiene check locally:

```sh
python3 scripts/check_public_hygiene.py
```

## Documentation

- [Design & architecture](docs/DESIGN.md)
- [Agent & contributor guide](AGENTS.md)
- [Example configuration](config.example.toml)
