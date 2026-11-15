// protocol.js — shared SAB layout for the wasm-worker harness. Both the
// main-thread host and the worker import this so their views can't drift.
// Leaf module: no DOM, no imports — bun-testable.

// Control SAB is an Int32Array. Named indices (NOT byte offsets); the worker
// exposes these to the engine via workerApi.InputBufferAddresses, and the host
// writes them. The mouse/key/speed fields mirror exactly what OSGLUESC.c reads.
export const INPUT = Object.freeze({
  lock: 0,
  mouseButtonState: 1, // -1 = no change, 0 = up, 1 = down
  mousePositionFlag: 2, // 1 = new position present this tick
  mousePositionX: 3, // Mac screen coords
  mousePositionY: 4,
  keyEventFlag: 5, // 1 = a key event present
  keyCode: 6, // Mac key code (MKC_*)
  keyState: 7, // 0 = up, 1 = down
  speedFlag: 8,
  speed: 9,
  frameReady: 10, // host status: worker set a new frame
  screenW: 11, // worker → host: video dims (from didOpenVideo)
  screenH: 12,
  running: 13, // 1 while the engine main loop is live
  frameSeq: 14, // odd while worker writes RGBA, even after a complete frame
});

export const CONTROL_I32_LEN = 16; // round up past the highest index

export const LOCK_FREE = 0;
export const LOCK_HELD = 1;

export function framebufferByteLength(maxW: number, maxH: number) {
  return maxW * maxH * 4; // engine writes RGBA (CLUT_BWTo32bit on the C side)
}

export function acquireLock(
  i32: Int8Array | Uint8Array | Int16Array | Uint16Array | Int32Array | Uint32Array,
) {
  return Atomics.compareExchange(i32, INPUT.lock, LOCK_FREE, LOCK_HELD) === LOCK_FREE ? 1 : 0;
}

export function releaseLock(
  i32: Int8Array | Uint8Array | Int16Array | Uint16Array | Int32Array | Uint32Array,
) {
  Atomics.store(i32, INPUT.lock, LOCK_FREE);
}

/** Owned module-worker messages, shared by the harness and worker producer. */
export interface EmulatorInit {
  readonly type: "init";
  readonly engineUrl: string;
  readonly romBytes: Uint8Array;
  readonly diskSAB: SharedArrayBuffer;
  readonly framebufferSAB: SharedArrayBuffer;
  readonly controlSAB: SharedArrayBuffer;
  readonly audioPort?: MessagePort;
}
export type EmulatorReply =
  | { readonly type: "video"; readonly w: number; readonly h: number }
  | { readonly type: "exit" }
  | { readonly type: "disk-activity"; readonly kind: "hdd"; readonly id: "root" };
