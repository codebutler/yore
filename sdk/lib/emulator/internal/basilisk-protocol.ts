// basilisk-protocol.ts — SharedArrayBuffer layout for the Basilisk II
// (Infinite Mac) workerApi. Separate from Mini vMac's protocol.ts — the index
// maps differ (see docs/superpowers/specs/2026-07-27-machines-basiliskii-backend-design.md).
//
// InputBufferAddresses + LockStates ported from Infinite Mac
// src/emulator/common/common.ts (Apache-2.0). Leaf module: no DOM.

/** Infinite Mac InputBufferAddresses — Int32 indices into the control SAB. */
export const INPUT = Object.freeze({
  lock: 0, // globalLockAddr — cyclical lock (see LOCK below)
  mousePositionFlag: 1,
  mousePositionX: 2,
  mousePositionY: 3,
  mouseButtonState: 4, // -1 = no change, 0 = up, 1 = down
  keyEventFlag: 5,
  keyCode: 6,
  keyState: 7,
  stopFlag: 8,
  ethernetInterruptFlag: 9,
  audioContextRunningFlag: 10,
  speedFlag: 11,
  speed: 12,
  mouseDeltaX: 13,
  mouseDeltaY: 14,
  keyModifiers: 15,
  mouseButton2State: 16,
  useMouseDeltasFlag: 17,
  useMouseDeltas: 18,
  paused: 19,
  // Host/worker status (beyond Infinite Mac's input table)
  frameReady: 20,
  screenW: 21,
  screenH: 22,
  running: 23,
  frameSeq: 24, // odd while worker writes RGBA, even after a complete frame
});

export const CONTROL_I32_LEN = 32;

/** Cyclical lock states (Infinite Mac LockStates). */
export const LOCK = Object.freeze({
  READY_FOR_UI_THREAD: 0,
  UI_THREAD_LOCK: 1,
  READY_FOR_EMUL_THREAD: 2,
  EMUL_THREAD_LOCK: 3,
});

/** Dirty-bitmap block size for CBHD packing (bytes). */
export const DISK_BLOCK_SIZE = 4096;

export function framebufferByteLength(maxW: number, maxH: number): number {
  return maxW * maxH * 4;
}

export function dirtyBitmapByteLength(diskBytes: number): number {
  const nBlocks = Math.ceil(diskBytes / DISK_BLOCK_SIZE);
  return Math.ceil(nBlocks / 8);
}

/**
 * Mark the dirty-bitmap bits covering blocks restored from a saved overlay.
 *
 * The disk the engine boots is base + overlay, and `saveDisk` packs only the
 * blocks whose bit is set. Without this, a session's save holds just that
 * session's writes and replaces the previous overlay, so every earlier
 * session's changes revert to the base image.
 */
export function markRestoredBlocks(
  bits: Uint8Array,
  indices: Iterable<number>,
  blockSize: number = DISK_BLOCK_SIZE,
): void {
  for (const index of indices) {
    const first = Math.floor((index * blockSize) / DISK_BLOCK_SIZE);
    const last = Math.floor(((index + 1) * blockSize - 1) / DISK_BLOCK_SIZE);
    for (let b = first; b <= last; b++) {
      const byte = b >> 3;
      if (byte >= bits.length) break;
      bits[byte] = (bits[byte] ?? 0) | (1 << (b & 7));
    }
  }
}

/** Reset per-tick input fields after the emulator has consumed them. */
export function resetInputBuffer(i32: Int32Array): void {
  i32[INPUT.mousePositionFlag] = 0;
  i32[INPUT.mousePositionX] = 0;
  i32[INPUT.mousePositionY] = 0;
  i32[INPUT.mouseDeltaX] = 0;
  i32[INPUT.mouseDeltaY] = 0;
  i32[INPUT.mouseButtonState] = 0;
  i32[INPUT.mouseButton2State] = 0;
  i32[INPUT.keyEventFlag] = 0;
  i32[INPUT.keyCode] = 0;
  i32[INPUT.keyState] = 0;
  i32[INPUT.keyModifiers] = 0;
  i32[INPUT.speedFlag] = 0;
  i32[INPUT.speed] = 0;
  i32[INPUT.ethernetInterruptFlag] = 0;
}

export function tryAcquireEmulLock(i32: Int32Array): number {
  return Atomics.compareExchange(
    i32,
    INPUT.lock,
    LOCK.READY_FOR_EMUL_THREAD,
    LOCK.EMUL_THREAD_LOCK,
  ) === LOCK.READY_FOR_EMUL_THREAD
    ? 1
    : 0;
}

export function releaseEmulLock(i32: Int32Array): void {
  resetInputBuffer(i32);
  Atomics.store(i32, INPUT.lock, LOCK.READY_FOR_UI_THREAD);
}

export function tryAcquireUiLock(i32: Int32Array): boolean {
  return (
    Atomics.compareExchange(i32, INPUT.lock, LOCK.READY_FOR_UI_THREAD, LOCK.UI_THREAD_LOCK) ===
    LOCK.READY_FOR_UI_THREAD
  );
}

export function releaseUiLock(i32: Int32Array): void {
  Atomics.store(i32, INPUT.lock, LOCK.READY_FOR_EMUL_THREAD);
  Atomics.notify(i32, INPUT.lock);
}

/** Messages emitted by this worker's workerApi and media/ExtFS bridge. */
export type BasiliskWorkerEvent =
  | { readonly type: "video"; readonly w: number; readonly h: number }
  | { readonly type: "exit"; readonly reason?: string; readonly failed?: boolean }
  | { readonly type: "xpram"; readonly bytes: Uint8Array }
  | { readonly type: "engine-log"; readonly line: string; readonly err?: boolean }
  | { readonly type: "disk-activity"; readonly kind: "hdd" | "cdrom"; readonly id: string }
  | { readonly type: "net-send"; readonly frame: Uint8Array }
  | { readonly type: "ether-init"; readonly mac: string }
  | { readonly type: "clip-out"; readonly text: string }
  | { readonly type: "cd-ack"; readonly op: "insert" | "eject" }
  | { readonly type: "cd-ejected" }
  | {
      readonly type: "extfs-flush";
      readonly files: readonly { readonly relPath: string; readonly bytes: ArrayBuffer }[];
      readonly dirs?: readonly string[];
    };
