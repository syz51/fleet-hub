import {
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
} from "@tanstack/solid-router";
import { Shell } from "../components/Shell";
import { validateEntitiesSearch } from "../db/fleetStore";
import { TriagePage, type TriageSearch } from "./TriagePage";
import type { DiffsSearch } from "./DiffsPage";
import { VALID_STATES, type AnomalyState } from "../lib/types";

const rootRoute = createRootRoute({
  component: Shell,
});

const triageRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  validateSearch: (raw: Record<string, unknown>): TriageSearch => {
    const out: TriageSearch = {};
    if (typeof raw.state === "string" && VALID_STATES.includes(raw.state as AnomalyState)) {
      out.state = raw.state as AnomalyState;
    }
    if (typeof raw.severity === "string" && raw.severity) out.severity = raw.severity;
    if (typeof raw.category === "string" && raw.category) out.category = raw.category;
    if (typeof raw.host === "string" && raw.host) out.host = raw.host;
    if (raw.grouped === false || raw.grouped === "false" || raw.grouped === "0") {
      out.grouped = false;
    }
    return out;
  },
  component: TriagePage,
});

// Code-split secondary views so initial `/` page load stays minimal.
const fleetRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/fleet",
  component: lazyRouteComponent(() => import("./FleetPage"), "FleetPage"),
});

const entitiesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/entities",
  validateSearch: validateEntitiesSearch,
  component: lazyRouteComponent(() => import("./EntitiesPage"), "EntitiesPage"),
});

const diffsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/diffs",
  validateSearch: (raw: Record<string, unknown>): DiffsSearch => {
    const out: DiffsSearch = {};
    if (typeof raw.host === "string" && raw.host.trim()) out.host = raw.host.trim();
    if (typeof raw.kind === "string" && raw.kind.trim()) out.kind = raw.kind.trim();
    return out;
  },
  component: lazyRouteComponent(() => import("./DiffsPage"), "DiffsPage"),
});

const sourcesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/sources",
  component: lazyRouteComponent(() => import("./SourcesPage"), "SourcesPage"),
});

const routeTree = rootRoute.addChildren([
  triageRoute,
  fleetRoute,
  entitiesRoute,
  diffsRoute,
  sourcesRoute,
]);

export const router = createRouter({
  routeTree,
  defaultPreload: "intent",
});

/**
 * Softly preload lazy secondary views and dialogs during browser idle time after
 * initial `/` paints so first clicks on tabs/dialogs avoid high-RTT chunk stalls
 * without inflating the initial `/` bundle.
 */
export function scheduleIdleChunkPreload(): void {
  if (typeof window === "undefined") return;
  const warm = () => {
    const swallow = () => {};
    void import("./FleetPage").catch(swallow);
    void import("./EntitiesPage").catch(swallow);
    void import("./DiffsPage").catch(swallow);
    void import("./SourcesPage").catch(swallow);
    void import("../components/AuthDialog").catch(swallow);
    void import("../components/InspectorDrawer").catch(swallow);
    void import("../components/CommandPalette").catch(swallow);
  };
  const win = window as Window & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
  };
  if (typeof win.requestIdleCallback === "function") {
    win.requestIdleCallback(warm, { timeout: 2500 });
  } else {
    window.setTimeout(warm, 1200);
  }
}

declare module "@tanstack/solid-router" {
  interface Register {
    router: typeof router;
  }
}
