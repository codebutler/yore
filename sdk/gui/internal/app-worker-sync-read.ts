import type { RenderResult } from "../../platform/renderer/types.ts";

// An app worker can block on its own thread while main measures the live
// renderer tree. The status word wakes it; six doubles carry a complete rect.
// Main never waits on this buffer. A missing or retired node answers `none`.
const RECT_BYTES = 8 + 6 * Float64Array.BYTES_PER_ELEMENT;
const BOOL_BYTES = 8;
const PENDING = 0;
const RECT = 1;
const NONE = 2;
const BOOL_FALSE = 1;
const BOOL_TRUE = 2;

function rectValue(values: Float64Array, index: number): number {
  const value = values[index];
  if (value === undefined)
    throw new Error(`App worker rect buffer is missing value ${String(index)}.`);
  return value;
}

export function createSyncRectRead(): SharedArrayBuffer {
  return new SharedArrayBuffer(RECT_BYTES);
}

export function answerSyncRectRead(buffer: SharedArrayBuffer, result: RenderResult): void {
  const status = new Int32Array(buffer, 0, 1);
  if (Atomics.load(status, 0) !== PENDING) return;
  if (result.type === "rect") {
    const values = new Float64Array(buffer, 8, 6);
    const { left, top, right, bottom, width, height } = result.rect;
    values.set([left, top, right, bottom, width, height]);
    Atomics.store(status, 0, RECT);
  } else Atomics.store(status, 0, NONE);
  Atomics.notify(status, 0);
}

export function waitForSyncRectRead(buffer: SharedArrayBuffer): RenderResult {
  if (buffer.byteLength < RECT_BYTES) throw new Error("app worker rect buffer is too short");
  const status = new Int32Array(buffer, 0, 1);
  if (Atomics.load(status, 0) === PENDING) Atomics.wait(status, 0, PENDING, 5000);
  const answer = Atomics.load(status, 0);
  if (answer === NONE) return { type: "none" };
  if (answer !== RECT) throw new Error("app worker measure timed out waiting for main");
  const values = new Float64Array(buffer, 8, 6);
  return {
    type: "rect",
    rect: {
      left: rectValue(values, 0),
      top: rectValue(values, 1),
      right: rectValue(values, 2),
      bottom: rectValue(values, 3),
      width: rectValue(values, 4),
      height: rectValue(values, 5),
    },
  };
}

export function createSyncBoolRead(): SharedArrayBuffer {
  return new SharedArrayBuffer(BOOL_BYTES);
}

export function answerSyncBoolRead(buffer: SharedArrayBuffer, value: boolean): void {
  const status = new Int32Array(buffer, 0, 1);
  if (Atomics.load(status, 0) !== PENDING) return;
  Atomics.store(status, 0, value ? BOOL_TRUE : BOOL_FALSE);
  Atomics.notify(status, 0);
}

export function waitForSyncBoolRead(buffer: SharedArrayBuffer): boolean {
  if (buffer.byteLength < BOOL_BYTES) throw new Error("app worker bool buffer is too short");
  const status = new Int32Array(buffer, 0, 1);
  if (Atomics.load(status, 0) === PENDING) Atomics.wait(status, 0, PENDING, 5000);
  const answer = Atomics.load(status, 0);
  if (answer === BOOL_TRUE) return true;
  if (answer === BOOL_FALSE) return false;
  throw new Error("app worker sync bool read timed out waiting for main");
}

// Variable-length synchronous binary/JSON read over a SharedArrayBuffer.
// Header layout (Int32Array, 24 bytes):
//   [0] status: PENDING=0, OK=1, NONE=2, RETRY=3, ERROR=4
//   [1] kind: caller-defined result tag (or retryId when status === RETRY)
//   [2] byteLength: payload byte length (or requiredBytes when status === RETRY)
//   [3] meta0: optional integer metadata (e.g. pixel width)
//   [4] meta1: optional integer metadata (e.g. pixel height)
//   [5] reserved
const VALUE_HEADER_BYTES = 24;
const VALUE_OK = 1;
const VALUE_NONE = 2;
const VALUE_RETRY = 3;
const VALUE_ERROR = 4;

