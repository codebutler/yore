// wm-servicer.ts — main-thread peer for /dev/pcwm SAB rounds (pc-wm.js).
// DOM-free leaf (SharedArrayBuffer + Atomics only). Decodes guest frames with
// winepc-abi and fans them out; host→guest replies sit in a queue drained by READ.
//
// READ must never hold the SAB turn while empty: WRITE (CREATE/FLUSH) shares
// the same turn protocol, so a blocking empty-READ starves guest painting.
//
// ── REPLY FIRST, DISPATCH SECOND — do not reorder ──────────────────────────
// Every round is a SYNCHRONOUS `Atomics.wait` on the guest's only thread
// (pc-wm.js `round()`), so any host work done before the reply is time the
// whole emulator is parked. Complete the SAB round (copy the frame out,
// `reply()`) BEFORE running `onGuestMessage`, which does the expensive
// host-side window/compositing work. The guest's write() only needs "bytes
// accepted", not "pixels painted", so replying early is semantically correct
// AND lets host paint overlap with the guest continuing. `frame` is already an
// owned copy (`data.slice`), so the guest reusing the SAB data region after
// the reply cannot corrupt it. A regression test pins the ordering.
//
// ── What this does NOT fix (measured — don't re-derive it) ─────────────────
// This ordering is correct on its own merits, but it is NOT the cause of the
// "mIRC is unresponsive after the nag closes" freeze, and changing it did not
// resolve that freeze. Measuring the counter DELTAS across the stall window
// (not the cumulative totals — that mistake is what made host round-trips look
// guilty) shows the host is essentially idle throughout:
//
//   Δ across a 23.2s stall: go[wm]=116 net=0 audio=0 z=0 overlay=0
//                           dispatch=6ms  gap=26959ms
//   BoxedWine's own log:    "ran main loop in 24983ms"  ← ONE slice
//
// i.e. the guest spends ~25s inside a single BoxedWine main-loop pass, making
// almost no host calls; the browser main thread is starved because the worker
// is pegged, which is what makes the page look frozen. The lever is upstream
// in BoxedWine's scheduler (kscheduler.cpp `runThreadSlice`), whose wall-clock
// caps — runSlice's `elapsedTime<9000` and mainloop's `diff>10000` — plainly
// are not bounding this build; that needs an emsdk rebuild to fix or confirm.
//
// The `dispatchMs` / `gapMs` / `serviceMs` counters and boxed-driver's
// per-drive `go` counts exist to keep this measurable — see stats() and
// `yore.wine.bwInputDebug`. Attribute a freeze with DELTAS across the window.

import { decodePcwmMessage, type DecodedPcwmMessage } from "../../winepc-abi.ts";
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
   * (pc-wm.js `round()`), so until #the reply-first change this was time the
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
  onGuestMessage: (msg: DecodedPcwmMessage) => void,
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
          const frame = data.slice(0, len);
          const msg = decodePcwmMessage(frame);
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
              console.warn(`[bw-pcwm] SLOW dispatch ${msg.type} ${Math.round(dms)}ms`);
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
        console.error("[bw-pcwm] service error", e);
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
    },
  };
  // SAB-native wake (see sab-pump.ts) — the postMessage go stays as fallback.
  armTurnPump(
    ctrl,
    I_TURN,
    TURN_WORKER,
    () => api.service(),
    () => closed,
  );
  return api;
}
