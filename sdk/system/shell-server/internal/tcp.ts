// Telnet over the virtual LAN — vnet gateway :23.
//
// Registered when shell-server serving is enabled; unregistered when off.
// Guests reach the host pc ash shell with stock telnet:
//   telnet <gateway>
// Wine's telnet.exe against the gateway works the same way.

import { registerService, connSurface, type TcpConn } from "../../vnet/internal/services.ts";
import { acceptConnection } from "./sessions.ts";
import { TELNET_PORT, wrapTelnetSurface } from "./telnet.ts";
import { getServingEnabledSync } from "../config.ts";
import { readLocalStorage } from "../../../platform/storage.ts";

let handle: { port: number; unregister: () => void } | null = null;

function onTelnetConnection(conn: TcpConn): void {
  const surface = connSurface(conn);
  if (!getServingEnabledSync()) {
    // Serving flipped off mid-flight — refuse.
    surface.close();
    return;
  }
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
 */
export function startTelnetTcp(opts: { port?: number } = {}): void {
  if (handle) return;
  handle = registerService({
    port: opts.port ?? TELNET_PORT,
    label: "telnetd (Yore Shell)",
    service: "shell",
    onConnection: onTelnetConnection,
  });
}

/** Stop accepting new :23 sessions (idempotent). Active sessions are left
 *  alone — caller should kickAll() if a hard stop is wanted. */
export function stopTelnetTcp(): void {
  handle?.unregister();
  handle = null;
}

export function isTelnetListening(): boolean {
  return !!handle;
}