export const SYNC_RESULT_NONE = 0;
export const SYNC_RESULT_CANVAS_PIXELS = 1;
export const SYNC_RESULT_CANVAS_SIZE = 2;
export const SYNC_RESULT_CANVAS_BYTES = 3;
export const SYNC_RESULT_JSON = 4;

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder();

export type SyncValueReadOutcome =
  | {
      readonly status: "ok";
      readonly kind: number;
      readonly meta0: number;
      readonly meta1: number;
      readonly bytes: Uint8Array;
    }
  | { readonly status: "none" }
  | { readonly status: "retry"; readonly retryId: number; readonly requiredBytes: number }
  | { readonly status: "error"; readonly message: string };

export function createSyncValueRead(capacityBytes: number): SharedArrayBuffer {
  const cap = Math.max(64, Math.ceil(capacityBytes));
  return new SharedArrayBuffer(VALUE_HEADER_BYTES + cap);
}

/** Write a synchronous binary/JSON answer into `buffer`. Returns `false` when
 *  the payload exceeds `buffer`'s capacity (caller should cache the payload
 *  under a retryId and call `answerSyncValueRetry`). */
export function answerSyncValueRead(
  buffer: SharedArrayBuffer,
  kind: number,
  bytes: Uint8Array,
  meta0 = 0,
  meta1 = 0,
): boolean {
  const header = new Int32Array(buffer, 0, 6);
  if (Atomics.load(header, 0) !== PENDING) return true;
  const capacity = buffer.byteLength - VALUE_HEADER_BYTES;
  if (bytes.byteLength > capacity) return false;
  if (bytes.byteLength > 0) {
    new Uint8Array(buffer, VALUE_HEADER_BYTES, bytes.byteLength).set(bytes);
  }
  Atomics.store(header, 1, kind);
  Atomics.store(header, 2, bytes.byteLength);
  Atomics.store(header, 3, meta0);
  Atomics.store(header, 4, meta1);
  Atomics.store(header, 0, VALUE_OK);
  Atomics.notify(header, 0);
  return true;
}

export function answerSyncValueNone(buffer: SharedArrayBuffer): void {
  const header = new Int32Array(buffer, 0, 6);
  if (Atomics.load(header, 0) !== PENDING) return;
  Atomics.store(header, 0, VALUE_NONE);
  Atomics.notify(header, 0);
}

export function answerSyncValueRetry(
  buffer: SharedArrayBuffer,
  retryId: number,
  requiredBytes: number,
): void {
  const header = new Int32Array(buffer, 0, 6);
  if (Atomics.load(header, 0) !== PENDING) return;
  Atomics.store(header, 1, retryId);
  Atomics.store(header, 2, requiredBytes);
  Atomics.store(header, 0, VALUE_RETRY);
  Atomics.notify(header, 0);
}

export function answerSyncValueError(buffer: SharedArrayBuffer, message: string): void {
  const header = new Int32Array(buffer, 0, 6);
  if (Atomics.load(header, 0) !== PENDING) return;
  const capacity = Math.max(0, buffer.byteLength - VALUE_HEADER_BYTES);
  const encoded = utf8Encoder.encode(message);
  const clipped = encoded.byteLength <= capacity ? encoded : encoded.subarray(0, capacity);
  if (clipped.byteLength > 0) {
    new Uint8Array(buffer, VALUE_HEADER_BYTES, clipped.byteLength).set(clipped);
  }
  Atomics.store(header, 2, clipped.byteLength);
  Atomics.store(header, 0, VALUE_ERROR);
  Atomics.notify(header, 0);
}

