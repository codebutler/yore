// The raw IPv6 packet boundary between lwIP and YoreNet. The TUN is owned by
// the virtual stack; the lobby only installs/removes the current peer transport.
// Keeping the reader alive while offline makes overlay routes a deliberate sink
// instead of allowing queued packets to grow or fall through to a default route.

import { openWayIn } from "./services.ts";

export interface YoreNetTunInterface {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
}

export type YoreNetOutbound = (packet: Uint8Array) => void | Promise<void>;

let current: YoreNetTunHandle | null = null;
let outbound: YoreNetOutbound | null = null;

export interface YoreNetTunHandle {
  inject(packet: Uint8Array): Promise<boolean>;
  close(): void;
}

export function attachYoreNetTun(tun: YoreNetTunInterface): YoreNetTunHandle {
  current?.close();
  const reader = tun.readable.getReader();
  const writer = tun.writable.getWriter();
  let open = true;
  const arrivals = openWayIn("neighbor");
  const isOpen = () => open;

  const handle: YoreNetTunHandle = {
    async inject(packet) {
      if (!open || current !== handle) return false;
      try {
        arrivals.packet(packet);
        await writer.write(new Uint8Array(packet));
        return true;
      } catch {
        return false;
      }
    },
    close() {
      if (!open) return;
      open = false;
      arrivals.close();
      if (current === handle) current = null;
      reader.cancel().catch(() => {});
      writer.close().catch(() => {});
    },
  };
  current = handle;

  void (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done || !isOpen()) break;
        const send = outbound;
        if (send) await send(new Uint8Array(value));
      }
    } catch {
      // Interface teardown cancels the reader.
    }
  })();

  return handle;
}

export function setYoreNetOutbound(handler: YoreNetOutbound | null): void {
  outbound = handler;
}

export function injectYoreNetPacket(packet: Uint8Array): Promise<boolean> {
  return current?.inject(packet) ?? Promise.resolve(false);
}

export function resetYoreNetTunForTests(): void {
  outbound = null;
  current?.close();
  current = null;
}
