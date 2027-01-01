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
    categories: ["resource", "hardware", "stability"],
    kinds: [
      "host_resources",
      "thermal_health",
      "disk_smart",
      "btrfs_health",
      "clock_sync",
      "kernel_health",
      "cgroup_pressure",
      "block_scheduler",
      "docker_disk_usage",
      "journald_usage",
      "sqlite_state",
      "state_dir",
    ],
  },
  {
    id: "services",
    label: "Services & Schedules",
    shortLabel: "Services",
    categories: ["outage", "schedule", "vm", "health", "alert"],
    kinds: [
      "service",
      "service_state",
      "vm_state",
      "schedule_run",
      "health_hook",
      "notification_health",
      "alert",
    ],
  },
  {
    id: "storage",
    label: "Storage & Backups",
    shortLabel: "Storage",
    categories: ["storage", "backup", "database", "bloat"],
    kinds: ["storage_pool", "backup_status", "postgres_health"],
  },
  {
    id: "network",
    label: "Network & Probes",
    shortLabel: "Network",
    categories: ["network", "availability", "probe", "tls", "auth", "secrets", "stale"],
    kinds: [
      "tailscale_status",
      "tailscale_peer",
      "link_quality",
      "http_probe",
      "dns_probe",
      "cloudflared_probe",
      "proxy_probe",
      "domain_expiry",
    ],
  },
  {
    id: "security",
    label: "Security & Audits",
    shortLabel: "Security",
    categories: ["security"],
    kinds: [
      "security_advisory",
      "security_audit_summary",
      "container_image_drift",
      "os_updates",
      "security_logs",
      "firewall_drops",
      "homebrew_outdated",
      "macos_security_posture",
      "config_integrity",
      "github_security_alerts",
      "cert_expiry",
      "auth_probe",
      "secret_delivery",
    ],
  },
  {
    id: "agents",
    label: "Agents, CI & Drift",
    shortLabel: "Agents/CI",
    categories: ["agent", "ci", "hygiene", "drift", "deploy", "parity", "compliance"],
    kinds: [
      "profiler_finding",
      "repo_state",
      "ci_velocity",
      "deploy_target",
      "deploy_drift",
      "tool_version",
      "runner_parity_tools",
      "runner_parity_skills",
      "config_sync",
      "runner_parity_projects",
      "meta_process_compliance",
      "terraform_drift",
      "agent_board_board",
      "agent_board_health",
      "agent_board_run",
      "agent_board_ask",
      "agent_board_lease",
      "agent_board_device",
      "agent_board_broken_blocker",
      "agent_board_watch_log",
      "agent_board_deploy_train",
    ],
  },
  {
    id: "budget",
    label: "Budget & Quotas",
    shortLabel: "Budget",
    categories: ["budget", "quota"],
    kinds: [
      "token_burn",
      "ai_quota",
      "ci_quota",
      "cloud_budget",
      "cloud_spend",
      "static_expiry",
    ],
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
    if (d.kinds.includes(low)) return d.id;
  }
  for (const d of FLEET_DOMAINS) {
    if (d.kinds.some((k) => low.startsWith(k))) return d.id;
  }
  if (low.includes("security") || low.includes("cve") || low.includes("audit") || low.includes("cert") || low.includes("secret")) return "security";
  if (low.includes("budget") || low.includes("quota") || low.includes("spend")) return "budget";
  if (low.includes("storage") || low.includes("backup") || low.includes("postgres") || low.includes("database")) return "storage";
  if (low.includes("probe") || low.includes("tailscale") || low.includes("dns") || low.includes("link")) return "network";
  if (low.includes("host") || low.includes("thermal") || low.includes("power") || low.includes("battery") || low.includes("disk") || low.includes("kernel") || low.includes("sqlite")) return "host";
  if (low.includes("agent") || low.includes("board") || low.includes("repo") || low.includes("drift") || low.includes("ci") || low.includes("parity")) return "agents";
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
