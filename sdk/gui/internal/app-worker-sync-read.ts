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
