// One bounded mailbox per app worker. The ordinary worker port remains the
// authoritative copy and ordering fallback; a renderer may consume a patch
// only when its sequence is the next one due from that port.
import type { WorkerMessage } from "../../../../gui/internal/app-worker-protocol.ts";

const HEADER_BYTES = 24;
const SLOT_BYTES = 256 * 1024;
const EMPTY = 0;
const READY = 1;
const READING = 2;
const CLOSED = 3;
const UNDEFINED_TAG = "$appWorkerUndefined";
const FLOAT64_TAG = "$appWorkerFloat64Array";
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

const STATE = 0;
const LENGTH = 1;
const SEQUENCE = 2;
const ROUND = 3;
const WINDOW = 4;
const LAST_SEQUENCE = 5;

export interface FramePatchMailbox {
  readonly state: Int32Array;
  readonly bytes: Uint8Array;
}

export function createFramePatchMailbox(): {
  buffer: SharedArrayBuffer;
  mailbox: FramePatchMailbox;
} {
  const buffer = new SharedArrayBuffer(HEADER_BYTES + SLOT_BYTES);
  return { buffer, mailbox: attachFramePatchMailbox(buffer) };
}

export function attachFramePatchMailbox(buffer: SharedArrayBuffer): FramePatchMailbox {
  return { state: new Int32Array(buffer, 0, 6), bytes: new Uint8Array(buffer, HEADER_BYTES) };
}

function jsonSafe(value: unknown, seen: Set<object>, depth: number): boolean {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    value === undefined
  )
    return true;
  if (typeof value === "number") return Number.isFinite(value) && !Object.is(value, -0);
  if (value instanceof Float64Array)
    return value.every((entry) => Number.isFinite(entry) && !Object.is(entry, -0));
  if (typeof value !== "object" || depth > 64 || seen.has(value)) return false;
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++)
        if (!Object.hasOwn(value, i) || !jsonSafe(value[i], seen, depth + 1)) return false;
      return Reflect.ownKeys(value).length === value.length + 1;
    }
    const prototype: unknown = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return false;
    const keys = Object.keys(value);
    if (Reflect.ownKeys(value).length !== keys.length) return false;
    if (keys.includes(UNDEFINED_TAG) || keys.includes(FLOAT64_TAG) || keys.includes("__proto__"))
      return false;
    for (const key of keys) {
      const property = Object.getOwnPropertyDescriptor(value, key);
      if (!property || !Object.hasOwn(property, "value")) return false;
      if (!jsonSafe(property.value, seen, depth + 1)) return false;
    }
    return true;
  } finally {
    seen.delete(value);
  }
}

/** Serialize before postMessage transfers the batch's typed disposal arrays. */
export function encodeFrameMessage(message: WorkerMessage): Uint8Array | null {
  let encoded: Uint8Array;
  try {
    if (!jsonSafe(message, new Set(), 0)) return null;
    encoded = textEncoder.encode(
      JSON.stringify(message, (_key, value: unknown) => {
        if (value === undefined) return { [UNDEFINED_TAG]: 1 };
        if (value instanceof Float64Array) return { [FLOAT64_TAG]: Array.from(value) };
        return value;
      }),
    );
  } catch {
    return null;
  }
  return encoded.byteLength <= SLOT_BYTES ? encoded : null;
}

export function encodeFramePatchBundle(messages: readonly Uint8Array[]): Uint8Array | null {
  if (!messages.length) return null;
  const encoded = textEncoder.encode(
    `[${messages.map((message) => textDecoder.decode(message)).join(",")}]`,
  );
  return encoded.byteLength <= SLOT_BYTES ? encoded : null;
}

