// Telnet over the virtual LAN — vnet gateway :23.
//
// Registered when shell-server serving is enabled; unregistered when off.
// Guests reach the host pc ash shell with stock telnet:
//   telnet <gateway>
// Wine's telnet.exe against the gateway works the same way.

import {
  registerService,
  setServiceHandler,
  connSurface,
  type TcpConn,
} from "../../vnet/internal/services.ts";
import { acceptConnection } from "./sessions.ts";
import { TELNET_PORT, wrapTelnetSurface } from "./telnet.ts";
import { getServingEnabledSync } from "../config.ts";
import { readLocalStorage } from "../../../platform/storage.ts";

let handle: { port: number; unregister: () => void } | null = null;
/** True while startTelnetTcp has the live accept handler installed. */
let active = false;

function onTelnetConnection(conn: TcpConn): void {
  if (!getServingEnabledSync() || !active) {
    // Serving flipped off mid-flight — refuse.
    try {
      void conn.readable.cancel().catch(() => {});
    } catch {
      /* */
    }
    try {
      void conn.writable
        .getWriter()
        .close()
        .catch(() => {});
    } catch {
      /* */
    }
    return;
  }
  const surface = connSurface(conn);
  const port = TELNET_PORT;
  // Trace accepts when net/shell debug is on — stacked :23 listeners show up
  // as two accepts for one Flynn ActiveOpen (got=18 = two IAC greetings).
  if (readLocalStorage("yore.shellServer.acceptDebug") === "1")
    console.log("[shell-server] telnet accept", port);
  acceptConnection({
    surface,
    transport: "telnet",
    peer: `vnet:${String(port)}`,
    wrapSurface: (surf, session) => wrapTelnetSurface(surf, session),
  }).catch((err: unknown) => {
    console.warn("[shell-server] telnet accept failed:", err);
    try {
      surface.close();
    } catch {
      /* */
    }
  });
}

/**
 * Start listening on vnet :23 (idempotent). No-op if already registered.
 * The vnet stack attaches listeners when the LAN is up.
 *
 * stop→start rebinds the handler on the existing registration instead of
 * opening a second lwIP listen (which stacked accept loops and doubled IAC
 * greetings into Flynn's first TCPRcv).
 */
export function startTelnetTcp(opts: { port?: number } = {}): void {
  const port = opts.port ?? TELNET_PORT;
  if (handle && active) return;
  active = true;
  if (handle) {
    // Re-enable after stopTelnetTcp without a second listen().
    setServiceHandler(port, onTelnetConnection, "telnetd (Yore Shell)");
    return;
  }
  handle = registerService({
    port,
    label: "telnetd (Yore Shell)",
    service: "shell",
    onConnection: onTelnetConnection,
  });
}

/** Stop accepting new :23 sessions (idempotent). Active sessions are left
 *  alone — caller should kickAll() if a hard stop is wanted. Keeps the lwIP
 *  listen registered so a later startTelnetTcp() can rebind without stacking
 *  accept loops. */
export function stopTelnetTcp(): void {
  if (!handle) return;
  active = false;
  try {
    setServiceHandler(handle.port, onTelnetConnection, "telnetd (Yore Shell, stopped)");
  } catch {
    /* */
  }
}

export function isTelnetListening(): boolean {
  return !!handle && active;
}
