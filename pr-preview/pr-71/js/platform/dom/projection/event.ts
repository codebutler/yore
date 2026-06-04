// Event projection (DOM target) — the sanitized snapshot of a pointer / mouse /
// keyboard / wheel event the renderer hands to app handlers. NO `target` /
// `currentTarget` / `view` (those carry host DOM refs); methods proxy through to
// the live event for the documented imperatives (preventDefault/stopPropagation).
// The live host event is consumed here and never crosses the seam. HOST realm.
import type { SynthEvent } from "/js/ui/types.ts";

/** Project a live host event into the inert {@link SynthEvent} snapshot. */
export function projectEvent(e: Event): SynthEvent {
  // Use instanceof narrowing so TypeScript resolves the subtype properties
  // without casts. The event is one of several subtypes (MouseEvent,
  // PointerEvent, WheelEvent, KeyboardEvent) or a plain Event; each branch
  // contributes the fields it owns; the rest default to zero / empty / false.
  //
  // Note: PointerEvent extends MouseEvent (so instanceof MouseEvent is true for
  // pointer events too). KeyboardEvent and WheelEvent each stand alone.
  let clientX = 0, clientY = 0, button = 0, buttons = 0;
  let pointerId = 0, pointerType = "";
  let deltaX = 0, deltaY = 0;
  let key = "", code = "";
  let shiftKey = false, ctrlKey = false, altKey = false, metaKey = false;
  let repeat = false;

  if (e instanceof MouseEvent) {
    clientX = e.clientX; clientY = e.clientY;
    button = e.button; buttons = e.buttons;
    shiftKey = e.shiftKey; ctrlKey = e.ctrlKey;
    altKey = e.altKey; metaKey = e.metaKey;
  }
  if (e instanceof PointerEvent) {
    pointerId = e.pointerId; pointerType = e.pointerType;
  }
  if (e instanceof WheelEvent) {
    deltaX = e.deltaX; deltaY = e.deltaY;
  }
  if (e instanceof KeyboardEvent) {
    key = e.key; code = e.code;
    shiftKey = e.shiftKey; ctrlKey = e.ctrlKey;
    altKey = e.altKey; metaKey = e.metaKey;
    repeat = e.repeat;
  }

  return {
    type: e.type,
    clientX, clientY, button, buttons,
    pointerId, pointerType,
    deltaX, deltaY,
    key, code,
    shiftKey, ctrlKey, altKey, metaKey,
    repeat,
    preventDefault: () => e.preventDefault(),
    stopPropagation: () => e.stopPropagation(),
  };
}
