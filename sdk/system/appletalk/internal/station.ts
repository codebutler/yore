// The station pump: drives one AfterTalk module instance turn by turn. It is
// the whole run loop, kept free of workers and browsers so the station worker
// (./worker.ts) and the headless tests run exactly the same code.
//
// The module's rule is that nothing calls into it from inside one of its
// imports. So the imports only queue (frames out, events, volume calls), and
// everything that goes IN — frames from the LAN, requests, volume replies — is
// queued too and handed over at the start of the next turn. A turn:
//
//   1. hand in queued frames, volume replies and requests;
//   2. `at_poll()` — repeatedly while it says work remains (0), within a
//      small time budget so a flood cannot hold the thread;
//   3. take the responses its events announced, deliver frames and volume
//      calls to the embedder;
//   4. schedule the next turn: at once if input is queued or work remains,
//      after `at_poll()`'s milliseconds for a timer, never for -1 (idle: the
//      next input schedules it). It never busy-loops.

import {
  decodeRecord,
  encodeRecord,
  OP,
  opName,
  readServerSession,
  RecordReader,
  type AtRecord,
  type ServerSession,
} from "./records.ts";
import type { AfterTalkWasm } from "./wasm.ts";

/** How a pump schedules its turns (injected so tests can drive time). */
export interface PumpTimers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  now(): number;
}

export const realTimers: PumpTimers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => {
    clearTimeout(handle as ReturnType<typeof setTimeout>);
  },
  now: () => performance.now(),
};

/** What the pump hands its embedder. */
export interface PumpOutput {
  frame(frame: Uint8Array): void;
  volumeCall(call: AtRecord): void;
  /** One turn's numbers, for the debug trace. */
  turn?(stats: TurnStats): void;
  /** Something the module refused that is not a request's answer. */
  problem?(text: string): void;
  /** A client session was lost (the `sessionLost` event): its handle, and
   *  why — 1 its server sent CloseSess, 2 nothing heard for 2 minutes. */
  sessionLost?(handle: number, reason: number): void;
  /** A Mac opened a session with this station's server (at ASP OpenSess). */
  serverSessionOpened?(session: ServerSession): void;
  /** A server session ended: 1 the Mac closed it, 2 it timed out, 3 the
   *  server stopped (records.ts SESSION_CLOSED). */
  serverSessionClosed?(id: number, reason: number): void;
  /** An ASP Attention from a server one of this station's client sessions
   *  is in: its handle, the raw AFP attention code, the minutes (its low 12
   *  bits) and the module's flags (bit 0 shutdown, 1 crash, 2 a server
   *  message, 3 disconnect). */
  clientAttention?(handle: number, code: number, minutes: number, flags: number): void;
}

export interface TurnStats {
  framesIn: number;
  /** Frames that found no room since the last turn. */
  framesLost: number;
  framesOut: number;
  polls: number;
  /** at_poll()'s last answer. */
  wait: number;
  ms: number;
}

/** The module's import callbacks feed this; the pump drains it each turn. */
export interface PumpInbox {
  frames: Uint8Array[];
  events: Uint8Array[];
  volumeCalls: Uint8Array[];
}

export function createInbox(): PumpInbox {
  return { frames: [], events: [], volumeCalls: [] };
}

/** Frames that wait for the next turn at most. What comes beyond them is lost, as
 *  on a network card whose memory is full; AppleTalk asks again. (Its largest
 *  answer is eight frames.) */
export const MOST_FRAMES_WAITING = 512;

/** Longest one turn keeps polling a module that keeps reporting work. */
const TURN_BUDGET_MS = 8;

export class StationPump {
  readonly #wasm: AfterTalkWasm;
  readonly #inbox: PumpInbox;
  readonly #out: PumpOutput;
  readonly #timers: PumpTimers;
  #framesIn: Uint8Array[] = [];
  #framesLost = 0;
  #replies: Uint8Array[] = [];
  #requests: { record: Uint8Array; settle: (r: AtRecord) => void; fail: (e: Error) => void }[] = [];
  #waiting = new Map<number, (r: AtRecord) => void>();
  #timer: unknown = null;
  #timerAt = Infinity;
  #closed = false;

  constructor(wasm: AfterTalkWasm, inbox: PumpInbox, out: PumpOutput, timers = realTimers) {
    this.#wasm = wasm;
    this.#inbox = inbox;
    this.#out = out;
    this.#timers = timers;
  }

  /** Opens the station (synchronously: nothing else is running yet). */
  open(mac: Uint8Array, logLevel: number): void {
    const status = this.#wasm.open(mac, logLevel);
    if (status !== 0) throw new Error(`at_open failed: ${String(status)}`);
    this.#schedule(0);
  }

