#!/usr/bin/env bun
/**
 * Deterministically packages `web/dist/` into `pkg/hub/src/ui_assets.blood` as pre-gzipped,
 * SHA-256 ETag-keyed embedded assets for single-binary Blood deployment, or emits
 * deterministic `.gz` sidecars alongside `web/dist/` for `--ui-dir` static deploys.
 *
 * Usage:
 *   bun run scripts/embed_ui.ts                       # generate pkg/hub/src/ui_assets.blood & print bundle profile
 *   bun run scripts/embed_ui.ts --check               # verify pkg/hub/src/ui_assets.blood matches web/dist/
 *   bun run scripts/embed_ui.ts --emit-gz [--dist-dir DIR]
 *                                                     # write deterministic .gz sidecars next to static dist assets
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dir, "..");
const DEFAULT_DIST_DIR = join(REPO_ROOT, "web", "dist");
const OUT_FILE = join(REPO_ROOT, "pkg", "hub", "src", "ui_assets.blood");

const MIME_MAP: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".webp": "image/webp",
  ".txt": "text/plain; charset=utf-8",
};

const ALREADY_COMPRESSED_EXTS = new Set([".woff2", ".png", ".webp", ".jpg", ".jpeg", ".gif"]);
const MIN_GZIP_BYTES = 128;

function walk(dir: string, skipGzip = false): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir).sort()) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      results.push(...walk(full, skipGzip));
    } else if (st.isFile() && !entry.endsWith(".map") && (!skipGzip || !entry.endsWith(".gz"))) {
      results.push(full);
    }
  }
  return results;
}

function compressDeterministicGzip(raw: Uint8Array, ext: string): Uint8Array | null {
  if (ALREADY_COMPRESSED_EXTS.has(ext) || raw.byteLength < MIN_GZIP_BYTES) {
    return null;
  }
  const gz = new Uint8Array(Bun.gzipSync(raw, { level: 9 }));
  // Normalize RFC 1952 gzip header MTIME (bytes 4..7) and OS byte (byte 9 = 0x03 Unix)
  // so output is 100% byte-for-byte identical across macOS and Linux CI.
  if (gz.byteLength >= 10 && gz[0] === 0x1f && gz[1] === 0x8b) {
    gz[4] = 0;
    gz[5] = 0;
    gz[6] = 0;
    gz[7] = 0;
    gz[9] = 0x03;
  }
  return gz.byteLength < raw.byteLength ? gz : null;
}

function escapeBloodStr(s: string): string {
  return s.replaceAll("\\", "\\\\").replaceAll("\"", "\\\"");
}

function fmtKb(bytes: number): string {
  return `${(bytes / 1024).toFixed(2)} KiB`;
}

const args = process.argv.slice(2);
const checkOnly = args.includes("--check");
const emitGz = args.includes("--emit-gz");
if (checkOnly && emitGz) {
  console.error("error: --check and --emit-gz cannot be combined");
  process.exit(1);
}

let distDir = DEFAULT_DIST_DIR;
const distDirIdx = args.indexOf("--dist-dir");
if (distDirIdx !== -1) {
  const next = args[distDirIdx + 1];
  if (!next || next.startsWith("--")) {
    console.error("error: --dist-dir requires a directory path");
    process.exit(1);
  }
  distDir = resolve(next);
}

const files = walk(distDir, true);
if (!files.some((f) => relative(distDir, f) === "index.html")) {
  console.error(`error: ${join(distDir, "index.html")} not found; run \`bun run --cwd web build\` first`);
  process.exit(1);
}

if (emitGz) {
  let totalRaw = 0;
  let totalWire = 0;
  let emittedCount = 0;
  console.log(`\n=== Static UI Dist Gzip Sidecars (${distDir}) ===`);
  for (const file of files) {
    const rel = relative(distDir, file).split("\\").join("/");
    const ext = extname(rel).toLowerCase();
    const raw = readFileSync(file);
    const gzPath = `${file}.gz`;
    const gz = compressDeterministicGzip(raw, ext);
    totalRaw += raw.byteLength;
    if (gz) {
      writeFileSync(gzPath, gz);
      totalWire += gz.byteLength;
      emittedCount += 1;
      console.log(
        `  /${rel.padEnd(45)} ${fmtKb(raw.byteLength).padStart(10)} -> ${fmtKb(gz.byteLength).padStart(10)} (.gz)`,
      );
    } else {
      if (existsSync(gzPath)) {
        unlinkSync(gzPath);
      }
      totalWire += raw.byteLength;
      console.log(
        `  /${rel.padEnd(45)} ${fmtKb(raw.byteLength).padStart(10)} -> ${fmtKb(raw.byteLength).padStart(10)} (raw )`,
      );
    }
  }
  console.log("------------------------------------------------------------------------");
  console.log(
    `  TOTAL (${files.length} files, ${emittedCount} .gz sidecars)`.padEnd(48) +
      `${fmtKb(totalRaw).padStart(10)} -> ${fmtKb(totalWire).padStart(10)}`,
  );
  process.exit(0);
}

interface PackedAsset {
  urlPath: string;
  contentType: string;
  etag: string;
  cacheControl: string;
  isGzipped: boolean;
  rawBytes: number;
  wireBytes: number;
  b64: string;
}

const assets: PackedAsset[] = [];

for (const file of files) {
  const rel = relative(distDir, file).split("\\").join("/");
  const urlPath = `/${rel}`;
  const ext = extname(rel).toLowerCase();
  const contentType = MIME_MAP[ext] ?? "application/octet-stream";
  const raw = readFileSync(file);
  const etagHex = createHash("sha256").update(raw).digest("hex").slice(0, 16);
  const etag = `\"${etagHex}\"`;
  const cacheControl = urlPath.startsWith("/assets/")
    ? "public, max-age=31536000, immutable"
    : "no-cache";

  const gz = compressDeterministicGzip(raw, ext);
  const isGzipped = gz !== null;
  const payload: Uint8Array = gz ?? raw;

  assets.push({
    urlPath,
    contentType,
    etag,
    cacheControl,
    isGzipped,
    rawBytes: raw.byteLength,
    wireBytes: payload.byteLength,
    b64: Buffer.from(payload).toString("base64"),
  });
}

function computeSourceHash(): string {
  const hash = createHash("sha256");
  const singleFiles = [
    join(REPO_ROOT, "scripts", "embed_ui.ts"),
    join(REPO_ROOT, "web", "index.html"),
    join(REPO_ROOT, "web", "package.json"),
    join(REPO_ROOT, "web", "bun.lock"),
    join(REPO_ROOT, "web", "vite.config.ts"),
    join(REPO_ROOT, "web", "tsconfig.json"),
  ];
  const dirRoots = [join(REPO_ROOT, "web", "public"), join(REPO_ROOT, "web", "src")];
  const allFiles = [...singleFiles, ...dirRoots.flatMap((d) => walk(d))].sort();
  for (const f of allFiles) {
    const rel = relative(REPO_ROOT, f).split("\\").join("/");
    hash.update(rel);
    hash.update("\0");
    hash.update(readFileSync(f));
    hash.update("\0");
  }
  return hash.digest("hex");
}

const sourceHash = computeSourceHash();

const lines: string[] = [
  "// Generated by scripts/embed_ui.ts — do not edit manually.",
  "// Rebuild with: bun run --cwd web build:embed",
  `// ui-source-sha256: ${sourceHash}`,
  "namespace fleet_hub",
  "",
  "pub struct EmbeddedUiAsset {",
  "    pub path: str,",
  "    pub content_type: str,",
  "    pub etag: str,",
  "    pub cache_control: str,",
  "    pub is_gzipped: bool,",
  "    pub body_b64: str,",
  "}",
  "",
  "pub fn ui_assets_count() -> u64 {",
  `    ${assets.length}u64`,
  "}",
  "",
  "pub fn lookup_embedded_ui_asset(path: str) -> Option<EmbeddedUiAsset> {",
  "    match path {",
];

for (const a of assets) {
  const pat = a.urlPath === "/index.html" ? `"/" | "/index.html"` : `"${escapeBloodStr(a.urlPath)}"`;
  lines.push(`        ${pat} => .Some(EmbeddedUiAsset {`);
  lines.push(`            path: "${escapeBloodStr(a.urlPath)}",`);
  lines.push(`            content_type: "${escapeBloodStr(a.contentType)}",`);
  lines.push(`            etag: "${escapeBloodStr(a.etag)}",`);
  lines.push(`            cache_control: "${escapeBloodStr(a.cacheControl)}",`);
  lines.push(`            is_gzipped: ${a.isGzipped ? "true" : "false"},`);
  lines.push(`            body_b64: "${a.b64}",`);
  lines.push("        }),");
}

lines.push("        _ => .None,");
lines.push("    }");
lines.push("}");
lines.push("");

const output = lines.join("\n");

if (checkOnly) {
  const existing = readFileSync(OUT_FILE, "utf8");
  const expectedMarker = `// ui-source-sha256: ${sourceHash}`;
  if (!existing.includes(expectedMarker)) {
    console.error(
      "error: pkg/hub/src/ui_assets.blood is out of sync with web/ sources. Run `bun run --cwd web build:embed`.",
    );
    process.exit(1);
  }
  const countMatch = existing.match(/pub fn ui_assets_count\(\) -> u64 \{\s*(\d+)u64/);
  if (!countMatch || Number(countMatch[1]) !== assets.length) {
    console.error(
      `error: pkg/hub/src/ui_assets.blood asset count (${countMatch?.[1] ?? "missing"}) != web/dist/ (${assets.length}). Run \`bun run --cwd web build:embed\`.`,
    );
    process.exit(1);
  }
  console.log(`ok: pkg/hub/src/ui_assets.blood matches web/ sources (${sourceHash.slice(0, 12)}, ${assets.length} assets)`);
  process.exit(0);
}

mkdirSync(dirname(OUT_FILE), { recursive: true });
writeFileSync(OUT_FILE, output, "utf8");

// Print clear bundle profile summary
let totalRaw = 0;
let totalWire = 0;
console.log("\n=== Embedded UI Bundle Profile ===");
for (const a of assets) {
  totalRaw += a.rawBytes;
  totalWire += a.wireBytes;
  const tag = a.isGzipped ? "gzip" : "raw ";
  console.log(
    `  ${a.urlPath.padEnd(46)} ${fmtKb(a.rawBytes).padStart(10)} -> ${fmtKb(a.wireBytes).padStart(10)} (${tag})`,
  );
}
console.log("------------------------------------------------------------------------");
console.log(
  `  TOTAL (${assets.length} files)`.padEnd(48) +
    `${fmtKb(totalRaw).padStart(10)} -> ${fmtKb(totalWire).padStart(10)} (embedded Blood: ${fmtKb(Buffer.byteLength(output))})`,
);
