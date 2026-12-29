// ninep-tcp.js — 9P2000.L over TCP on the virtual LAN.
//
// Binds the existing 9P server (vendor/linux-wasm/runtime/ninep/server.ts —
// bytes-in/bytes-out over injected VFS backends, already cid-multiplexed) to a
// vnet TCP listener on the standard 9pfs port (564). Any Linux guest in
// Machines then mounts pc's real VFS with the STOCK tcp transport — no
// paravirtual device model needed:
//
//   mount -t 9p -o trans=tcp,port=564,version=9p2000.L,msize=65536 <gateway> /mnt/yore
//
// (The wasm Linux guest keeps its virtio-9p mount — same server code, different
// transport binding; see vendor/linux-wasm/runtime/virtio/ninep-device.ts.)
//
// Framing: 9P messages are already self-delimiting — size[4] (LE, inclusive)
// type[1] tag[2] … — and a TCP stream carries them back-to-back, so the only
// transport work is a splitter that accumulates stream bytes into whole frames
// and feeds them to server.handle(bytes, cid). One cid per TCP connection keeps
// each mount's fid namespace + negotiated msize isolated (the same isolation
// the per-device cid gives virtio mounts).
//
// The frame splitter (`createNinePFramer`) is pure and bun-tested; the service
// registration (`serveNinePTcp`) takes the server via injection so this module
// stays importable headless.

import { registerService, connSurface, type TcpConn } from "./services.ts";

export const NINEP_TCP_PORT = 564; // standard 9pfs port

// A 9P frame can't be smaller than its 7-byte header. Anything claiming less
// is a desync; anything absurdly large is garbage (the server caps msize at
// 512 KiB — allow headroom, reject beyond 2 MiB).
const MIN_FRAME = 7;
const MAX_FRAME = 2 * 1024 * 1024;

function byteAt(bytes: Uint8Array, index: number): number {
  const byte = bytes[index];
  if (byte === undefined) throw new RangeError(`9P frame byte ${String(index)} is missing`);
  return byte;
}

/**
 * Accumulate stream chunks into whole 9P frames.
 * @param {(frame: Uint8Array) => void} onFrame  called with each complete frame
 *   (size header included — that's what server.handle expects)
 * @param {(reason: string) => void} onError  unrecoverable desync — caller
 *   should close the connection
 * @returns {(chunk: Uint8Array) => void} feed
 */
export function createNinePFramer(
  onFrame: (frame: Uint8Array) => void,
  onError: (reason: string) => void,
): (chunk: Uint8Array) => void {
  /** @type {Uint8Array} */
  let buf: Uint8Array = new Uint8Array(0);
  let dead = false;
  return function feed(chunk) {
    if (dead) return;
    if (buf.length === 0) {
      buf = chunk;
    } else {
      const next = new Uint8Array(buf.length + chunk.length);
      next.set(buf, 0);
      next.set(chunk, buf.length);
      buf = next;
    }
    for (;;) {
      if (buf.length < 4) return;
      const size =
        byteAt(buf, 0) | (byteAt(buf, 1) << 8) | (byteAt(buf, 2) << 16) | (byteAt(buf, 3) << 24);
      if (size < MIN_FRAME || size > MAX_FRAME) {
        dead = true;
        onError(`9p/tcp: bad frame size ${String(size)}`);
        return;
      }
      if (buf.length < size) return;
      const frame = buf.slice(0, size);
      buf = buf.slice(size);
      onFrame(frame);
    }
  };
}

/**
 * Register the 9P service on the virtual LAN. The listener starts when the LAN
 * is up (now, if already enabled).
 * @param {{ handle: (bytes: Uint8Array, cid: number) => Promise<Uint8Array> | Uint8Array }} server
 *   a createNinePServer instance (or anything speaking its handle contract)
 * @param {{ port?: number, allocCid?: () => number }} [opts]
 *   Pass `allocCid` when the server is SHARED with other transports (the
 *   Machines virtio-9p bridge draws from sdk/system/vnet/internal/guest-services.js's allocator) —
 *   a private counter here would collide cids, silently sharing fid
 *   namespaces across transports. The private fallback is only for a server
 *   instance this listener exclusively owns (tests).
 * @returns {{ port: number, unregister: () => void }}
 */
export function serveNinePTcp(
  server: { handle: (bytes: Uint8Array, cid: number) => Promise<Uint8Array> | Uint8Array },
  opts: { port?: number; allocCid?: () => number } = {},
): { port: number; unregister: () => void } {
  const port = opts.port ?? NINEP_TCP_PORT;
  let nextCid = 1;
  const allocCid = opts.allocCid ?? (() => nextCid++);
  return registerService({
    port,
    label: "9P file sharing",
    service: "9p",
    onConnection(conn: TcpConn) {
      const cid = allocCid();
      const surface = connSurface(conn);
      // Requests are answered strictly in arrival order per connection (a 9P
      // client may pipeline by tag; ordered replies are always legal).
      /** @type {Uint8Array[]} */
      const queue: Uint8Array[] = [];
      let draining = false;
      let closed = false;
      const isClosed = () => closed;
      surface.onClose(() => {
        closed = true;
      });
      async function drain() {
        if (draining) return;
        draining = true;
        try {
          while (!closed && queue.length) {
            const frame = queue.shift() as Uint8Array;
            let reply;
            try {
              reply = await server.handle(frame, cid);
            } catch (err) {
              // server.handle already maps VFS errors to Rlerror; reaching here
              // means a protocol-level failure — the stream is not recoverable.
              console.warn("9p/tcp: handle threw:", err);
              surface.close();
              return;
            }
            if (isClosed()) return;
            surface.write(reply);
          }
        } finally {
          draining = false;
        }
      }
      const feed = createNinePFramer(
        (frame) => {
          queue.push(frame);
          void drain().catch((error: unknown) => {
            console.warn("9p/tcp: drain failed:", error);
            surface.close();
          });
        },
        (reason) => {
          console.warn(reason);
          surface.close();
        },
      );
      surface.onData(feed);
    },
  });
}
