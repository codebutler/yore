// wm-servicer.ts — main-thread peer for /dev/yorewm SAB rounds (yore-wm.js).
// DOM-free leaf (SharedArrayBuffer + Atomics only). Decodes guest frames with
// yorewm-abi and fans them out; host→guest replies sit in a queue drained by READ.
//
// READ must never hold the SAB turn while empty: WRITE (CREATE/FLUSH) shares
// the same turn protocol, so a blocking empty-READ starves guest painting.
//
// ── REPLY FIRST, DISPATCH SECOND — do not reorder ──────────────────────────
// Every round is a SYNCHRONOUS `Atomics.wait` on the guest's only thread
// (yore-wm.js `round()`), so any host work done before the reply is time the
// whole emulator is parked. Complete the SAB round (copy the frame out,
// `reply()`) BEFORE running `onGuestMessage`, which does the expensive
// host-side window/compositing work. The guest's write() only needs "bytes
// accepted", not "pixels painted", so replying early is semantically correct
// AND lets host paint overlap with the guest continuing. `frame` is already an
// owned copy (`data.slice`), so the guest reusing the SAB data region after
// the reply cannot corrupt it. A regression test pins the ordering.
//
// ── The #859 freeze, fully attributed (measured — don't re-derive it) ──────
// The "ran main loop in 25s" stalls were guest SAB rounds sitting UNSERVICED,
// three distinct mechanisms deep (an emulator-side fd/syscall probe + Chrome
// traces named each one; earlier scheduler theories were all wrong):
//   1. bindCanvas seeded view.image via ctx.getImageData — a GPU readback on
//      the first flush of every guest window (31.9s under software GL).
//      Fixed: construct the ImageData instead (rootless-host.ts).
//   2. The postMessage "go" wake is deferred by Chromium while the worker
//      never yields mid-round — every scheduled message sat until an
//      incidental worker GC (25-38s). Fixed: guest bridges Atomics.notify
//      the turn word and servicers arm an Atomics.waitAsync pump
//      (sab-pump.ts); the go stays as fallback.
//   3. Main-thread putImageData: GPU absorb time parked the renderer (A/B
//      skipBlitUpload 29s → 0.6s). Coalescing on main could not fix it —
//      same thread still paid. Fixed: rootless-paint-worker.ts owns each
//      hwnd's OffscreenCanvas + conversion + upload; main only posts
//      transferred BGRA copies. Queued-flush coalesce + scratch reuse below
//      remain as host-side hygiene, not the freeze fix.
//
// The `dispatchMs` / `gapMs` / `serviceMs` counters and boxed-driver's
// per-drive `go` counts exist to keep this measurable — see stats() and
// `yore.wine.bwInputDebug`. Attribute a freeze with DELTAS across the window,
// and note gapMs includes guest execution time between rounds — it is NOT a
// wake-latency metric.

import { decodeYoreMessage, type DecodedYoreMessage } from "../../yorewm-abi.ts";
import { armTurnPump } from "../../sab-pump.ts";

const WM_OP = { WRITE: 1, READ: 2, POLL: 3 } as const;
const I_TURN = 0;
const I_OP = 1;
const I_A = 3; // READ maxlen
const I_B = 4; // READ nonblock
const I_STATUS = 6;
const I_LEN = 7;
const HEADER_SLOTS = 8;
const DATA_OFFSET = HEADER_SLOTS * 4;
const TURN_WORKER = 0;
const TURN_SERVICER = 1;
const EAGAIN = 11;
const EINVAL = 22;
const EIO = 5;
const DEFAULT_DATA_BYTES = 512 * 1024;

export function createWmSab(dataBytes = DEFAULT_DATA_BYTES): SharedArrayBuffer {
  return new SharedArrayBuffer(DATA_OFFSET + dataBytes);
}