  receiveFrame(frame: Uint8Array): void {
    if (this.#closed) return;
    if (this.#framesIn.length >= MOST_FRAMES_WAITING) {
      this.#framesLost++;
      return;
    }
    this.#framesIn.push(frame);
    this.#schedule(0);
  }

  volumeReply(record: Uint8Array): void {
    if (this.#closed) return;
    this.#replies.push(record);
    this.#schedule(0);
  }

  /** Starts a request on the next turn; settles with its response. */
  request(op: number, payload: Uint8Array = new Uint8Array(0)): Promise<AtRecord> {
    if (this.#closed) return Promise.reject(new Error("station closed"));
    return new Promise((settle, fail) => {
      this.#requests.push({ record: encodeRecord({ op, payload }), settle, fail });
      this.#schedule(0);
    });
  }

  /** Stops scheduling turns and fails everything still waiting. */
  close(reason = "station closed"): void {
    if (this.#closed) return;
    this.#closed = true;
    if (this.#timer !== null) this.#timers.clearTimeout(this.#timer);
    this.#timer = null;
    const error = new Error(reason);
    for (const r of this.#requests.splice(0)) r.fail(error);
    const failed = { id: 0, op: 0, status: -3, payload: new Uint8Array(0) };
    for (const settle of this.#waiting.values()) settle(failed);
    this.#waiting.clear();
    try {
      this.#wasm.close?.();
    } catch {
      /* module already trapped or closed */
    }
  }

  #schedule(ms: number): void {
    if (this.#closed) return;
    const at = this.#timers.now() + ms;
    if (this.#timer !== null) {
      if (this.#timerAt <= at) return;
      this.#timers.clearTimeout(this.#timer);
    }
    this.#timerAt = at;
    this.#timer = this.#timers.setTimeout(() => {
      this.#timer = null;
      this.#timerAt = Infinity;
      this.turn();
    }, ms);
  }

  /** One turn (public for tests that step the pump by hand). */
  turn(): void {
    if (this.#closed) return;
    const start = this.#timers.now();
    const framesIn = this.#framesIn.length;
    const framesLost = this.#framesLost;
    this.#framesLost = 0;
    for (const frame of this.#framesIn.splice(0)) this.#wasm.receiveFrame(frame);
    for (const reply of this.#replies.splice(0)) {
      const status = this.#wasm.volumeReply(reply);
      if (status !== 0) this.#out.problem?.(`at_volume_reply refused a reply: ${String(status)}`);
    }
    for (const r of this.#requests.splice(0)) {
      const id = this.#wasm.request(r.record);
      if (id > 0) this.#waiting.set(id, r.settle);
      else
        r.settle({ id: 0, op: decodeRecord(r.record).op, status: id, payload: new Uint8Array(0) });
    }
    let wait: number;
    let polls = 0;
    do {
      wait = this.#wasm.poll();
      polls++;
      this.#drainEvents();
    } while (wait === 0 && this.#timers.now() - start < TURN_BUDGET_MS);

    const framesOut = this.#inbox.frames.length;
    for (const frame of this.#inbox.frames.splice(0)) this.#out.frame(frame);
    for (const call of this.#inbox.volumeCalls.splice(0)) this.#out.volumeCall(decodeRecord(call));
    const ms = this.#timers.now() - start;
    this.#out.turn?.({ framesIn, framesLost, framesOut, polls, wait, ms });

    if (wait === 0 || this.#framesIn.length || this.#replies.length || this.#requests.length)
      this.#schedule(0);
    else if (wait > 0) this.#schedule(wait);
  }

  /** Events, by op: `responseReady` settles its request; the others go to
   *  the embedder (requests still pending on a lost session complete on
   *  their own, with -7). An op this pump does not know is a problem. */
  #drainEvents(): void {
    for (const bytes of this.#inbox.events.splice(0)) {
      try {
        this.#event(decodeRecord(bytes));
      } catch (error) {
        // A short or lying event record: report it, keep the turn going.
        // Retain native template coercion of arbitrary host failures, including Symbol throwing.
        // oxlint-disable-next-line typescript/restrict-template-expressions
        this.#out.problem?.(`malformed event: ${error instanceof Error ? error.message : error}`);
      }
    }
  }

  #event(event: AtRecord): void {
    switch (event.op) {
      case OP.responseReady: {
        const response = this.#wasm.takeResponse(event.id);
        const settle = this.#waiting.get(event.id);
        this.#waiting.delete(event.id);
        if (response && settle) settle(decodeRecord(response));
        return;
      }
      case OP.sessionLost: {
        const r = new RecordReader(event.payload);
        this.#out.sessionLost?.(r.u32(), r.u8());
        return;
      }
      case OP.serverSessionOpened:
        this.#out.serverSessionOpened?.(readServerSession(new RecordReader(event.payload)));
        return;
      case OP.serverSessionClosed: {
        const r = new RecordReader(event.payload);
        this.#out.serverSessionClosed?.(r.u32(), r.u8());
        return;
      }
      case OP.clientAttention: {
        const r = new RecordReader(event.payload);
        const handle = r.u32();
        const code = r.u16();
        // The minutes and flags arrived with 35fc66c; an older record ends
        // after the code.
        const minutes = r.remaining >= 2 ? r.u16() : code & 0xfff;
        const flags = r.remaining >= 1 ? r.u8() : 0;
        this.#out.clientAttention?.(handle, code, minutes, flags);
        return;
      }
      default:
        this.#out.problem?.(`unknown event op ${opName(event.op)}`);
    }
  }
}
