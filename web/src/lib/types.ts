export type AnomalySeverity = "critical" | "warn" | "info";
export type AnomalyState = "active" | "acked" | "snoozed" | "suppressed" | "resolved";

export const VALID_STATES: readonly AnomalyState[] = [
  "active",
  "acked",
  "snoozed",
  "suppressed",
  "resolved",
];

export const VALID_SEVERITIES: readonly AnomalySeverity[] = ["critical", "warn", "info"];

export const STATE_LABELS: Record<AnomalyState, string> = {
  active: "Active",
  acked: "Acked",
  snoozed: "Snoozed",
  suppressed: "Suppressed",
  resolved: "Resolved",
};

export interface HealthResponse {
  ok: boolean;
  version: string;
  sources_count: number;
  entities_count: number;
  active_anomalies: number;
  critical_anomalies: number;
  stale_grace_secs?: number;
}

export interface AnomalyRecord {
  id: number;
  dedup_key: string;
  severity: AnomalySeverity | string;
  category: string;
  host: string;
  entity_key: string;
  title: string;
  summary: string;
  evidence_json: string;
  state: AnomalyState | string;
  first_seen_at: number;
  last_seen_at: number;
  resolved_at: number;
  acked_at: number;
  snoozed_until: number;
  flapping?: boolean;
  flap_count?: number;
  suppressed_by?: string;
}

export interface SourceRecord {
  source_id: string;
  host: string;
  expected_interval_secs: number;
  last_seen_at: number;
  last_status: string;
  meta_json: string;
}

export interface EntityRecord {
  host: string;
  entity_key: string;
  source_id: string;
  kind: string;
  payload_json: string;
  payload_hash: string;
  first_seen_at: number;
  last_seen_at: number;
  updated_at: number;
}

export interface TransitionRecord {
  id: number;
  host: string;
  source_id?: string;
  entity_key: string;
  kind: string;
  prev_hash: string;
  next_hash: string;
  prev_payload_json: string;
  next_payload_json: string;
  changed_at: number;
}

export interface EntityDetailResponse {
  entity: EntityRecord;
  transitions: TransitionRecord[];
}

export interface RetireSourceResponse {
  ok: boolean;
  host: string;
  source_id: string;
  source_removed: boolean;
  entities_pruned: number;
  anomalies_resolved: number;
  active_anomalies: number;
}

export interface SseHelloEvent {
  seq: number;
  version: string;
  sources_count: number;
  entities_count: number;
  active_anomalies: number;
  critical_anomalies: number;
}

export interface SseDeltaEvent {
  seq: number;
  kind: "ingest" | "anomaly_mutated" | "source_retired" | "tick" | string;
  host?: string;
  source_id?: string;
  anomaly_id?: number;
  action?: string;
  transitions?: number;
  active_anomalies: number;
  critical_anomalies: number;
  sources_count: number;
  entities_count: number;
  ts: number;
}

export type StreamConnectionMode = "connecting" | "live" | "polling" | "auth_required" | "offline";

export type ThemePreference = "dark" | "light" | "system";
