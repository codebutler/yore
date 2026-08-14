// dispatch.ts — accepted lwIP TCP connection → proxy plugin.
import { fromIpv6, isYore6Address } from "../yore6-addr.ts";
import { loadProxy } from "./registry.ts";
import type { ProxyConn } from "./types.ts";
import type { TcpConn } from "../services.ts";

const dbgEnabled = () => {
  try {
    return globalThis.localStorage?.getItem("yore.vnet.yore6Debug") === "1";
  } catch {
    return false;
  }
};
function dbg(...args: unknown[]) {
  if (dbgEnabled()) console.log("[vnet-yore6]", ...args);
}

let activeConns = 0;

export function yore6ActiveConnections(): number {
  return activeConns;
}

/** Dispatch one connection accepted by the generic lwIP service listener. */
export function dispatchProxyConnection(
  socket: TcpConn,
  binding: { appId: string; identity: string; port: number; protocol: string },
): void {
  const destAddr = socket.local?.address ?? "";
  if (isYore6Address(destAddr)) {
    const decoded = fromIpv6(destAddr);
    if (!decoded || decoded.identity !== binding.identity) {
      dbg("close: identity mismatch", binding.identity, destAddr);
      void socket.writable.close().catch(() => {});
      return;
    }
  }

  dbg("accept", destAddr || "gateway", "port", binding.port, "app", binding.appId);
  activeConns++;

  const proxyConn: ProxyConn = {
    peerKey: "", // HTTP plugin fills from Host (full key)
    port: binding.port,
    protocol: binding.protocol,
    destAddr,
    socket,
  };

  void (async () => {
    try {
      const mod = await loadProxy(binding.appId);
      await mod.handleConnection(proxyConn);
    } catch (err) {
      console.warn("[vnet-yore6] plugin error:", err);
      try {
        await socket.writable.close();
      } catch {
        /* ignore */
      }
    } finally {
      activeConns = Math.max(0, activeConns - 1);
    }
  })();
}
