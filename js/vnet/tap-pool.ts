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
 * @param {FrameStream} tap
 * @returns {{ tap: FrameStream, leased: () => boolean, lease: (stream: FrameStream) => () => void }}
 */
export function makeSlot(tap: FrameStream): {
  tap: FrameStream;
  leased: () => boolean;
  lease: (stream: FrameStream) => () => void;
} {
  const tapWriter = tap.writable.getWriter();
  type Lease = {
    guestWriter: WritableStreamDefaultWriter;
    guestReader: ReadableStreamDefaultReader;
  };
  /** @type {Lease | null} current lease */
  let current: Lease | null = null;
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
      const c = current as Lease | null;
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
      // Acquire BOTH the guest reader and writer SYNCHRONOUSLY here (not inside
      // the async pump), and release BOTH synchronously in release(). This is
      // what makes a lease→release→re-lease of the SAME guest stream (a stack
      // re-cycle: disable() then enable() re-leases the guest's live port onto a
      // fresh pool slot) safe: a reader/writer acquired inside the pump's async
      // IIFE stays locked until its pending read/write settles (i.e. until the
      // guest next sends a frame), so a prompt re-lease raced `getReader()`
      // against that lingering lock → `TypeError: ReadableStream is locked`,
      // silently half-attaching the port (RX alive, TX dead — timing-dependent,
      // presenting as flaky). releaseLock() frees the lock immediately even with
      // a pending read/write (the pending op rejects, which the pump swallows),
      // so synchronous acquire+release removes the race entirely.
      const guestReader = stream.readable.getReader();
      const guestWriter = stream.writable.getWriter();
      const lease: Lease = { guestWriter, guestReader };
      current = lease;
      // Guest → tap pump, generation-guarded so release stops it without
      // touching the tap writer (which must survive for the next lease).
      (async () => {
        try {
          for (;;) {
            const { value, done } = await guestReader.read();
            if (done || gen !== myGen) break;
            if (value) await tapWriter.write(value);
          }
        } catch {
          // guest stream torn down, or the reader lock was released by release()
          // (its pending read rejects) — either way, stop pumping.
        }
      })();
      return function release() {
        if (gen === myGen) gen++;
        if (current === lease) current = null;
        try {
          guestReader.releaseLock();
        } catch {}
        try {
          guestWriter.releaseLock();
        } catch {}
      };
    },
  };
}
