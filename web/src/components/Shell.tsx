import { For, Loading, Show, createEffect, lazy } from "solid-js";
import { Link, Outlet, useNavigate, useRouterState } from "@tanstack/solid-router";
import { fleetStore, refreshCore, setTheme } from "../db/fleetStore";
import { runViewTransition } from "../lib/domains";
import { Icon, type IconName } from "./Icon";

// Lazy-load dialogs, drawer, and command palette so Kobalte + DiffView add 0 B to initial `/` load.
const AuthDialog = lazy(() => import("./AuthDialog").then((m) => ({ default: m.AuthDialog })));
const InspectorDrawer = lazy(() =>
  import("./InspectorDrawer").then((m) => ({ default: m.InspectorDrawer })),
);
const CommandPalette = lazy(() =>
  import("./CommandPalette").then((m) => ({ default: m.CommandPalette })),
);

const NAV_ITEMS: ReadonlyArray<{ to: "/" | "/fleet" | "/entities" | "/diffs" | "/sources"; label: string; icon: IconName }> = [
  { to: "/", label: "Triage", icon: "alert" },
  { to: "/fleet", label: "Fleet", icon: "server" },
  { to: "/entities", label: "Entities", icon: "database" },
  { to: "/diffs", label: "Diffs", icon: "diff" },
  { to: "/sources", label: "Sources", icon: "radio" },
];

