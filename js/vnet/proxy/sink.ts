// sink.ts — wan0 TUN without Wisp: terminate yore6 TCP, drop/close the rest.
// Used when vnet is up and proxy bindings exist but the clearnet uplink is off.

import { Slirp, type TCPConnection, type UdpDatagram } from "../wan/slirp.ts";
import { wrapIp } from "../wan/wan.ts";
import { tryHandleYore6Tcp } from "./dispatch.ts";
import { tryHandleKeyedLanTcp } from "./lan-divert.ts";
import { makeSlirpOriginator, setOriginator } from "../slirp-originate.ts";

export interface Yore6SinkConfig {
  routerMac: Uint8Array;
  routerIp: Uint8Array;
  routerIp6: Uint8Array;
  lan: { network: Uint8Array; mask: Uint8Array };
  lan6: { network: Uint8Array; prefixLen: number };
}

export interface Yore6SinkHandle {
  disable(): void;
}

type TunLike = {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
};

/**
 * Attach a Slirp terminator to the TUN that only services yore6 destinations.
 */
export function enableYore6Sink(tun: TunLike, cfg: Yore6SinkConfig): Yore6SinkHandle {
  const writer = tun.writable.getWriter();
  const ctx = {
    routerMac: cfg.routerMac,
    routerIp: cfg.routerIp,
    routerIp6: cfg.routerIp6,
    lan: cfg.lan,
    lan6: cfg.lan6,
    receive(frame: Uint8Array) {
      writer.write(frame.subarray(14)).catch(() => {});
    },
    onTcpConnect(conn: TCPConnection, destIp: Uint8Array, destPort: number) {
      if (tryHandleYore6Tcp(conn, destIp, destPort)) return;
      // Keyed LAN block — cross-pc guest connect works without a clearnet uplink.
      if (tryHandleKeyedLanTcp(conn, destIp, destPort)) return;
      // Non-yore6 while uplink is off — refuse.
      conn.close();
    },
    onUdpDatagram(_dg: UdpDatagram) {
      /* drop */
    },
  };
  const slirp = new Slirp(ctx);
  // Host-originated v6 connects (inbound guestConnect serving, plan L8).
  setOriginator(makeSlirpOriginator(slirp));
  const reader = tun.readable.getReader();
  let up = true;
  void (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done || !up) break;
        if (value) slirp.handleFrame(wrapIp(cfg.routerMac, value));
      }
    } catch {
      /* cancelled */
    }
  })();

  return {
    disable() {
      if (!up) return;
      up = false;
      setOriginator(null);
      reader.cancel().catch(() => {});
      writer.releaseLock();
    },
  };
}