/**
 * Turn-word address, exported so an observer (freeze-watch) can read whether
 * the guest is currently parked on a round WITHOUT going through service() —
 * `Atomics.load(new Int32Array(sab, 0, WM_HEADER_SLOTS), WM_I_TURN) ===
 * WM_TURN_SERVICER` means the guest is blocked in Atomics.wait on us right now.
 * Duplicating these constants at the observer would let the protocol drift
 * silently out from under it.
 */
export const WM_I_TURN = I_TURN;
export const WM_TURN_SERVICER = TURN_SERVICER;
export const WM_HEADER_SLOTS = HEADER_SLOTS;

export interface WmStats {
  /** Guest→host frames decoded (CREATE / FLUSH / …). */
  writes: number;
  /** READ rounds the guest ran. */
  reads: number;
  /** READ rounds that had nothing queued. */
  readsEmpty: number;
  /** POLL rounds the guest ran. */
  polls: number;
  /** Host→guest frames actually handed to the guest. */
  delivered: number;
  /** Host→guest frames still waiting for a guest READ. */
  queued: number;
  /**
   * Wall ms spent inside `onGuestMessage` (host-side window/compositing work).
   * Every SAB round is a blocking `Atomics.wait` on the guest's ONLY thread
   * (yore-wm.js `round()`), so until #the reply-first change this was time the
   * whole emulator sat frozen. Kept as a counter so a repro can attribute a
   * long BoxedWine "ran main loop in Nms" slice to host work vs guest compute.
   */
  dispatchMs: number;
  /** Wall ms inside service() overall (decode + dispatch + reply). */
  serviceMs: number;
  /**
   * Wall ms between completing one round and being handed the next `go`.
   * This is the guest-resume + postMessage + main-thread-scheduling latency —
   * the per-round overhead that multiplies by round count.
   */
  gapMs: number;
}

export interface WmServicer {
  service(): void;
  pushHostToGuest(bytes: Uint8Array): void;
  /**
   * Live SAB round counters. `reads`/`polls` staying flat while `queued` grows
   * is the signature of a guest that never drains host→guest input — the one
   * measurement that separates "host isn't sending" from "guest isn't reading"
   * (see .claude/rules/wine.md; yore.wine.bwInputDebug prints it every 2s).
   */
  stats(): WmStats;
  close(): void;
}

