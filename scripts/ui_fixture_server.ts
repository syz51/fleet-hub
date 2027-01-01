#!/usr/bin/env bun
/**
 * Starts a compiled `fleet-hub` binary on a deterministic public-safe SQLite fixture
 * seeded via the live `/v1/ingest` HTTP API (generic hosts `node-a`, `node-b`, `node-c`,
 * `workstation-a`) for Playwright UX physics verification and local UI development.
 *
 * Usage:
 *   bun run scripts/ui_fixture_server.ts --port 9495 [--empty]
 */
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dir, "..");
const BIN = process.env.FLEET_HUB_BIN ? resolve(process.env.FLEET_HUB_BIN) : join(REPO_ROOT, "fleet-hub");
const UI_ASSETS_BLOOD = join(REPO_ROOT, "pkg", "hub", "src", "ui_assets.blood");

function findBloodBin(): string {
  const fromPath = Bun.which("blood");
  if (fromPath) return fromPath;
  const fallback = join(homedir(), ".blood", "bin", "blood");
  if (existsSync(fallback)) return fallback;
  return "blood";
}

function ensureFleetHubBinary(): void {
  if (process.env.FLEET_HUB_BIN) {
    if (!existsSync(BIN)) {
      throw new Error(`FLEET_HUB_BIN does not exist: ${BIN}`);
    }
    return;
  }
  let needsBuild = !existsSync(BIN);
  if (!needsBuild && existsSync(UI_ASSETS_BLOOD)) {
    try {
      needsBuild = statSync(UI_ASSETS_BLOOD).mtimeMs > statSync(BIN).mtimeMs;
    } catch {
      needsBuild = true;
    }
  }
  if (!needsBuild) return;
  const bloodBin = findBloodBin();
  const res = Bun.spawnSync([bloodBin, "build", "fleet_hub.main", "-o", BIN], {
    cwd: REPO_ROOT,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (res.exitCode !== 0) {
    const out = `${res.stdout.toString()}\n${res.stderr.toString()}`.trim();
    throw new Error(`failed to build fleet-hub binary with ${bloodBin}: ${out}`);
  }
}

function getFreePort(): Promise<number> {
  return new Promise((resolvePort, rejectPort) => {
    const srv = createServer();
    srv.once("error", rejectPort);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const free = typeof addr === "object" && addr ? addr.port : 0;
      srv.close((err) => (err ? rejectPort(err) : resolvePort(free)));
    });
  });
}

async function waitForHealthz(url: string, proc: Bun.Subprocess): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (proc.exitCode !== null) {
      throw new Error(`fleet-hub exited early with code ${proc.exitCode}`);
    }
    try {
      const r = await fetch(`${url}/v1/healthz`);
      if (r.ok) return;
    } catch {
      // wait
    }
    await Bun.sleep(100);
  }
  throw new Error(`fleet-hub did not answer ${url}/v1/healthz in time`);
}

const args = process.argv.slice(2);
let port = 9495;
let emptyMode = false;
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--port" && args[i + 1]) {
    port = Number(args[i + 1]);
    i++;
  } else if (args[i] === "--empty") {
    emptyMode = true;
  }
}

ensureFleetHubBinary();

const workDir = mkdtempSync(join(tmpdir(), "fleet-hub-ui-fixture-"));
const dbPath = join(workDir, "fixture.db");
let activeProc: Bun.Subprocess | null = null;

const cleanup = () => {
  if (activeProc) {
    try {
      activeProc.kill();
    } catch {
      // ignore
    }
    activeProc = null;
  }
  try {
    rmSync(workDir, { recursive: true, force: true });
  } catch {
    // ignore
  }
};

process.on("SIGINT", () => {
  cleanup();
  process.exit(0);
});
process.on("SIGTERM", () => {
  cleanup();
  process.exit(0);
});

// Seed the SQLite database on an ephemeral port first so the target `--port` only
// starts answering `/v1/healthz` after every fixture snapshot and transition is committed.
const seedPort = await getFreePort();
const seedUrl = `http://127.0.0.1:${seedPort}`;
const seeder = Bun.spawn(
  [BIN, "serve", "--bind", "127.0.0.1", "--port", String(seedPort), "--db", dbPath],
  {
    cwd: REPO_ROOT,
    stdout: "ignore",
    stderr: "pipe",
  },
);
activeProc = seeder;

try {
  await waitForHealthz(seedUrl, seeder);
} catch (err) {
  console.error("fleet-hub fixture seeder failed to start:", err);
  cleanup();
  process.exit(1);
}

const now = Math.floor(Date.now() / 1000);

async function ingest(payload: Record<string, unknown>) {
  const resp = await fetch(`${seedUrl}/v1/ingest`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!resp.ok) {
    throw new Error(`fixture ingest failed: ${resp.status} ${await resp.text()}`);
  }
}

