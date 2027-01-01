export function formatAge(epochSecs: number, nowSecs = Math.floor(Date.now() / 1000)): string {
  if (!epochSecs || epochSecs <= 0) return "never";
  const diff = Math.max(0, nowSecs - epochSecs);
  if (diff < 60) return `${diff}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ${Math.floor((diff % 3600) / 60)}m ago`;
  const days = Math.floor(diff / 86400);
  const hours = Math.floor((diff % 86400) / 3600);
  return hours > 0 ? `${days}d ${hours}h ago` : `${days}d ago`;
}

export function formatDuration(secs: number): string {
  if (!Number.isFinite(secs) || secs <= 0) return "0s";
  const total = Math.floor(secs);
  if (total < 60) return `${secs < 1 ? secs : total}s`;
  if (total < 3600) {
    const m = Math.floor(total / 60);
    const s = total % 60;
    return s > 0 ? `${m}m ${s}s` : `${m}m`;
  }
  if (total < 86400) {
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    return m > 0 ? `${h}h ${m}m` : `${h}h`;
  }
  const d = Math.floor(total / 86400);
  const h = Math.floor((total % 86400) / 3600);
  return h > 0 ? `${d}d ${h}h` : `${d}d`;
}

export function formatCents(cents: number, currency = "USD"): string {
  if (!Number.isFinite(cents)) return "$0.00";
  const rounded = Math.round(cents);
  const neg = rounded < 0;
  const abs = Math.abs(rounded);
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, "0");
  const sign = neg ? "-" : "";
  const cur = currency.trim().toUpperCase();
  if (!cur || cur === "USD") {
    return `${sign}$${whole}.${frac}`;
  }
  return `${cur} ${sign}${whole}.${frac}`;
}

export function formatRatioX100(ratioX100: number): string {
  if (!Number.isFinite(ratioX100)) return "0.00x";
  return `${(ratioX100 / 100).toFixed(2)}x`;
}

export function formatMs(ms: number): string {
  if (!Number.isFinite(ms)) return "0 ms";
  return `${Number.isInteger(ms) ? ms : Number(ms.toFixed(1))} ms`;
}

export function formatExactTime(epochSecs: number): string {
  if (!epochSecs || epochSecs <= 0) return "unknown";
  return new Date(epochSecs * 1000).toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let value = bytes;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  return `${value >= 10 || idx === 0 ? Math.round(value) : value.toFixed(1)} ${units[idx]}`;
}

export function safeJsonParse<T = Record<string, unknown>>(raw: string | undefined | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function prettyJson(raw: string | undefined | null): string {
  if (!raw) return "{}";
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

export interface DiffEntry {
  op: "added" | "removed" | "changed";
  path: string;
  before?: unknown;
  after?: unknown;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function compactValue(v: unknown): string {
  if (v === undefined) return "undefined";
  if (typeof v === "string") return v.length > 96 ? `"${v.slice(0, 93)}..."` : JSON.stringify(v);
  const s = JSON.stringify(v);
  return s && s.length > 110 ? `${s.slice(0, 107)}...` : String(s);
}

export { compactValue };

export function computeJsonDiff(prevRaw: string, nextRaw: string, maxEntries = 80): {
  initial: boolean;
  entries: DiffEntry[];
  truncated: boolean;
} {
  const prev = safeJsonParse<unknown>(prevRaw);
  const next = safeJsonParse<unknown>(nextRaw);
  if (!prevRaw || prev === null) {
    return { initial: true, entries: [], truncated: false };
  }
  const entries: DiffEntry[] = [];
  let truncated = false;

  const walk = (a: unknown, b: unknown, prefix: string) => {
    if (entries.length >= maxEntries) {
      truncated = true;
      return;
    }
    if (Object.is(a, b)) return;
    if (isPlainObject(a) && isPlainObject(b)) {
      const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
      for (const key of Array.from(keys).sort()) {
        if (entries.length >= maxEntries) {
          truncated = true;
          return;
        }
        const path = prefix ? `${prefix}.${key}` : key;
        const inA = key in a;
        const inB = key in b;
        if (!inA && inB) entries.push({ op: "added", path, after: b[key] });
        else if (inA && !inB) entries.push({ op: "removed", path, before: a[key] });
        else walk(a[key], b[key], path);
      }
      return;
    }
    if (Array.isArray(a) && Array.isArray(b)) {
      if (JSON.stringify(a) !== JSON.stringify(b)) {
        entries.push({ op: "changed", path: prefix || "(root)", before: a, after: b });
      }
      return;
    }
    entries.push({ op: "changed", path: prefix || "(root)", before: a, after: b });
  };

  walk(prev, next, "");
  return { initial: false, entries, truncated };
}