/** Publish only after the port accepted the same message. */
export function publishFramePatch(
  mailbox: FramePatchMailbox,
  seq: number,
  lastSeq: number,
  round: number,
  windowRef: number,
  encoded: Uint8Array,
): boolean {
  if (
    ![seq, lastSeq, round, windowRef].every(
      (value) => Number.isInteger(value) && value > 0 && value <= 0x7fffffff,
    ) ||
    lastSeq < seq
  )
    return false;
  if (encoded.byteLength > mailbox.bytes.byteLength) return false;
  if (Atomics.compareExchange(mailbox.state, STATE, EMPTY, READING) !== EMPTY) return false;
  mailbox.bytes.set(encoded);
  Atomics.store(mailbox.state, LENGTH, encoded.byteLength);
  Atomics.store(mailbox.state, SEQUENCE, seq);
  Atomics.store(mailbox.state, LAST_SEQUENCE, lastSeq);
  Atomics.store(mailbox.state, ROUND, round);
  Atomics.store(mailbox.state, WINDOW, windowRef);
  Atomics.store(mailbox.state, STATE, READY);
  return true;
}

export function framePatchReady(
  mailbox: FramePatchMailbox,
): { seq: number; lastSeq: number; round: number; window: number } | null {
  if (Atomics.load(mailbox.state, STATE) !== READY) return null;
  return {
    seq: Atomics.load(mailbox.state, SEQUENCE),
    lastSeq: Atomics.load(mailbox.state, LAST_SEQUENCE),
    round: Atomics.load(mailbox.state, ROUND),
    window: Atomics.load(mailbox.state, WINDOW),
  };
}

/** Leave future messages in place; discard stale copies after the port won.
 * The caller's expected sequence is from the ordered worker stream. */
export function takeFramePatch(
  mailbox: FramePatchMailbox,
  expectedSeq: number,
): WorkerMessage[] | null {
  if (Atomics.load(mailbox.state, STATE) !== READY) return null;
  const seq = Atomics.load(mailbox.state, SEQUENCE);
  if (seq > expectedSeq) return null;
  if (Atomics.compareExchange(mailbox.state, STATE, READY, READING) !== READY) return null;
  const length = Atomics.load(mailbox.state, LENGTH);
  const encoded = mailbox.bytes.slice(0, length);
  Atomics.store(mailbox.state, STATE, EMPTY);
  if (seq < expectedSeq) return null;
  try {
    const restore = (value: unknown): unknown => {
      if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i++) value[i] = restore(value[i]);
      } else if (value && typeof value === "object") {
        const record = value as Record<string, unknown>;
        if (Object.keys(record).length === 1 && record[UNDEFINED_TAG] === 1) return undefined;
        if (Object.keys(record).length === 1 && Array.isArray(record[FLOAT64_TAG]))
          return Float64Array.from(record[FLOAT64_TAG]);
        for (const key of Object.keys(record)) record[key] = restore(record[key]);
      }
      return value;
    };
    const messages: unknown = restore(JSON.parse(textDecoder.decode(encoded)));
    if (
      Array.isArray(messages) &&
      messages.length > 0 &&
      messages.every(
        (message: unknown, index) =>
          message &&
          typeof message === "object" &&
          "seq" in message &&
          message.seq === expectedSeq + index,
      )
    )
      return messages as WorkerMessage[];
  } catch {
    // The structured-clone copy on the worker port remains authoritative.
  }
  return null;
}

/** A renderer may only consume the next bundle for its own held window. */
export function takeWindowFramePatch(
  mailbox: FramePatchMailbox,
  expectedSeq: number,
  windowRef: number,
): { round: number; messages: WorkerMessage[] } | null {
  const ready = framePatchReady(mailbox);
  if (!ready) return null;
  if (ready.seq < expectedSeq) {
    takeFramePatch(mailbox, expectedSeq); // free a copy already delivered by port
    return null;
  }
  if (ready.seq !== expectedSeq || ready.window !== windowRef) return null;
  const messages = takeFramePatch(mailbox, expectedSeq);
  if (
    !messages ||
    messages.at(-1)?.seq !== ready.lastSeq ||
    !messages.some((message) => message.kind === "patches") ||
    messages.some(
      (message) =>
        !("window" in message) ||
        message.window !== windowRef ||
        (message.kind === "patches" && message.inputRound !== ready.round),
    )
  )
    return null;
  return { round: ready.round, messages };
}

export function closeFramePatchMailbox(mailbox: FramePatchMailbox): void {
  Atomics.store(mailbox.state, STATE, CLOSED);
}
