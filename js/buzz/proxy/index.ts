// index.ts — Buzz yore6/gateway proxy plugin (IRC + OSCAR).
// Loaded via apps/buzz manifest `proxy.module` without opening the Buzz UI.

import type { ProxyConn, ProxyModule } from "../../vnet/proxy/types.ts";
import { handleIrcConnection } from "./irc/session.ts";
import { handleOscarConnection } from "./oscar/session.ts";

export const IRC_PORT = 6667;
export const OSCAR_PORT = 5190;
/** Companion ports some classic clients probe after auth. */
export const OSCAR_COMPANION_PORTS = [5191, 5192, 5193] as const;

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
  if (
    conn.protocol === "oscar" ||
    conn.port === OSCAR_PORT ||
    (OSCAR_COMPANION_PORTS as readonly number[]).includes(conn.port)
  ) {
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

export function listDnsNames(): { name: string; pubkey: string }[] {
  // Chat is gateway-first; no per-peer HTTP-style names required for v1.
  return [];
}

const mod: ProxyModule = {
  handleConnection,
  listDnsNames,
};

export default mod;
