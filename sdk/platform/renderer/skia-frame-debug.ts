// Skia frame watch — which frames were skipped because a root changed while
// the frame observed it, and what changed it.
//
//   localStorage["yore.skia.frameDebug"] = "1"   // then reload
//
// Why it exists: before painting, `drawSurface` observes each root (layout
// flush, progress motion, pointer presentation). Those steps can publish
// semantic events whose handlers close a window or replace a root. That is
// legal: the renderer skips the stale frame and the host draws the next one.
// It used to throw "Skia composition changed during frame observation" out of
// the animation frame, which reached the desktop's crash screen. This logs the
// step that was running and the stack of the unmount that retired the root,
// so a report says which handler closed it.

import { storageHost } from "../storage-host.ts";

const FLAG = "yore.skia.frameDebug";
const PHASE_FLAG = "yore.skia.framePhaseDebug";

let on: boolean | undefined;
let phaseOn: boolean | undefined;

export interface SkiaFramePhases {
  readonly start: number;
  readonly end: number;
  readonly observe: readonly {
    id: number;
    ms: number;
    flushMs: number;
    progressMs: number;
    pointerMs: number;
  }[];
  readonly roots: readonly { id: number; ms: number }[];
  readonly beginFrameMs: number;
  readonly clearMs: number;
  readonly effectsMs: number;
  readonly flushMs: number;
  readonly sharedMs: number;
}

export function framePhaseEnabled(): boolean {
  if (phaseOn !== undefined) return phaseOn;
  try {
    phaseOn = storageHost().local.get(PHASE_FLAG) === "1";
  } catch {
    phaseOn = false;
  }
  return phaseOn;
}

export function recordFramePhases(record: SkiaFramePhases): void {
  if (!framePhaseEnabled()) return;
  const state = globalThis as typeof globalThis & {
    yoreSkiaPhases?: { frames: SkiaFramePhases[]; reset(): void };
  };
  const debug = (state.yoreSkiaPhases ??= {
    frames: [],
    reset() {
      this.frames.length = 0;
    },
  });
  debug.frames.push(record);
  if (debug.frames.length > 500) debug.frames.shift();
}

function enabled(): boolean {
  if (on !== undefined) return on;
  try {
    on = storageHost().local.get(FLAG) === "1";
  } catch {
    // No storage bound (a headless test): the watch stays off.
    on = false;
  }
  return on;
}

/** Logs a frame line under the `[skia-frame]` prefix when the flag is on. */
export function frameDebug(message: string, detail?: Record<string, unknown>): void {
  if (!enabled()) return;
  console.log("[skia-frame]", message, detail ?? "");
}

/** Logs the stack of a root retired while a frame was observing roots. */
export function frameDebugUnmount(root: number, step: string): void {
  if (!enabled()) return;
  console.log("[skia-frame] root retired during observation", {
    root,
    step,
    stack: new Error().stack,
  });
}