export function Shell() {
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (s) => s.location.pathname });

  createEffect(
    () => true,
    () => {
      const onKey = (e: KeyboardEvent) => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
          e.preventDefault();
          fleetStore.setCommandOpen((v) => !v);
        }
      };
      window.addEventListener("keydown", onKey);
      return () => window.removeEventListener("keydown", onKey);
    },
  );

  const statusTone = () => {
    const hz = fleetStore.health();
    if (fleetStore.authStatus() === "needs_token") return "warn";
    if (!hz) return "muted";
    if (hz.critical_anomalies > 0) return "crit";
    if (hz.active_anomalies > 0) return "warn";
    return "ok";
  };

  const dotColor = () => {
    const t = statusTone();
    if (t === "crit") return "var(--crit)";
    if (t === "warn") return "var(--warn)";
    if (t === "ok") return "var(--ok)";
    return "var(--text-muted)";
  };

  const sseLabel = () => {
    const m = fleetStore.streamMode();
    if (m === "live") return "Live";
    if (m === "connecting") return "Connecting";
    if (m === "auth_required") return "Locked";
    return "Polling";
  };

  const sseColor = () => {
    const m = fleetStore.streamMode();
    if (m === "live") return "var(--ok-text)";
    if (m === "auth_required") return "var(--crit-text)";
    return "var(--warn-text)";
  };

  const toggleTheme = () => {
    const next = fleetStore.theme() === "light" ? "dark" : "light";
    runViewTransition(() => setTheme(next));
  };

  return (
    <div class="min-h-screen flex flex-col" style={{ background: "var(--bg)", color: "var(--text)" }}>
      <header
        class="sticky top-0 z-30 border-b backdrop-blur-md"
        style={{
          background: "color-mix(in oklab, var(--bg) 88%, transparent)",
          "border-color": "var(--border)",
        }}
      >
        <div class="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-x-3 gap-y-2 px-4 py-2.5 sm:px-6">
          <div class="flex min-w-0 items-center gap-3">
            <Link
              to="/"
              class="flex min-h-[40px] shrink-0 items-center gap-2 whitespace-nowrap text-sm font-semibold tracking-tight no-underline sm:min-h-0"
              style={{ color: "var(--text)" }}
            >
              <span
                class="h-2.5 w-2.5 shrink-0 rounded-full"
                style={{
                  background: dotColor(),
                  "box-shadow": `0 0 0 4px color-mix(in oklab, ${dotColor()} 22%, transparent)`,
                }}
              />
              <span>fleet-hub</span>
            </Link>
          </div>

          <nav
            aria-label="Primary"
            class="order-last flex w-full min-w-0 items-center gap-1 overflow-x-auto pb-0.5 sm:order-none sm:w-auto sm:flex-1 sm:pb-0"
          >
            <For each={NAV_ITEMS}>
              {(item) => {
                const isActive = () =>
                  item.to === "/" ? pathname() === "/" : pathname().startsWith(item.to);
                return (
                  <Link
                    to={item.to}
                    class={`inline-flex min-h-[40px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs font-medium no-underline transition-colors sm:min-h-9${item.to === "/" ? " min-w-[96px]" : ""}`}
                    style={{
                      background: isActive() ? "var(--surface-elevated)" : "transparent",
                      color: isActive() ? "var(--text)" : "var(--text-secondary)",
                      border: isActive() ? "1px solid var(--border)" : "1px solid transparent",
                    }}
                  >
                    <Icon name={item.icon} size={14} />
                    <span>{item.label}</span>
                    <Show when={item.to === "/" && (fleetStore.health()?.active_anomalies ?? 0) > 0}>
                      <span
                        class="rounded-full px-1.5 py-0.5 font-mono text-[10.5px] font-semibold tabular-nums"
                        style={{
                          background:
                            (fleetStore.health()?.critical_anomalies ?? 0) > 0
                              ? "var(--crit-soft)"
                              : "var(--warn-soft)",
                          color:
                            (fleetStore.health()?.critical_anomalies ?? 0) > 0
                              ? "var(--crit-text)"
                              : "var(--warn-text)",
                        }}
                      >
                        {fleetStore.health()?.active_anomalies}
                      </span>
                    </Show>
                  </Link>
                );
              }}
            </For>
          </nav>

          <div class="flex shrink-0 items-center gap-1.5 sm:gap-2">
            <span
              class="hidden min-w-[96px] items-center justify-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-[11px] sm:inline-flex"
              style={{
                background: "var(--surface)",
                "border-color": "var(--border)",
                color: sseColor(),
              }}
              title={`Real-time transport: ${sseLabel()} (seq #${fleetStore.lastEventSeq()})`}
            >
              <span class="h-1.5 w-1.5 rounded-full" style={{ background: sseColor() }} />
              <span>{sseLabel()}</span>
            </span>

            <button
              type="button"
              onClick={() => fleetStore.setCommandOpen(true)}
              aria-label="Open command palette"
              class="inline-flex min-h-[40px] min-w-[40px] items-center justify-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs transition-colors hover:border-[var(--border-strong)] sm:min-h-9 sm:min-w-0"
              style={{
                background: "var(--surface)",
                "border-color": "var(--border)",
                color: "var(--text-secondary)",
              }}
            >
              <Icon name="search" size={14} />
              <span class="hidden md:inline">Jump</span>
              <kbd
                class="hidden rounded border px-1 py-0.5 font-mono text-[10px] md:inline"
                style={{ "border-color": "var(--border)", color: "var(--text-muted)" }}
              >
                ⌘K
              </kbd>
            </button>

            <button
              type="button"
              onClick={() => fleetStore.setAuthDialogOpen(true)}
              aria-label="Configure bearer token"
              class="inline-flex min-h-[40px] min-w-[40px] items-center justify-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors hover:border-[var(--border-strong)] sm:min-h-9 sm:min-w-0"
              style={{
                background: fleetStore.authStatus() !== "ok" ? "var(--warn-soft)" : "var(--surface)",
                "border-color": fleetStore.authStatus() !== "ok" ? "var(--warn)" : "var(--border)",
                color: fleetStore.authStatus() !== "ok" ? "var(--warn-text)" : "var(--text-secondary)",
              }}
            >
              <Icon name="key" size={14} />
              <span class="hidden sm:inline">{fleetStore.hasToken() ? "Token set" : "Token"}</span>
            </button>

            <button
              type="button"
              onClick={toggleTheme}
              aria-label={`Switch to ${fleetStore.theme() === "light" ? "dark" : "light"} theme`}
              class="inline-flex h-[40px] w-[40px] items-center justify-center rounded-lg border transition-colors hover:border-[var(--border-strong)] sm:h-9 sm:w-9"
              style={{
                background: "var(--surface)",
                "border-color": "var(--border)",
                color: "var(--text-secondary)",
              }}
            >
              <Icon name={fleetStore.theme() === "light" ? "moon" : "sun"} size={15} />
            </button>

            <button
              type="button"
              onClick={() => void refreshCore()}
              aria-label="Refresh fleet telemetry"
              class="inline-flex h-[40px] w-[40px] items-center justify-center rounded-lg border transition-colors hover:border-[var(--border-strong)] sm:h-9 sm:w-9"
              style={{
                background: "var(--surface)",
                "border-color": "var(--border)",
                color: "var(--text-secondary)",
              }}
            >
              <Icon name="refresh" size={15} class={fleetStore.refreshing() ? "animate-spin" : ""} />
            </button>
          </div>
        </div>
      </header>

      <main class="mx-auto w-full max-w-7xl flex-1 px-4 py-5 sm:px-6 sm:py-6">
        <Show when={fleetStore.errorMessage()}>
          <div
            role="alert"
            class="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border px-4 py-3 text-xs"
            style={{
              background: "var(--crit-soft)",
              "border-color": "oklch(0.665 0.21 25 / 0.4)",
              color: "var(--crit-text)",
            }}
          >
            <span>{fleetStore.errorMessage()}</span>
            <div class="flex items-center gap-2">
              <Show when={fleetStore.authStatus() === "needs_token"}>
                <button
                  type="button"
                  onClick={() => fleetStore.setAuthDialogOpen(true)}
                  class="rounded-md border px-2.5 py-1 font-medium"
                  style={{ "border-color": "currentColor" }}
                >
                  Open Token
                </button>
              </Show>
              <button
                type="button"
                onClick={() => fleetStore.setErrorMessage("")}
                aria-label="Dismiss error"
                class="rounded p-1"
              >
                <Icon name="close" size={14} />
              </button>
            </div>
          </div>
        </Show>

        <Loading
          fallback={
            <div class="py-16 text-center font-mono text-xs" style={{ color: "var(--text-muted)" }}>
              Loading view...
            </div>
          }
        >
          <Outlet />
        </Loading>
      </main>

      <Loading fallback={null}>
        <Show when={fleetStore.authDialogOpen()}>
          <AuthDialog />
        </Show>
        <Show when={fleetStore.inspectorTarget() !== null}>
          <InspectorDrawer />
        </Show>
        <Show when={fleetStore.commandOpen()}>
          <CommandPalette
            navigateTo={(to, search) => {
              void navigate({ to, search: search as never });
            }}
          />
        </Show>
      </Loading>
    </div>
  );
}
