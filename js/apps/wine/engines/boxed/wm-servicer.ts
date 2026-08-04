// wm-servicer.ts — main-thread peer for /dev/pcwm SAB rounds (pc-wm.js).
// DOM-free leaf (SharedArrayBuffer + Atomics only). Decodes guest frames with
// winepc-abi and fans them out; host→guest replies sit in a queue drained by READ.
//
// READ must never hold the SAB turn while empty: WRITE (CREATE/FLUSH) shares
// the same turn protocol, so a blocking empty-READ starves guest painting.

import { decodePcwmMessage, type DecodedPcwmMessage } from "../../winepc-abi.ts";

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
  const counters = { writes: 0, reads: 0, readsEmpty: 0, polls: 0, delivered: 0 };
  let closed = false;

  function reply(status: number, payload?: Uint8Array): void {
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

  return {
    service() {
      if (closed) return;
      if (Atomics.load(ctrl, I_TURN) !== TURN_SERVICER) return;
      const op = ctrl[I_OP] | 0;
      try {
        if (op === WM_OP.WRITE) {
          const len = Math.max(0, Math.min(ctrl[I_LEN] | 0, capacity));
          const frame = data.slice(0, len);
          const msg = decodePcwmMessage(frame);
          counters.writes++;
          if (msg) onGuestMessage(msg);
          reply(len);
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
        reply(-EIO);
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
}
