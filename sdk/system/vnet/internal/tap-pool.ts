type FrameStream = { readable: ReadableStream<Uint8Array>; writable: WritableStream<Uint8Array> };

// Opt-in tracing (shares cb.vnet.wanDebug) of frames the bridge delivers DOWN to
// a leased guest. Paired with wan.ts's `wan tun tx`, it brackets lwIP's forward:
// if the slirp emits a SYN/ACK (`wan tun tx`) but no `pool→guest` line follows,
// lwIP dropped it in the forward; if `pool→guest` fires but the guest still
// retransmits, the guest rejected the frame. Frame-level (no codecs import — this
// is a bun-tested leaf); summarizes an ethernet II IPv4 TCP/UDP frame by hand.
function poolDbgOn(): boolean {
  try {
    return readLocalStorage("yore.vnet.wanDebug") === "1";
  } catch {
    return false;
  }
}
function byteAt(frame: Uint8Array, index: number): number {
  const byte = frame[index];
  if (byte === undefined) throw new RangeError(`Ethernet frame byte ${String(index)} is missing`);
  return byte;
}
function frameSummary(f: Uint8Array): string | null {
  if (f.length < 34 || byteAt(f, 12) !== 0x08 || byteAt(f, 13) !== 0x00) return null; // not IPv4
  const ihl = (byteAt(f, 14) & 0x0f) * 4;
  const proto = byteAt(f, 14 + 9);
  const dip = `${String(byteAt(f, 14 + 16))}.${String(byteAt(f, 14 + 17))}.${String(byteAt(f, 14 + 18))}.${String(byteAt(f, 14 + 19))}`;
  const l4 = 14 + ihl;
  if (proto === 6 && f.length >= l4 + 14) {
    const dport = (byteAt(f, l4 + 2) << 8) | byteAt(f, l4 + 3);
    return `TCP → ${dip}:${String(dport)} flags 0x${byteAt(f, l4 + 13).toString(16)}`;
  }
  if (proto === 17 && f.length >= l4 + 4)
    return `UDP → ${dip}:${String((byteAt(f, l4 + 2) << 8) | byteAt(f, l4 + 3))}`;
  return null;
}

// tap-pool.js — persistent tap-slot plumbing for the vnet bridge (sdk/system/vnet/internal).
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
export function makeSlot<T extends FrameStream>(
  tap: T,
): {
  tap: T;
  leased: () => boolean;
  lease: (stream: FrameStream) => () => void;
} {
  const tapWriter = tap.writable.getWriter();
  type Lease = {
    guestWriter: WritableStreamDefaultWriter<Uint8Array>;
    guestReader: ReadableStreamDefaultReader<Uint8Array>;
  };
  /** @type {Lease | null} current lease */
  let current: Lease | null = null;
  let gen = 0;
  const currentLease = (): Lease | null => current;

  // The tap's outbound pump: runs for the tap's whole life, forwarding frames
  // to whichever guest holds the lease (dropped when unleased).
  (async () => {
    const reader = tap.readable.getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      // Read through an accessor because this pump outlives individual leases.
      const c = currentLease();
      if (c) {
        if (poolDbgOn()) {
          const s = frameSummary(value);
          if (s) console.log("[vnet-wan] pool→guest", s);
        }
        c.guestWriter.write(value).catch(() => {});
      }
    }
  })().catch((error: unknown) => {
    console.error("[vnet-wan] tap outbound pump failed", error);
  });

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
            await tapWriter.write(value);
          }
        } catch {
          // guest stream torn down, or the reader lock was released by release()
          // (its pending read rejects) — either way, stop pumping.
        }
      })().catch((error: unknown) => {
        console.error("[vnet-wan] guest-to-tap pump failed", error);
      });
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
import { readLocalStorage } from "../../../platform/storage.ts";
