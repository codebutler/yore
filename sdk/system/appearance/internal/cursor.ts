// Tracks the most recent pointer position on the window. Anyone that
// needs to know "where is the cursor right now" calls cursorPosition().
//
// We register on both pointermove and pointerdown so the value stays
// current even during drags (where mousemove may be suppressed via
// preventDefault — see canvas-grid.js's pointermove note) and right
// up through click handlers.

import { onGlobalPointerPosition } from "../../../platform/input.ts";

let x = 0,
  y = 0;
let current: (() => void) | null = null;

export function installCursorTracker(): () => void {
  if (current) return current;
  const stop = onGlobalPointerPosition((position) => {
    x = position.x;
    y = position.y;
  });
  let active = true;
  const dispose = () => {
    if (!active) return;
    active = false;
    if (current === dispose) current = null;
    stop();
  };
  current = dispose;
  return dispose;
}

/** Where the pointer is on the desktop, in pixels from its top left. */
export interface CursorPosition {
  /** Across, in desktop pixels. */
  readonly x: number;
  /** Down, in desktop pixels. */
  readonly y: number;
}

/** Where the pointer is now, in desktop pixels. */
export function cursorPosition(): CursorPosition {
  return { x, y };
}
