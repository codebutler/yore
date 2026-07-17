// Tracks the most recent pointer position on the window. Anyone that
// needs to know "where is the cursor right now" calls cursorPosition().
//
// We register on both pointermove and pointerdown so the value stays
// current even during drags (where mousemove may be suppressed via
// preventDefault — see canvas-grid.js's pointermove note) and right
// up through click handlers.

let x = 0,
  y = 0;
function track(e: { clientX: number; clientY: number; }) {
  x = e.clientX;
  y = e.clientY;
}
window.addEventListener("pointermove", track, { capture: true, passive: true });
window.addEventListener("pointerdown", track, { capture: true, passive: true });

export function cursorPosition() {
  return { x, y };
}
