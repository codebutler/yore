import { propertyAt } from "../../../std/record.ts";
import type { RelayProbeResult } from "./relay-probe.ts";

export type RelayRow = {
  readyState: number;
  probe?: RelayProbeResult;
  events: number;
  okAccepted: number;
  okRejected: number;
  lastReason?: string;
  rateLimited: number;
  closed: number;
  notices: number;
};

export type RelaySocket = Pick<
  WebSocket,
  "readyState" | "addEventListener" | "removeEventListener"
>;

// Diagnostic relay reasons have historically used String coercion, including
// malformed non-string reasons; do not rewrite the displayed wire evidence.
function relayReason(value: unknown): string {
  // oxlint-disable-next-line typescript/no-base-to-string -- Preserve the existing display coercion for raw relay reason values.
  return String(value ?? "");
}

/** Parses no relay frames and attaches no listeners while the flag is off. */
export function createRelayObserver(
  getSockets: () => Record<string, RelaySocket>,
  enabled: () => boolean,
  log: (event: string, detail: unknown) => void,
) {
  const rows = new Map<string, RelayRow>();
  const watched = new Map<string, { socket: RelaySocket; dispose: () => void }>();
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let active = false;

  function rowFor(url: string): RelayRow {
    let row = rows.get(url);
    if (!row) {
      row = {
        readyState: 0,
        events: 0,
        okAccepted: 0,
        okRejected: 0,
        rateLimited: 0,
        closed: 0,
        notices: 0,
      };
      rows.set(url, row);
    }
    return row;
  }

  function stop(): void {
    active = false;
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = null;
    for (const { dispose } of watched.values()) dispose();
    watched.clear();
  }

  function observe(): void {
    if (!enabled()) {
      stop();
      return;
    }
    active = true;
    if (!pollTimer) pollTimer = setInterval(observe, 1000);
    const sockets = getSockets();
    for (const [url, watchedSocket] of watched)
      if (sockets[url] !== watchedSocket.socket) {
        watchedSocket.dispose();
        watched.delete(url);
      }
    for (const [url, socket] of Object.entries(sockets)) {
      const row = rowFor(url);
      row.readyState = socket.readyState;
      if (watched.has(url)) continue;
      const onMessage = (event: Event) => {
        if (!active) return;
        try {
          const raw: unknown = (event as MessageEvent<unknown>).data;
          if (typeof raw !== "string") return;
          const frame: unknown = JSON.parse(raw);
          if (!Array.isArray(frame)) return;
          const values: unknown[] = frame;
          const kind = values[0];
          if (typeof kind !== "string") return;
          if (kind === "EVENT") row.events++;
          if (kind === "OK") {
            if (values[2]) row.okAccepted++;
            else {
              row.okRejected++;
              row.lastReason = relayReason(values[3]);
              if (row.lastReason.startsWith("rate-limited:")) row.rateLimited++;
            }
          }
          if (kind === "CLOSED") {
            row.closed++;
            row.lastReason = relayReason(values[2]);
            if (row.lastReason.startsWith("rate-limited:")) row.rateLimited++;
          }
          if (kind === "NOTICE") {
            row.notices++;
            row.lastReason = relayReason(values[1]);
          }
          if (["EVENT", "OK", "CLOSED", "NOTICE"].includes(kind))
            log("frame", { url, kind, reason: row.lastReason });
        } catch {}
      };
      const onOpen = () => {
        log("open", { url });
      };
      const onError = () => {
        log("error", { url });
      };
      const onClose = () => {
        log("close", { url });
      };
      socket.addEventListener("message", onMessage);
      socket.addEventListener("open", onOpen);
      socket.addEventListener("error", onError);
      socket.addEventListener("close", onClose);
      watched.set(url, {
        socket,
        dispose() {
          socket.removeEventListener("message", onMessage);
          socket.removeEventListener("open", onOpen);
          socket.removeEventListener("error", onError);
          socket.removeEventListener("close", onClose);
        },
      });
    }
  }

  function recordProbe(url: string, result: RelayProbeResult): void {
    rowFor(url).probe = result;
    if (active) log("probe", { url, ...result });
  }

  function dump(): Record<string, RelayRow> {
    observe();
    const sockets = getSockets();
    return Object.fromEntries(
      [...rows].map(([url, row]) => [
        url,
        { ...row, readyState: propertyAt(sockets, url)?.readyState ?? 3 },
      ]),
    );
  }

  return { observe, recordProbe, dump, stop };
}