export function createWmServicer(
  sab: SharedArrayBuffer,
  onGuestMessage: (msg: DecodedYoreMessage) => void,
  pumpOpts?: {
    /**
     * Arm the SAB-native wake (sab-pump.ts). Opt-in by the page driver only:
     * an armed Atomics.waitAsync waiter keeps a Node/bun process alive, so
     * headless tests (which call service() directly) must not arm one.
     */
    sabWake?: boolean;
  },
): WmServicer {
  const ctrl = new Int32Array(sab, 0, HEADER_SLOTS);
  const data = new Uint8Array(sab, DATA_OFFSET);
  const capacity = sab.byteLength - DATA_OFFSET;
  const outQ: Uint8Array[] = [];
  const counters = {
    writes: 0,
    reads: 0,
    readsEmpty: 0,
    polls: 0,
    delivered: 0,
    dispatchMs: 0,
    serviceMs: 0,
    gapMs: 0,
  };
  let closed = false;
  let lastRoundEnd = 0;
  /** Reused per-round frame copy — see the WRITE branch. */
  let scratch = new Uint8Array(0);
  /**
   * Whether this round's turn has already been handed back. Load-bearing with
   * reply-first: once `reply()` runs, the SAB round belongs to the guest again
   * and may ALREADY be a new request, so a second reply would overwrite that
   * round's status/len and re-notify — turning an accepted WRITE into an EIO
   * or corrupting the next one. The error path must therefore reply at most
   * once per round.
   */
  let replied = false;

  function reply(status: number, payload?: Uint8Array): void {
    replied = true;
    ctrl[I_STATUS] = status | 0;
    if (payload && payload.length) {
      const n = Math.min(payload.length, capacity);
      data.set(payload.subarray(0, n), 0);
      ctrl[I_LEN] = n;
    } else {
      ctrl[I_LEN] = 0;
    }
    Atomics.store(ctrl, I_TURN, TURN_WORKER);
    Atomics.notify(ctrl, I_TURN, 1);
  }

  const api: WmServicer = {
    service() {
      if (closed) return;
      if (Atomics.load(ctrl, I_TURN) !== TURN_SERVICER) return;
      const op = ctrl[I_OP] | 0;
      const tEnter = performance.now();
      if (lastRoundEnd) counters.gapMs += tEnter - lastRoundEnd;
      replied = false;
      try {
        if (op === WM_OP.WRITE) {
          const len = Math.max(0, Math.min(ctrl[I_LEN] | 0, capacity));
          // Copy the frame out FIRST so the reply can release the guest before
          // the (expensive) host-side dispatch — see the reply-first note below.
          // Into a REUSED scratch buffer, not a fresh slice(): a ~0.5MB
          // allocation per flush (thousands per session) was gigabytes of
          // main-thread GC churn (#859). The decoded message's `pixels` is a
          // view into scratch, valid only until the NEXT round — the one
          // consumer that retains frames (rootless-host queuedFlush) copies.
          if (scratch.length < len) scratch = new Uint8Array(len);
          const frame = scratch.subarray(0, len);
          frame.set(data.subarray(0, len));
          const msg = decodeYoreMessage(frame);
          counters.writes++;
          reply(len);
          if (msg) {
            const tDispatch = performance.now();
            onGuestMessage(msg);
            const dms = performance.now() - tDispatch;
            counters.dispatchMs += dms;
            // A single dispatch this slow parks every subsequent guest SAB
            // round behind it (the guest is single-threaded) — always worth a
            // warn, this is never healthy (#859's 25.8s freeze was one of
            // these hiding under a cumulative counter).
            if (dms > 250) {
              console.warn(`[bw-yorewm] SLOW dispatch ${msg.type} ${Math.round(dms)}ms`);
            }
          }
        } else if (op === WM_OP.READ) {
          const maxlen = Math.max(0, Math.min(ctrl[I_A] | 0, capacity));
          const nonblock = (ctrl[I_B] | 0) !== 0;
          counters.reads++;
          if (!outQ.length) {
            counters.readsEmpty++;
            // Always complete the round — never hold TURN_SERVICER or FLUSH stalls.
            reply(nonblock ? -EAGAIN : 0);
            return;
          }
          const next = outQ.shift()!;
          const n = Math.min(next.length, maxlen || capacity);
          counters.delivered++;
          reply(n, next.subarray(0, n));
        } else if (op === WM_OP.POLL) {
          counters.polls++;
          const readable = outQ.length ? 1 : 0;
          reply(readable | 2); // bit0 readable, bit1 writable
        } else {
          reply(-EINVAL);
        }
      } catch (e) {
        console.error("[bw-yorewm] service error", e);
        // A throw from onGuestMessage lands here AFTER the turn was released
        // (reply-first). Replying again would clobber a round the guest may
        // already own — report the dispatch failure and leave the SAB alone.
        if (!replied) reply(-EIO);
      } finally {
        const tEnd = performance.now();
        counters.serviceMs += tEnd - tEnter;
        lastRoundEnd = tEnd;
      }
    },
    pushHostToGuest(bytes) {
      if (closed || !bytes.length) return;
      outQ.push(bytes.slice());
    },
    stats() {
      return { ...counters, queued: outQ.length };
    },
    close() {
      closed = true;
      outQ.length = 0;
      // Release the pump's pending waitAsync waiter (it re-checks closed).
      Atomics.notify(ctrl, I_TURN);
    },
  };
  // SAB-native wake (see sab-pump.ts) — the postMessage go stays as fallback.
  if (pumpOpts?.sabWake) {
    armTurnPump(
      ctrl,
      I_TURN,
      TURN_WORKER,
      () => api.service(),
      () => closed,
    );
  }
  return api;
}
