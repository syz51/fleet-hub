# Agent & Contributor Guide (`fleet-hub`)

## Scope & Public Hygiene

- `syz51/fleet-hub` is a **public** open-source repository.
- Never commit private hostnames, Tailscale domains (`*.ts.net`), personal domains, private IPs, private repository names, or credentials/tokens. Use generic placeholders (`node-a`, `example/app`) in configs, docs, and tests.
- Run `python3 scripts/check_public_hygiene.py` before committing.

## Workspace Layout (`workspace.blood`)

The repository is a Blood `0.0.27` workspace producing two cleanly separated binaries:

- `pkg/core` (`fleet_core`): shared data models, TOML/config validation helpers, HTTP ingest/query/retire client helpers, remote query packing/CLI, and version constant.
- `pkg/collectors` (`fleet_collectors`): all `collect *` collector modules and CLI argument parsing/dispatch (zero dependency on `bsqlite`, `html`, `http`, or UI assets).
- `pkg/agent` (`fleet_agent`, entry `fleet_agent.main`): lightweight `fleet-agent` binary (`collect *`, remote `query`, remote `mcp`, remote `source retire`).
- `pkg/hub` (`fleet_hub`, entry `fleet_hub.main`): central `fleet-hub` server binary (`serve`, `init-db`, SQLite store, anomaly engine, HTTP/SSE server, auth, alerting, embedded web UI in `pkg/hub/src/ui_assets.blood`, local+remote `query`, `mcp`, and `source retire`).

## Toolchain (Blood `0.0.27`)

Ensure `~/.blood/bin` is on `PATH`, then run the full local gate before pushing:

```sh
blood check
blood lint
blood test
blood build fleet_hub.main -o ./fleet-hub
blood build fleet_agent.main -o ./fleet-agent
```

When changing files under `web/`, rebuild and verify embedded UI assets:

```sh
bun run --cwd web build:embed
bun run --cwd web embed:check
```

Consult Blood's bundled offline reference when needed:
- `blood guide overview|std|language|ownership|effects|testing|traps`
- `~/.blood/default/share/skill/SKILL.md` and `pkg.sig`

## Work Tracking

- Track all work, bugs, follow-up collectors, and optimization targets on the **`fleet-hub`** board.
- Host-specific deployment configs and rollout tasks belong on the private infrastructure board (`vps`).
