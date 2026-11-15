// v86-9p-bridge.js — host half of the Machines virtio-9p pc-VFS mount (#428-B).
//
// The v86 worker's pluggable 9p device (config `filesystem.handle9p`, built
// into the vendored libv86 bundle) forwards each raw 9P T-message frame to the
// host as a "9p-request" message. This bridge feeds the frame to pc's SHARED
// 9P server — the same cid-isolated instance behind the TCP :564 export
// (sdk/system/vnet/internal/guest-services.js) — under one cid per VM boot, and posts the R-message
// back as "9p-reply". The worker-side device matches replies to guest buffers
// by 9P tag, so out-of-order async replies are fine; the request `id` only
// routes each reply to its callback.
//
// Dependency-injected (server + cid + postReply) so the full round-trip runs
// headless under bun test with a real createNinePServer over a fake vfs.
// Real-dep wiring lives in backends/v86.ts boot().

/**
 * @param {{
 *   server: { handle: (bytes: Uint8Array, cid: number) => Promise<Uint8Array | null> | Uint8Array | null },
 *   cid: number,
 *   postReply: (id: number, bytes: Uint8Array) => void,
 *   onError?: (...args: unknown[]) => void,
 * }} opts
 */
export function createNinePBridge({
  server,
  cid,
  postReply,
  onError = console.warn,
}: {
  server: {
    handle: (bytes: Uint8Array, cid: number) => Promise<Uint8Array | null> | Uint8Array | null;
  };
  cid: number;
  postReply: (id: number, bytes: Uint8Array) => void;
  onError?: (...args: unknown[]) => void;
}) {
  let closed = false;
  const isClosed = () => closed;
  return {
    cid,
    /** @param {number} id @param {Uint8Array} bytes */
    async handleRequest(id: number, bytes: Uint8Array) {
      if (closed) return;
      let reply;
      try {
        reply = await server.handle(bytes, cid);
      } catch (err) {
        // server.handle already maps VFS errors to Rlerror; reaching here is a
        // protocol-level failure. Drop the request — the guest kernel times
        // out / flushes the tag — rather than killing the VM.
        onError("9p/virtio: handle threw:", err);
        return;
      }
      if (!isClosed() && reply) postReply(id, reply);
    },
    /** Stop forwarding (VM shutdown) — late server replies are dropped. */
    close() {
      closed = true;
    },
  };
}
