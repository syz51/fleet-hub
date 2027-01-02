import type {
  AnomalyRecord,
  EntityDetailResponse,
  EntityRecord,
  HealthResponse,
  RetireSourceResponse,
  SourceRecord,
  TransitionRecord,
} from "./types";

const TOKEN_STORAGE_KEY = "fleet_hub_token";

export class ApiError extends Error {
  status: number;
  code: string;

  constructor(status: number, message: string, code = "api_error") {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

export function getStoredToken(): string {
  try {
    return window.sessionStorage.getItem(TOKEN_STORAGE_KEY) || "";
  } catch {
    return "";
  }
}

export function setStoredToken(token: string): void {
  try {
    const clean = token.trim();
    if (clean) window.sessionStorage.setItem(TOKEN_STORAGE_KEY, clean);
    else window.sessionStorage.removeItem(TOKEN_STORAGE_KEY);
  } catch {
    // Ignore storage unavailability in restricted contexts.
  }
}

export function isSameOriginPath(path: string): boolean {
  if (!path || path.startsWith("//")) return false;
  if (path.startsWith("/")) return true;
  try {
    const resolved = new URL(path, window.location.origin);
    return resolved.origin === window.location.origin;
  } catch {
    return false;
  }
}

export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  const tok = getStoredToken();
  if (tok && isSameOriginPath(path)) {
    headers.set("Authorization", `Bearer ${tok}`);
  }
  const resp = await fetch(path, {
    ...init,
    headers,
    cache: "no-store",
  });
  if (!resp.ok) {
    let msg = `${resp.status} ${resp.statusText}`;
    let code = "http_error";
    try {
      const text = await resp.text();
      if (text) {
        try {
          const parsed = JSON.parse(text) as { error?: string; message?: string; code?: string };
          msg = parsed.message || parsed.error || text;
          code = parsed.code || parsed.error || code;
        } catch {
          msg = text;
        }
      }
    } catch {
      // keep default status text
    }
    throw new ApiError(resp.status, msg, code);
  }
  return (await resp.json()) as T;
}

export function formatApiError(context: string, err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 401) {
      return getStoredToken()
        ? "Authentication failed (401). Your session token was rejected — open Token to update or clear it."
        : "Authentication required (401). Open Token in the header and enter a read or admin bearer token.";
    }
    if (err.status === 403) {
      return "Access denied (403). Your current token lacks permission for this operation.";
    }
    return `${context}: ${err.message}`;
  }
  return `${context}: ${err instanceof Error ? err.message : String(err)}`;
}

export const fleetApi = {
  healthz: () => apiFetch<HealthResponse>("/v1/healthz"),
  anomalies: (
    state: string,
    limit = 1000,
    params?: {
      severity?: string;
      category?: string;
      host?: string;
      offset?: number;
    },
  ) => {
    const qs = new URLSearchParams();
    qs.set("state", state);
    if (params?.severity) qs.set("severity", params.severity);
    if (params?.category) qs.set("category", params.category);
    if (params?.host) qs.set("host", params.host);
    qs.set("limit", String(limit));
    if (params?.offset !== undefined && Number.isFinite(params.offset)) {
      qs.set("offset", String(Math.max(0, Math.trunc(params.offset))));
    }
    return apiFetch<AnomalyRecord[]>(`/v1/anomalies?${qs.toString()}`);
  },
  sources: () => apiFetch<SourceRecord[]>("/v1/sources"),
  entities: (
    params?: {
      host?: string;
      kind?: string;
      source_id?: string;
      q?: string;
      limit?: number;
      offset?: number;
    },
    init?: RequestInit,
  ) => {
    const qs = new URLSearchParams();
    if (params?.host) qs.set("host", params.host);
    if (params?.kind) qs.set("kind", params.kind);
    if (params?.source_id) qs.set("source_id", params.source_id);
    if (params?.q) qs.set("q", params.q);
    qs.set("limit", String(params?.limit ?? 1000));
    if (params?.offset !== undefined && Number.isFinite(params.offset)) {
      qs.set("offset", String(Math.max(0, Math.trunc(params.offset))));
    }
    return apiFetch<EntityRecord[]>(`/v1/entities?${qs.toString()}`, init);
  },
  entityDetail: (host: string, key: string, sourceId = "", limit = 50) => {
    const qs = new URLSearchParams({ host, key, limit: String(limit) });
    if (sourceId) qs.set("source_id", sourceId);
    return apiFetch<EntityDetailResponse>(`/v1/entity?${qs.toString()}`);
  },
  diffs: (params?: {
    host?: string;
    kind?: string;
    source_id?: string;
    key?: string;
    since_ts?: number;
    limit?: number;
    offset?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.host) qs.set("host", params.host);
    if (params?.kind) qs.set("kind", params.kind);
    if (params?.source_id) qs.set("source_id", params.source_id);
    if (params?.key) qs.set("key", params.key);
    if (params?.since_ts) qs.set("since_ts", String(params.since_ts));
    qs.set("limit", String(params?.limit ?? 100));
    if (params?.offset !== undefined && Number.isFinite(params.offset)) {
      qs.set("offset", String(Math.max(0, Math.trunc(params.offset))));
    }
    return apiFetch<TransitionRecord[]>(`/v1/diffs?${qs.toString()}`);
  },
  anomalyAction: (id: number, action: "ack" | "snooze" | "resolve", durationSecs?: number) =>
    apiFetch<{ ok: boolean; id: number; action: string }>(`/v1/anomalies/${id}/${action}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: action === "snooze" ? JSON.stringify({ duration_secs: durationSecs ?? 3600 }) : "{}",
    }),
  retireSource: (host: string, sourceId: string) => {
    const qs = new URLSearchParams({ host, source_id: sourceId });
    return apiFetch<RetireSourceResponse>(`/v1/sources?${qs.toString()}`, { method: "DELETE" });
  },
};
