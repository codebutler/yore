// A bounded, optional fast path for an input round's patch batch. The normal
// worker port always carries the original structured-clone message as the
// ordering and compatibility fallback.
import type { WorkerMessage } from "../../../../gui/internal/app-worker-protocol.ts";

const HEADER_BYTES = 20;
const SLOT_BYTES = 256 * 1024;
const EMPTY = 0;
const READY = 1;
const READING = 2;
const CLOSED = 3;
const UNDEFINED_TAG = "$appWorkerUndefined";
const FLOAT64_TAG = "$appWorkerFloat64Array";
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export interface PatchRing {
  readonly state: Int32Array;
  readonly bytes: Uint8Array;
}

export function createPatchRing(): { buffer: SharedArrayBuffer; ring: PatchRing } {
  const buffer = new SharedArrayBuffer(HEADER_BYTES + SLOT_BYTES);
  return { buffer, ring: attachPatchRing(buffer) };
}

export function attachPatchRing(buffer: SharedArrayBuffer): PatchRing {
  return { state: new Int32Array(buffer, 0, 5), bytes: new Uint8Array(buffer, HEADER_BYTES) };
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
    const prototype = Object.getPrototypeOf(value);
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

/** Encode before a transferable port send detaches its typed arrays. */
export function preparePatchRing(
  message: Extract<WorkerMessage, { kind: "patches" }>,
): Uint8Array | null {
  let encoded: Uint8Array;
  try {
    if (!jsonSafe(message, new Set(), 0)) return null;
    encoded = encoder.encode(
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

/** Publish only after postMessage succeeds, so a failed clone cannot leave a
 * stale sequence visible to main. Main's port task can still be pending. */
export function publishPatchRing(ring: PatchRing, encoded: Uint8Array, seq: number): boolean {
  if (patchRingClosed(ring) || encoded.byteLength > ring.bytes.byteLength) return false;
  // A previous round still has its port copy. Replacing its fast copy is
  // safe: the port remains authoritative and a stale READY slot must not
  // disable all subsequent rounds.
  const previous = Atomics.load(ring.state, 0);
  if (previous !== EMPTY && previous !== READY) return false;
  if (Atomics.compareExchange(ring.state, 0, previous, READING) !== previous) return false;
  ring.bytes.set(encoded);
  Atomics.store(ring.state, 1, encoded.byteLength);
  Atomics.store(ring.state, 2, seq);
  Atomics.store(ring.state, 0, READY);
  Atomics.notify(ring.state, 0);
  return true;
}

export function writePatchRing(
  ring: PatchRing,
  message: Extract<WorkerMessage, { kind: "patches" }>,
): boolean {
  const encoded = preparePatchRing(message);
  return encoded !== null && publishPatchRing(ring, encoded, message.seq);
}

export function readPatchRing(ring: PatchRing, expectedSeq?: number): WorkerMessage | null {
  if (expectedSeq !== undefined && Atomics.load(ring.state, 2) !== expectedSeq) return null;
  if (Atomics.compareExchange(ring.state, 0, READY, READING) !== READY) return null;
  if (expectedSeq !== undefined && Atomics.load(ring.state, 2) !== expectedSeq) {
    Atomics.store(ring.state, 0, READY);
    return null;
  }
  const length = Atomics.load(ring.state, 1);
  const encoded = ring.bytes.slice(0, length);
  Atomics.store(ring.state, 0, EMPTY);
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
    const message: unknown = restore(JSON.parse(decoder.decode(encoded)));
    if (
      message &&
      typeof message === "object" &&
      "kind" in message &&
      message.kind === "patches" &&
      "seq" in message &&
      typeof message.seq === "number" &&
      (expectedSeq === undefined || message.seq === expectedSeq)
    )
      return message as WorkerMessage;
  } catch {
    // The structured-clone copy on the worker port remains authoritative.
  }
  return null;
}

/** Retire a fast copy already delivered (or superseded) on the ordered port. */
export function clearPatchRingThrough(ring: PatchRing, seq: number): void {
  if (Atomics.load(ring.state, 0) !== READY || Atomics.load(ring.state, 2) > seq) return;
  if (Atomics.compareExchange(ring.state, 0, READY, READING) !== READY) return;
  Atomics.store(ring.state, 0, Atomics.load(ring.state, 2) <= seq ? EMPTY : READY);
}

/** The last patch sequence after an input handler's explicit flush. Commands
 * after that patch do not keep its old picture on screen. Publish the patch
 * sequence first, then its round as the release marker. */
export function completePatchRound(ring: PatchRing, round: number, lastSeq: number): void {
  if (patchRingClosed(ring)) return;
  Atomics.store(ring.state, 4, lastSeq);
  Atomics.store(ring.state, 3, round);
}

export function completedPatchRound(ring: PatchRing): { round: number; lastSeq: number } | null {
  if (patchRingClosed(ring)) return null;
  const round = Atomics.load(ring.state, 3);
  return round > 0 ? { round, lastSeq: Atomics.load(ring.state, 4) } : null;
}

export function closePatchRing(ring: PatchRing): void {
  Atomics.store(ring.state, 0, CLOSED);
  Atomics.notify(ring.state, 0);
}

export function patchRingClosed(ring: PatchRing): boolean {
  return Atomics.load(ring.state, 0) === CLOSED;
}
