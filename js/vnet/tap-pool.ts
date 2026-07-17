type FrameStream = { readable: ReadableStream; writable: WritableStream };

// tap-pool.js — persistent tap-slot plumbing for the vnet bridge (js/vnet).
//
// Why this exists: the bridge is created once with a fixed pool of taps and a
// guest LEASES a slot for its time on the LAN, so the guest side swaps in and
// out without ever removing an interface. This began as a WORKAROUND for a
// tcpip.js bug (pc#433) — `stack.interfaces.remove(bridge)` corrupted lwIP's
// MEMP_SYS_TIMEOUT pool, so one bridge remove+recreate trapped the next TCP
// SYN. That bug is now FIXED in our vendored wasm (vendor/tcpip/WASM-PATCH.md:
// lwIP's bridge FDB aging timer is cancelled on remove), so bridge/tap remove
// is safe again — but the pool stays because it's still the right design:
// stable slot reuse, and re-piping a web stream after an abort trips its
// lock/cancel state whereas a persistent pump just switches sinks.
//
// A slot holds the tap's writer + reader for the tap's whole life and swaps
// the guest side in and out — re-piping a web stream after an abort trips its
// lock/cancel state, a persistent pump just switches sinks. Frames arriving
// at an unleased tap are dropped.
//
// Leaf module (no storage/bus/DOM) so the lwIP-corruption regression test can
// drive it headless under `bun test` against the real tcpip.js stack.

/**
 * (FrameStream: a paired readable/writable of ethernet frames.)
 */

/**
 * Wrap one pool tap in a leasable slot.
 * @param {{ readable: ReadableStream, writable: WritableStream }} tap
 * @returns {{ tap: any, leased: () => boolean, lease: (stream: FrameStream) => () => void }}
 */
export function makeSlot(tap: { readable: ReadableStream; writable: WritableStream }): {
  tap: any;
  leased: () => boolean;
  lease: (stream: FrameStream) => () => void;
} {
  const tapWriter = tap.writable.getWriter();
  /** @type {{ guestWriter: WritableStreamDefaultWriter } | null} current lease */
  let current: { guestWriter: WritableStreamDefaultWriter } | null = null;
  let gen = 0;

  // The tap's outbound pump: runs for the tap's whole life, forwarding frames
  // to whichever guest holds the lease (dropped when unleased).
  (async () => {
    const reader = tap.readable.getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      // Cast, not annotation: TS flow-analyzes this IIFE inline (where
      // `current` is still null — the lease assignment happens later at
      // runtime), and const-initializer narrowing re-narrows an annotated
      // binding right back to null. The cast is the CFA escape hatch.
      const c = current as { guestWriter: WritableStreamDefaultWriter } | null;
      if (c && value) c.guestWriter.write(value).catch(() => {});
    }
  })();

  return {
    tap,
    leased: () => current !== null,
    /**
     * Attach a guest frame stream. Returns the release fn (idempotent).
     * @param {FrameStream} stream
     */
    lease(stream: FrameStream) {
      if (current) throw new Error("tap slot already leased");
      const myGen = ++gen;
      const lease = { guestWriter: stream.writable.getWriter() };
      current = lease;
      // Guest → tap pump, generation-guarded so release stops it without
      // touching the tap writer (which must survive for the next lease).
      (async () => {
        const reader = stream.readable.getReader();
        try {
          for (;;) {
            const { value, done } = await reader.read();
            if (done || gen !== myGen) break;
            if (value) await tapWriter.write(value);
          }
        } catch {
          // guest stream torn down — lease is released by the caller
        } finally {
          try {
            reader.releaseLock();
          } catch {}
        }
      })();
      return function release() {
        if (gen === myGen) gen++;
        if (current === lease) current = null;
        try {
          lease.guestWriter.releaseLock();
        } catch {}
      };
    },
  };
}
