// index.ts — Buzz yore6/gateway proxy plugin (IRC + OSCAR).
// Loaded via apps/buzz manifest `proxy.module` without opening the Buzz UI.

import type { ProxyConn, ProxyModule } from "../../vnet/proxy/types.ts";
import { registerService } from "../../vnet/services.ts";
import type { TcpConn } from "../../vnet/services.ts";
import { handleIrcConnection } from "./irc/session.ts";
import { handleOscarConnection } from "./oscar/session.ts";

export const IRC_PORT = 6667;
export const OSCAR_PORT = 5190;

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
    conn.port === OSCAR_PORT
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

const gatewayListens = new Map<number, { port: number; unregister: () => void }>();

function listenGateway(port: number, protocol: "irc" | "oscar", label: string): void {
  if (gatewayListens.has(port)) return;
  try {
    const handle = registerService({
      port,
      label,
      onConnection(socket: TcpConn) {
        const proxyConn: ProxyConn = {
          peerKey: "",
          port,
          protocol,
          destAddr: "",
          socket,
        };
        void handleConnection(proxyConn);
      },
    });
    gatewayListens.set(port, handle);
    dbg("gateway listen", label, ":" + port);
  } catch (err) {
    // Port may already be taken (e.g. hot reload) — warn once.
    console.warn("[buzz-proxy] listen failed", label, port, err);
  }
}

/**
 * Listen on gateway IRC/OSCAR ports (IPv4 + LAN ULA). Idempotent.
 * Called from guest-services on every vnet enable.
 */
export function ensureGatewayBuzzListen(): void {
  listenGateway(IRC_PORT, "irc", "Buzz IRC");
  listenGateway(OSCAR_PORT, "oscar", "Buzz AIM/OSCAR");
}

/** Test-only: clear listener memoization for deterministic re-registration. */
export function resetGatewayBuzzListenForTests(): void {
  for (const handle of gatewayListens.values()) {
    try {
      handle.unregister();
    } catch {
      /* already dropped */
    }
  }
  gatewayListens.clear();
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
