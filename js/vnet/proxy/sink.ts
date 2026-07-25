// sink.ts — wan0 TUN without Wisp: terminate cb6 TCP, drop/close the rest.
// Used when vnet is up and proxy bindings exist but the clearnet uplink is off.

import { Slirp, type TCPConnection, type UdpDatagram } from "../wan/slirp.ts";
import { wrapIp } from "../wan/wan.ts";
import { tryHandleCb6Tcp } from "./dispatch.ts";

export interface Cb6SinkConfig {
  routerMac: Uint8Array;
  routerIp: Uint8Array;
  routerIp6: Uint8Array;
  lan: { network: Uint8Array; mask: Uint8Array };
  lan6: { network: Uint8Array; prefixLen: number };
}

export interface Cb6SinkHandle {
  disable(): void;
}

type TunLike = {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
};

/**
 * Attach a Slirp terminator to the TUN that only services cb6 destinations.
 */
export function enableCb6Sink(tun: TunLike, cfg: Cb6SinkConfig): Cb6SinkHandle {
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
      if (tryHandleCb6Tcp(conn, destIp, destPort)) return;
      // Non-cb6 while uplink is off — refuse.
      conn.close();
    },
    onUdpDatagram(_dg: UdpDatagram) {
      /* drop */
    },
  };
  const slirp = new Slirp(ctx);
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
      reader.cancel().catch(() => {});
      writer.releaseLock();
    },
  };
}