export function waitForSyncValueRead(buffer: SharedArrayBuffer): SyncValueReadOutcome {
  if (buffer.byteLength < VALUE_HEADER_BYTES) {
    throw new Error("app worker sync value buffer is too short");
  }
  const header = new Int32Array(buffer, 0, 6);
  if (Atomics.load(header, 0) === PENDING) Atomics.wait(header, 0, PENDING, 5000);
  const status = Atomics.load(header, 0);
  if (status === VALUE_NONE) return { status: "none" };
  if (status === VALUE_RETRY) {
    return {
      status: "retry",
      retryId: Atomics.load(header, 1),
      requiredBytes: Atomics.load(header, 2),
    };
  }
  if (status === VALUE_ERROR) {
    const len = Math.max(0, Atomics.load(header, 2));
    const slice = new Uint8Array(buffer, VALUE_HEADER_BYTES, len);
    const copy = new Uint8Array(len);
    copy.set(slice);
    return { status: "error", message: utf8Decoder.decode(copy) || "app worker sync read failed" };
  }
  if (status !== VALUE_OK) {
    throw new Error("app worker sync read timed out waiting for main");
  }
  const kind = Atomics.load(header, 1);
  const len = Math.max(0, Atomics.load(header, 2));
  const meta0 = Atomics.load(header, 3);
  const meta1 = Atomics.load(header, 4);
  const copy = new Uint8Array(len);
  if (len > 0) copy.set(new Uint8Array(buffer, VALUE_HEADER_BYTES, len));
  return { status: "ok", kind, meta0, meta1, bytes: copy };
}

export function encodeSyncJson(value: unknown): Uint8Array {
  return utf8Encoder.encode(JSON.stringify(value));
}

export function decodeSyncJson(bytes: Uint8Array): unknown {
  return JSON.parse(utf8Decoder.decode(bytes)) as unknown;
}

export function encodeSyncRenderResult(result: RenderResult): {
  readonly kind: number;
  readonly bytes: Uint8Array;
  readonly meta0: number;
  readonly meta1: number;
} | null {
  switch (result.type) {
    case "none":
      return null;
    case "canvas-pixels": {
      const data = result.pixels.data;
      const bytes =
        data instanceof Uint8Array
          ? data
          : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      return {
        kind: SYNC_RESULT_CANVAS_PIXELS,
        bytes,
        meta0: result.pixels.width,
        meta1: result.pixels.height,
      };
    }
    case "canvas-size":
      return {
        kind: SYNC_RESULT_CANVAS_SIZE,
        bytes: new Uint8Array(0),
        meta0: result.width,
        meta1: result.height,
      };
    case "canvas-bytes":
      return {
        kind: SYNC_RESULT_CANVAS_BYTES,
        bytes: result.bytes,
        meta0: 0,
        meta1: 0,
      };
    case "code-editor":
    case "vector-canvas-measure":
    case "rect":
      return {
        kind: SYNC_RESULT_JSON,
        bytes: encodeSyncJson(result),
        meta0: 0,
        meta1: 0,
      };
    case "rich-text": {
      const inner = result.result.type;
      if (
        inner === "string-task" ||
        inner === "nullable-string-task" ||
        inner === "tree-task" ||
        inner === "document-snapshot-task" ||
        inner === "nullable-state-task" ||
        inner === "bytes-task"
      ) {
        return null;
      }
      return {
        kind: SYNC_RESULT_JSON,
        bytes: encodeSyncJson(result),
        meta0: 0,
        meta1: 0,
      };
    }
    default:
      return null;
  }
}

export function decodeSyncRenderResult(outcome: SyncValueReadOutcome): RenderResult {
  if (outcome.status === "none") return { type: "none" };
  if (outcome.status === "error") throw new Error(outcome.message);
  if (outcome.status !== "ok") {
    throw new Error("unexpected retry outcome during sync render result decode");
  }
  switch (outcome.kind) {
    case SYNC_RESULT_CANVAS_PIXELS:
      return {
        type: "canvas-pixels",
        pixels: {
          width: outcome.meta0,
          height: outcome.meta1,
          data: new Uint8ClampedArray(
            outcome.bytes.buffer,
            outcome.bytes.byteOffset,
            outcome.bytes.byteLength,
          ),
        },
      };
    case SYNC_RESULT_CANVAS_SIZE:
      return { type: "canvas-size", width: outcome.meta0, height: outcome.meta1 };
    case SYNC_RESULT_CANVAS_BYTES:
      return { type: "canvas-bytes", bytes: outcome.bytes };
    case SYNC_RESULT_JSON:
      return decodeSyncJson(outcome.bytes) as RenderResult;
    default:
      return { type: "none" };
  }
}
