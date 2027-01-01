# `fleet-hub` UI Direction Brief

## Product North Star
`fleet-hub` is a centralized fleet observability hub built on one principle: **collect every granular detail across all hosts, show only what needs attention**.

- **Who uses it:** A solo infrastructure/fleet operator and coding-agent maintainer checking fleet health quickly on desktop or phone, triaging real incidents, and drilling into raw snapshots + diffs only when needed.
- **What "calm, effortless, trustworthy" feels like:**
  - When zero anomalies are active, `/` is a quiet **"All clear"** canvas with a single understated fleet pulse strip — never a noisy wall of green gauges.
  - When anomalies exist, `/` becomes a crisp, keyboard-first triage queue: critical items pinned at the top, non-critical multi-item groups collapsed cleanly into host+category clusters, URL-synced facet chips, domain-aware evidence cards (not raw JSON walls), and a slide-over Entity Inspector drawer that preserves queue scroll position.
  - Secondary views (`/fleet`, `/entities`, `/diffs`, `/sources`) and `Cmd+K` give instant access to the full fleet matrix, virtualized granular entities, live transition diff stream, and collector heartbeat freshness.

## Visual Taste & Hierarchy Goals
- **Precision instrument aesthetic:** Quiet OKLCH neutral surfaces (`dark` default + full `light` theme parity), crisp 1px hairlines, tabular monospace numbers (`tabular-nums`), generous breathing room, and **semantic-only color** (`critical` crimson, `warn` amber, `info` sky, `ok` emerald, `suppressed` violet).
- **Zero layout jank & strict accessibility:** WCAG AA contrast (`>= 4.5:1`), `CLS == 0`, clean focus rings on `Tab`, `Esc` dismiss + focus restore on dialogs/drawers/popovers, no clipped labels or overflow on desktop (`1440×900`) or mobile (`390×844`).
- **Live & fast:** Single-binary embedded gzipped assets with code-split secondary routes and real-time Blood SSE (`GET /v1/events`) with clear `Live` / `Polling` status.

## Project-Specific Anti-Patterns
- Never clutter the default `/` view with healthy host cards or green status tiles.
- Never dump unformatted raw JSON as the primary anomaly evidence when structured domain metrics exist.
- Never use `window.prompt()` for auth tokens or put bearer tokens in URLs.
- Never leak private hostnames, domains, or credentials into fixtures, docs, or tests.

## Unrestricted Evolution
Themes, OKLCH palette tokens, typography scale, spacing, layout structure, and component composition are free to evolve as long as every change serves the North Star and preserves coherence across all screens, journeys, and light/dark themes.
