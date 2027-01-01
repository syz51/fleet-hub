export interface DomainMeta {
  id: string;
  label: string;
  shortLabel: string;
  categories: readonly string[];
  kinds: readonly string[];
}

export const FLEET_DOMAINS: readonly DomainMeta[] = [
  {
    id: "host",
    label: "Host & Hardware",
    shortLabel: "Host",
    categories: ["resource", "hardware"],
    kinds: ["host_resources", "thermal_health", "power_supply", "smart_disk", "ntp_health"],
  },
  {
    id: "services",
    label: "Services & Schedules",
    shortLabel: "Services",
    categories: ["outage", "schedule", "vm", "health"],
    kinds: ["service", "service_state", "vm_state", "schedule_run", "health_hook"],
  },
  {
    id: "storage",
    label: "Storage & Backups",
    shortLabel: "Storage",
    categories: ["storage", "backup", "bloat"],
    kinds: ["storage_pool", "backup_status", "sqlite_state", "state_dir"],
  },
  {
    id: "network",
    label: "Network & Probes",
    shortLabel: "Network",
    categories: ["network", "probe", "tls", "auth", "secrets", "stale"],
    kinds: [
      "tailscale_status",
      "tailscale_peer",
      "http_probe",
      "cert_expiry",
      "auth_probe",
      "secret_delivery",
      "postgres_health",
      "expiry_item",
    ],
  },
  {
    id: "security",
    label: "Security & Audits",
    shortLabel: "Security",
    categories: ["security"],
    kinds: [
      "security_advisory",
      "container_image_drift",
      "os_updates",
      "security_summary",
      "homebrew_audit",
      "macos_posture",
      "config_integrity",
      "github_security_alert",
    ],
  },
  {
    id: "agents",
    label: "Agents, CI & Drift",
    shortLabel: "Agents/CI",
    categories: ["agent", "ci", "hygiene", "drift", "deploy"],
    kinds: [
      "profiler_finding",
      "repo_state",
      "deploy_target",
      "deploy_drift",
      "tool_version",
      "runner_parity_tools",
      "runner_parity_skills",
      "config_sync",
      "runner_parity_projects",
      "meta_process_compliance",
      "terraform_drift",
    ],
  },
  {
    id: "budget",
    label: "Budget & Quotas",
    shortLabel: "Budget",
    categories: ["budget", "quota"],
    kinds: ["budget_tokens", "budget_ai_quota", "budget_ci_quota", "budget_cloud"],
  },
];

export function domainForCategory(category: string): string {
  const low = (category || "").toLowerCase();
  for (const d of FLEET_DOMAINS) {
    if (d.categories.includes(low)) return d.id;
  }
  return "services";
}

export function domainForKind(kind: string): string {
  const low = (kind || "").toLowerCase();
  for (const d of FLEET_DOMAINS) {
    if (d.kinds.some((k) => low === k || low.startsWith(k))) return d.id;
  }
  if (low.includes("security") || low.includes("cve") || low.includes("audit")) return "security";
  if (low.includes("budget") || low.includes("quota")) return "budget";
  if (low.includes("storage") || low.includes("backup") || low.includes("sqlite")) return "storage";
  if (low.includes("probe") || low.includes("cert") || low.includes("tailscale") || low.includes("dns")) return "network";
  if (low.includes("host") || low.includes("thermal") || low.includes("power") || low.includes("battery")) return "host";
  if (low.includes("agent") || low.includes("board") || low.includes("repo") || low.includes("drift") || low.includes("ci")) return "agents";
  return "services";
}

export function severityRank(sev: string): number {
  if (sev === "critical") return 3;
  if (sev === "warn") return 2;
  if (sev === "info") return 1;
  return 0;
}

export function runViewTransition(fn: () => void): void {
  const doc = document as Document & {
    startViewTransition?: (cb: () => void) => { finished: Promise<void> };
  };
  const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  if (!reduced && typeof doc.startViewTransition === "function") {
    doc.startViewTransition(fn);
  } else {
    fn();
  }
}
