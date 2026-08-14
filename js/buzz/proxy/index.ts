// index.ts — Buzz yore6/gateway proxy plugin (IRC + OSCAR).
// Loaded via apps/buzz manifest `proxy.module` without opening the Buzz UI.

import type { ProxyConn, ProxyModule } from "../../vnet/proxy/types.ts";
import { handleIrcConnection } from "./irc/session.ts";
import { handleOscarConnection } from "./oscar/session.ts";
import {
  ensureGatewayBuzzListen as ensureGatewayListeners,
  IRC_PORT,
  OSCAR_PORT,
  resetGatewayBuzzListenForTests,
} from "./gateway-listeners.ts";

export { IRC_PORT, OSCAR_PORT, resetGatewayBuzzListenForTests };

function dbg(...args: unknown[]): void {
  try {
    if (
      globalThis.localStorage?.getItem("yore.buzz.ircDebug") === "1" ||
      globalThis.localStorage?.getItem("yore.buzz.oscarDebug") === "1"
    ) {
      console.log("[buzz-proxy]", ...args);
    }
  } catch {
    /* */
  }
}

export async function handleConnection(conn: ProxyConn): Promise<void> {
  dbg("accept", conn.protocol, "port", conn.port, "dest", conn.destAddr || "(gateway)");
  if (conn.protocol === "irc" || conn.port === IRC_PORT) {
    await handleIrcConnection(conn.socket);
    return;
  }
  if (conn.protocol === "oscar" || conn.port === OSCAR_PORT) {
    await handleOscarConnection(conn.socket);
    return;
  }
  // Unknown — close quietly.
  try {
    await conn.socket.writable.close();
  } catch {
    /* */
  }
}

/**
 * Listen on gateway IRC/OSCAR ports (IPv4 + LAN ULA). Idempotent.
 * Called from guest-services on every vnet enable.
 */
export function ensureGatewayBuzzListen(): void {
  ensureGatewayListeners((socket, port, protocol) => {
    dbg("gateway listen", protocol, ":" + port);
    void handleConnection({ peerKey: "", port, protocol, destAddr: "", socket });
  });
}

export function listDnsNames(): { name: string; pubkey: string }[] {
  // Chat is gateway-first; no per-peer HTTP-style names required for v1.
  return [];
}

const mod: ProxyModule = {
  handleConnection,
  listDnsNames,
};

export default mod;
