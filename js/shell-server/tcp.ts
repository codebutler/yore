// Telnet over the virtual LAN — vnet gateway :23.
//
// Registered when shell-server serving is enabled; unregistered when off.
// Guests reach the host pc ash shell with stock telnet:
//   telnet <gateway>
// Wine's telnet.exe against the gateway works the same way.

import { registerService, connSurface, type TcpConn } from "../vnet/services.ts";
import { acceptConnection } from "./sessions.ts";
import { TELNET_PORT, wrapTelnetSurface } from "./telnet.ts";
import { getServingEnabledSync } from "./config.ts";

let handle: { port: number; unregister: () => void } | null = null;

/**
 * Start listening on vnet :23 (idempotent). No-op if already registered.
 * The vnet stack attaches listeners when the LAN is up.
 */
export function startTelnetTcp(opts: { port?: number } = {}): void {
  if (handle) return;
  const port = opts.port ?? TELNET_PORT;
  handle = registerService({
    port,
    label: "telnetd (pc shell)",
    onConnection(conn: TcpConn) {
      if (!getServingEnabledSync()) {
        // Serving flipped off mid-flight — refuse.
        try {
          conn.readable.cancel();
        } catch {
          /* */
        }
        try {
          conn.writable.getWriter().close();
        } catch {
          /* */
        }
        return;
      }
      const surface = connSurface(conn);
      acceptConnection({
        surface,
        transport: "telnet",
        peer: `vnet:${port}`,
        wrapSurface: (surf, session) => wrapTelnetSurface(surf, session),
      }).catch((err) => {
        console.warn("[shell-server] telnet accept failed:", err);
        try {
          surface.close();
        } catch {
          /* */
        }
      });
    },
  });
}

/** Stop the :23 listener (idempotent). Active sessions are left alone —
 *  caller should kickAll() if a hard stop is wanted. */
export function stopTelnetTcp(): void {
  if (!handle) return;
  try {
    handle.unregister();
  } catch {
    /* */
  }
  handle = null;
}

export function isTelnetListening(): boolean {
  return !!handle;
}
