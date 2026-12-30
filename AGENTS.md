# Agent & Contributor Guide (`fleet-hub`)

## Scope & Public Hygiene

- `syz51/fleet-hub` is a **public** open-source repository.
- Never commit private hostnames, Tailscale domains (`*.ts.net`), personal domains, private IPs, private repository names, or credentials/tokens. Use generic placeholders (`node-a`, `example/app`) in configs, docs, and tests.
- Run `python3 scripts/check_public_hygiene.py` before committing.

## Toolchain (Blood `0.0.27`)

Ensure `~/.blood/bin` is on `PATH`, then run the full local gate before pushing:

```sh
blood check
blood lint
blood test
blood build -o ./fleet-hub
```

Consult Blood's bundled offline reference when needed:
- `blood guide overview|std|language|ownership|effects|testing|traps`
- `~/.blood/default/share/skill/SKILL.md` and `pkg.sig`

## Work Tracking

- Track all work, bugs, follow-up collectors, and optimization targets on the **`fleet-hub`** board.
- Host-specific deployment configs and rollout tasks belong on the private infrastructure board (`vps`).
