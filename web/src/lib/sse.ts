import { getStoredToken, isSameOriginPath } from "./api";
import type { SseDeltaEvent, SseHelloEvent, StreamConnectionMode } from "./types";

export interface RawSseFrame {
  event: string;
  id: string;
  data: string;
}

/**
 * Pure incremental SSE stream parser (RFC 8895 / WHATWG EventSource format).
 * Handles arbitrary UTF-8 chunk boundaries and `\r\n` / `\n` line endings.
 */
export class SseStreamParser {
  private buffer = "";
  private eventName = "message";
  private eventId = "";
  private dataLines: string[] = [];

  feed(chunk: string): RawSseFrame[] {
    this.buffer += chunk;
    const frames: RawSseFrame[] = [];
    let nl = this.buffer.indexOf("\n");
    while (nl !== -1) {
      let line = this.buffer.slice(0, nl);
      if (line.endsWith("\r")) line = line.slice(0, -1);
      this.buffer = this.buffer.slice(nl + 1);

      if (line === "") {
        if (this.dataLines.length > 0) {
          frames.push({
            event: this.eventName || "message",
            id: this.eventId,
            data: this.dataLines.join("\n"),
          });
        }
        this.eventName = "message";
        this.dataLines = [];
      } else if (!line.startsWith(":")) {
        const colon = line.indexOf(":");
        const field = colon === -1 ? line : line.slice(0, colon);
        let value = colon === -1 ? "" : line.slice(colon + 1);
        if (value.startsWith(" ")) value = value.slice(1);
        if (field === "event") this.eventName = value;
        else if (field === "id") this.eventId = value;
        else if (field === "data") this.dataLines.push(value);
      }

      nl = this.buffer.indexOf("\n");
    }
    return frames;
  }
}

export interface FleetStreamCallbacks {
  onMode: (mode: StreamConnectionMode) => void;
  onHello: (ev: SseHelloEvent) => void;
  onDelta: (ev: SseDeltaEvent) => void;
  onAuthError: (status: 401 | 403) => void;
}

const SSE_IDLE_WATCHDOG_MS = 65_000;

/**
 * Auth-safe fetch()+ReadableStream SSE client.
 * Never puts bearer tokens in URLs; guards against stale reconnect races with a
 * monotonic connection generation counter and resets on silent half-open drops via
 * a 65s idle watchdog (server emits `ping` every 25s).
 */
export function startFleetEventStream(callbacks: FleetStreamCallbacks): {
  stop: () => void;
  reconnectNow: () => void;
} {
  let stopped = false;
  let connGen = 0;
  let controller: AbortController | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let watchdogTimer: ReturnType<typeof setTimeout> | null = null;
  let attempt = 0;
  let lastEventId = "";

  const clearTimers = () => {
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    if (watchdogTimer !== null) {
      clearTimeout(watchdogTimer);
      watchdogTimer = null;
    }
  };

  const resetWatchdog = (gen: number, ac: AbortController) => {
    if (watchdogTimer !== null) clearTimeout(watchdogTimer);
    watchdogTimer = setTimeout(() => {
      if (stopped || gen !== connGen) return;
      ac.abort();
      scheduleReconnect(gen);
    }, SSE_IDLE_WATCHDOG_MS);
  };

  const scheduleReconnect = (gen: number) => {
    if (stopped || gen !== connGen) return;
    clearTimers();
    const baseMs = Math.min(30_000, 1000 * 2 ** Math.min(attempt, 5));
    const jitter = Math.floor(Math.random() * 450);
    attempt += 1;
    callbacks.onMode("polling");
    retryTimer = setTimeout(() => {
      if (stopped || gen !== connGen) return;
      void connect();
    }, baseMs + jitter);
  };

  const connect = async () => {
    if (stopped) return;
    const gen = ++connGen;
    clearTimers();
    controller?.abort();
    const ac = new AbortController();
    controller = ac;

    const path = "/v1/events";
    const headers = new Headers({
      Accept: "text/event-stream",
      "Cache-Control": "no-cache",
    });
    const tok = getStoredToken();
    if (tok && isSameOriginPath(path)) {
      headers.set("Authorization", `Bearer ${tok}`);
    }
    if (lastEventId) {
      headers.set("Last-Event-ID", lastEventId);
    }

    callbacks.onMode(attempt === 0 ? "connecting" : "polling");

    try {
      const resp = await fetch(path, {
        method: "GET",
        headers,
        signal: ac.signal,
        cache: "no-store",
      });
      if (stopped || gen !== connGen) return;

      if (resp.status === 401 || resp.status === 403) {
        clearTimers();
        callbacks.onMode("auth_required");
        callbacks.onAuthError(resp.status);
        return;
      }
      if (!resp.ok || !resp.body) {
        scheduleReconnect(gen);
        return;
      }

      attempt = 0;
      callbacks.onMode("live");
      resetWatchdog(gen, ac);

      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      const parser = new SseStreamParser();

      while (!stopped && gen === connGen) {
        const { done, value } = await reader.read();
        if (stopped || gen !== connGen) return;
        if (done) break;
        resetWatchdog(gen, ac);
        const text = decoder.decode(value, { stream: true });
        for (const frame of parser.feed(text)) {
          if (frame.id) lastEventId = frame.id;
          try {
            if (frame.event === "hello") {
              callbacks.onHello(JSON.parse(frame.data) as SseHelloEvent);
            } else if (frame.event === "fleet_delta") {
              callbacks.onDelta(JSON.parse(frame.data) as SseDeltaEvent);
            }
            // `ping` frames reset the watchdog above without triggering fetches.
          } catch {
            // Ignore malformed SSE payload rather than killing the stream.
          }
        }
      }
      if (!stopped && gen === connGen) scheduleReconnect(gen);
    } catch {
      if (stopped || gen !== connGen) return;
      scheduleReconnect(gen);
    }
  };

  void connect();

  return {
    stop() {
      stopped = true;
      connGen += 1;
      clearTimers();
      controller?.abort();
    },
    reconnectNow() {
      if (stopped) return;
      attempt = 0;
      clearTimers();
      controller?.abort();
      void connect();
    },
  };
}
