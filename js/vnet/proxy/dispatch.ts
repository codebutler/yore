// dispatch.ts — accepted yore6 TCP → plugin handleConnection.
import { formatIp } from "../wan/codecs.ts";
import type { TCPConnection } from "../wan/slirp.ts";
import { fromIpv6, isYore6Address } from "../yore6-addr.ts";
import { getProxyBinding, loadProxy } from "./registry.ts";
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

/**
 * If dest is yore6 and a plugin claims destPort, accept and dispatch.
 * Returns true when handled (caller must not open Wisp).
 */
export function tryHandleYore6Tcp(
  conn: TCPConnection,
  destIp: Uint8Array,
  destPort: number,
): boolean {
  if (!isYore6Address(destIp)) return false;

  const destAddr = formatIp(destIp);
  const decoded = fromIpv6(destIp);
  if (!decoded) {
    dbg("rst: outside known identity", destAddr);
    conn.close();
    return true;
  }

  const binding = getProxyBinding(destPort);
  if (!binding) {
    dbg("rst: no plugin for port", destPort, destAddr);
    conn.close();
    return true;
  }
  if (binding.identity !== decoded.identity) {
    dbg("rst: identity mismatch", binding.identity, decoded.identity);
    conn.close();
    return true;
  }

  dbg("accept", destAddr, "port", destPort, "app", binding.appId);
  const socket = adaptTcpConnection(conn);
  conn.accept();
  activeConns++;

  const proxyConn: ProxyConn = {
    peerKey: "", // HTTP plugin fills from Host (full key)
    port: destPort,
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
        conn.close();
      } catch {
        /* ignore */
      }
    } finally {
      activeConns = Math.max(0, activeConns - 1);
    }
  })();

  return true;
}

/** Map slirp TCPConnection ↔ WHATWG streams (TcpConn). */
export function adaptTcpConnection(conn: TCPConnection): TcpConn {
  let dataHandler: ((d: Uint8Array) => void) | null = null;
  let closeHandler: (() => void) | null = null;
  const queue: Uint8Array[] = [];

  conn.onData = (data) => {
    const copy = data instanceof Uint8Array ? data : new Uint8Array(data);
    if (dataHandler) dataHandler(copy);
    else queue.push(copy);
  };
  const onEnd = () => {
    closeHandler?.();
  };
  conn.onShutdown = onEnd;
  conn.onClose = onEnd;

  const readable = new ReadableStream<Uint8Array>({
    start(controller) {
      dataHandler = (d) => {
        try {
          controller.enqueue(d);
        } catch {
          /* closed */
        }
      };
      closeHandler = () => {
        try {
          controller.close();
        } catch {
          /* ignore */
        }
      };
      while (queue.length) dataHandler(queue.shift()!);
    },
    cancel() {
      conn.close();
    },
  });

  const writable = new WritableStream<Uint8Array>({
    write(chunk) {
      const u8 = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk as ArrayBuffer);
      conn.write(u8);
    },
    close() {
      conn.close();
    },
    abort() {
      conn.close();
    },
  });

  return { readable, writable };
}