// Seed baseline healthy fleet first so a second ingest creates real transition diffs!
await ingest({
  source_id: "host@node-a",
  host: "node-a",
  expected_interval_secs: 300,
  observed_at: now - 120,
  facts: [
    {
      entity_key: "host/resources",
      kind: "host_resources",
      payload: { disk_used_pct: 61, mem_used_pct: 52, oom_kills_delta: 0, free_gib: 84 },
    },
    {
      entity_key: "service/docker:api",
      kind: "service",
      payload: { name: "api", manager: "docker", status: "running", healthy: true },
    },
    {
      entity_key: "tool/blood",
      kind: "tool_version",
      payload: { tool: "blood", version: "0.0.27" },
    },
  ],
});

await ingest({
  source_id: "host@node-b",
  host: "node-b",
  expected_interval_secs: 300,
  observed_at: now - 60,
  facts: [
    {
      entity_key: "host/resources",
      kind: "host_resources",
      payload: { disk_used_pct: 48, mem_used_pct: 44, oom_kills_delta: 0, free_gib: 140 },
    },
    {
      entity_key: "service/systemd:caddy",
      kind: "service",
      payload: { name: "caddy", manager: "systemd", status: "active", healthy: true },
    },
    {
      entity_key: "tool/blood",
      kind: "tool_version",
      payload: { tool: "blood", version: "0.0.27" },
    },
  ],
});

await ingest({
  source_id: "mesh@node-a",
  host: "node-a",
  expected_interval_secs: 600,
  observed_at: now - 45,
  facts: [
    {
      entity_key: "backup/daily-db",
      kind: "backup_status",
      payload: { target: "daily-db", backend: "restic", status: "ok", last_success_ts: now - 1800, max_age_secs: 86400 },
    },
    {
      entity_key: "storage/primary-pool",
      kind: "storage_pool",
      payload: { pool: "primary-pool", backend: "mount", health: "online", used_pct: 58, free_gib: 420 },
    },
  ],
});

if (!emptyMode) {
  // Emit realistic transitions + multi-category anomalies (critical + warn + cluster + info)
  await ingest({
    source_id: "host@node-a",
    host: "node-a",
    expected_interval_secs: 300,
    observed_at: now - 10,
    facts: [
      {
        entity_key: "host/resources",
        kind: "host_resources",
        payload: { disk_used_pct: 94, mem_used_pct: 71, oom_kills_delta: 0, free_gib: 4 },
      },
      {
        entity_key: "service/docker:api",
        kind: "service",
        payload: { name: "api", manager: "docker", status: "restarting", healthy: false, exit_code: 137 },
      },
      {
        entity_key: "service/docker:worker",
        kind: "service",
        payload: { name: "worker", manager: "docker", status: "restarting", healthy: false, exit_code: 1 },
      },
      {
        entity_key: "tool/blood",
        kind: "tool_version",
        payload: { tool: "blood", version: "0.0.27" },
      },
    ],
  });

  await ingest({
    source_id: "workstation@workstation-a",
    host: "workstation-a",
    expected_interval_secs: 300,
    observed_at: now - 15,
    facts: [
      {
        entity_key: "host/resources",
        kind: "host_resources",
        payload: {
          disk_used_pct: 54,
          mem_used_pct: 61,
          oom_kills_delta: 0,
          ac_online: false,
          battery_pct: 18,
          wear_pct: 32,
          cycle_count: 214,
        },
      },
      {
        entity_key: "tool/blood",
        kind: "tool_version",
        payload: { tool: "blood", version: "0.0.26" },
      },
    ],
  });

  await ingest({
    source_id: "probe@node-b",
    host: "node-b",
    expected_interval_secs: 300,
    observed_at: now - 20,
    facts: [
      {
        entity_key: "cert/edge-tls",
        kind: "cert_expiry",
        payload: { name: "edge-tls", days_remaining: 5, subject: "CN=example.invalid", status: "expiring" },
      },
      {
        entity_key: "http/example-app",
        kind: "http_probe",
        payload: { name: "example-app", url: "https://example.invalid/healthz", ok: true, http_status: 200, latency_ms: 42 },
      },
    ],
  });

  await ingest({
    source_id: "repo@node-c",
    host: "node-c",
    expected_interval_secs: 600,
    observed_at: now - 25,
    facts: [
      {
        entity_key: "deploy/example-app",
        kind: "deploy_target",
        payload: { service: "example-app", repo: "example/app", expected_sha: "a1b2c3d4e5f6", deployed_sha: "9f8e7d6c5b4a" },
      },
      {
        entity_key: "repo/example/app",
        kind: "repo_state",
        payload: { repo: "example/app", open_prs: 2, stalled_prs: 1, failing_ci: 1, dirty_worktrees: 0 },
      },
    ],
  });
}

seeder.kill();
await seeder.exited;
activeProc = null;

const baseUrl = `http://127.0.0.1:${port}`;
const proc = Bun.spawn(
  [BIN, "serve", "--bind", "127.0.0.1", "--port", String(port), "--db", dbPath],
  {
    cwd: REPO_ROOT,
    stdout: "ignore",
    stderr: "pipe",
  },
);
activeProc = proc;

try {
  await waitForHealthz(baseUrl, proc);
} catch (err) {
  console.error("fleet-hub fixture server failed to start:", err);
  cleanup();
  process.exit(1);
}

console.log(`fleet-hub fixture server ready at ${baseUrl} (empty=${emptyMode})`);
await proc.exited;
cleanup();
