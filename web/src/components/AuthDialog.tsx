import { createSignal } from "solid-js";
import { Dialog } from "@kobalte/core/dialog";
import { fleetStore, updateSessionToken } from "../db/fleetStore";
import { getStoredToken } from "../lib/api";
import { Icon } from "./Icon";

export function AuthDialog() {
  const [draft, setDraft] = createSignal(getStoredToken());

  const handleOpenChange = (open: boolean) => {
    if (open) setDraft(getStoredToken());
    fleetStore.setAuthDialogOpen(open);
  };

  const handleSave = (e: SubmitEvent) => {
    e.preventDefault();
    updateSessionToken(draft());
    fleetStore.setAuthDialogOpen(false);
  };

  const handleClear = () => {
    setDraft("");
    updateSessionToken("");
    fleetStore.setAuthDialogOpen(false);
  };

  return (
    <Dialog open={fleetStore.authDialogOpen()} onOpenChange={handleOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay
          class="fixed inset-0 z-50 bg-black/60 backdrop-blur-[2px]"
          style={{ background: "oklch(0.05 0.01 255 / 0.65)" }}
        />
        <div class="fixed inset-0 z-50 flex items-center justify-center p-4">
          <Dialog.Content
            class="surface-enter w-full max-w-md rounded-xl border p-5"
            style={{
              background: "var(--surface)",
              "border-color": "var(--border-strong)",
              "box-shadow": "var(--shadow-popover)",
            }}
          >
            <div class="flex items-start justify-between gap-3">
              <div class="flex items-center gap-2.5">
                <span
                  class="inline-flex h-8 w-8 items-center justify-center rounded-lg border"
                  style={{
                    background: "var(--accent-soft)",
                    "border-color": "var(--accent-border)",
                    color: "var(--accent)",
                  }}
                >
                  <Icon name="key" size={16} />
                </span>
                <div>
                  <Dialog.Title class="text-sm font-semibold" style={{ color: "var(--text)" }}>
                    Session Bearer Token
                  </Dialog.Title>
                  <Dialog.Description class="text-xs" style={{ color: "var(--text-muted)" }}>
                    Stored in <code class="font-mono">sessionStorage</code> only for same-origin API and SSE requests.
                  </Dialog.Description>
                </div>
              </div>
              <Dialog.CloseButton
                aria-label="Close token dialog"
                class="inline-flex h-8 w-8 items-center justify-center rounded-md border border-transparent hover:border-[var(--border)]"
                style={{ color: "var(--text-muted)" }}
              >
                <Icon name="close" size={15} />
              </Dialog.CloseButton>
            </div>

            <form class="mt-4 flex flex-col gap-3" onSubmit={handleSave}>
              <label class="flex flex-col gap-1.5 text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                <span>Read or Admin Bearer Token</span>
                <input
                  type="password"
                  autocomplete="off"
                  spellcheck={false}
                  value={draft()}
                  onInput={(e) => setDraft(e.currentTarget.value)}
                  placeholder="Paste bearer token..."
                  class="w-full rounded-lg border px-3 py-2 font-mono text-xs"
                  style={{
                    background: "var(--code-bg)",
                    "border-color": "var(--border)",
                    color: "var(--text)",
                  }}
                />
              </label>

              <p class="text-xs leading-relaxed" style={{ color: "var(--text-muted)" }}>
                Read tokens unlock live SSE updates and fleet views when <code class="font-mono">require_read_auth</code> is enabled; admin tokens also allow Ack, Snooze, Resolve, and Retire Source actions.
              </p>

              <div class="mt-1 flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={handleClear}
                  class="rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors"
                  style={{
                    background: "transparent",
                    "border-color": "var(--border)",
                    color: "var(--text-secondary)",
                  }}
                >
                  Clear token
                </button>
                <div class="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => fleetStore.setAuthDialogOpen(false)}
                    class="rounded-lg border px-3 py-1.5 text-xs font-medium"
                    style={{
                      background: "var(--surface-elevated)",
                      "border-color": "var(--border)",
                      color: "var(--text)",
                    }}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    class="rounded-lg border px-3.5 py-1.5 text-xs font-semibold"
                    style={{
                      background: "var(--accent-soft)",
                      "border-color": "var(--accent-border)",
                      color: "var(--accent)",
                    }}
                  >
                    Save & Reconnect
                  </button>
                </div>
              </div>
            </form>
          </Dialog.Content>
        </div>
      </Dialog.Portal>
    </Dialog>
  );
}
