// dispatch.ts — accepted lwIP TCP connection → proxy plugin (with optional TLS 1.3 termination).
import { fromIpv6, isYore6Address } from "../yore6-addr.ts";
import { loadProxy } from "./registry.ts";
import type { ProxyConn } from "./types.ts";
import type { Opener } from "../reach.ts";
import type { TcpConn } from "../services.ts";
import { readLocalStorage } from "../../../../platform/storage.ts";
import { DEFAULT_TLS_ZONES, isAllowedTlsHostname } from "./tls-x509.ts";
import { getLeafCertForHostname } from "./local-ca.ts";
import { acceptTls13Connection, TlsAlertError, type TlsServerSession } from "./tls13.ts";

const dbgEnabled = () => readLocalStorage("yore.vnet.yore6Debug") === "1";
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
  binding: { owner: string; identity: string; port: number; protocol: string; dnsZone?: string },
  opener: Opener,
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

  dbg("accept", destAddr || "gateway", "port", binding.port, "owner", binding.owner);
  activeConns++;

  void (async () => {
    let tlsSession: TlsServerSession | null = null;
    try {
      let appSocket: TcpConn = socket;
      let tlsSni: string | undefined;

      if (binding.protocol === "https") {
        const allowedZones = binding.dnsZone ? [binding.dnsZone] : DEFAULT_TLS_ZONES;
        tlsSession = await acceptTls13Connection(socket, {
          alpnProtocols: ["http/1.1"],
          async selectCertificate(sni) {
            if (!isAllowedTlsHostname(sni, allowedZones)) {
              dbg("tls reject SNI:", sni);
              return null;
            }
            const leaf = await getLeafCertForHostname(sni, { allowedZones });
            return { certDer: leaf.certDer, privateKey: leaf.privateKey };
          },
        });
        appSocket = tlsSession.socket;
        tlsSni = tlsSession.sni;
        dbg("tls13 ready", tlsSni, "alpn", tlsSession.alpn ?? "-");
      }

      const proxyConn: ProxyConn = {
        peerKey: "", // HTTP plugin fills from Host (full key)
        port: binding.port,
        protocol: binding.protocol,
        destAddr,
        ownSide: opener !== "neighbor",
        ...(tlsSni ? { tlsSni } : {}),
        socket: appSocket,
      };

      const mod = await loadProxy(binding.owner);
      await mod.handleConnection(proxyConn);
    } catch (err) {
      if (err instanceof TlsAlertError) {
        dbg("tls alert:", err.message);
      } else {
        console.warn("[vnet-yore6] plugin error:", err);
      }
      if (tlsSession) {
        await tlsSession.close().catch(() => {});
      } else {
        try {
          await socket.writable.close();
        } catch {
          /* ignore */
        }
      }
    } finally {
      activeConns = Math.max(0, activeConns - 1);
    }
  })();
}
