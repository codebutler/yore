// Desktop pointer samples as Screen.onPointer hands them to a program:
// buttons by name, and moves coalesced to the latest one per display frame
// (a program in a worker hears a move a frame, not a burst of them). A
// press or release flushes a waiting move first, so order is kept. Pure
// over its frame scheduler, so it is tested headless.

import type { MouseButtonName } from "../../../gui/toolkit.ts";
import type { DesktopPointerSample } from "../../../platform/input.ts";
import type { ScreenPointerEvent } from "../../screen.ts";
import type { ScreenPointerDisposition } from "../../screen.ts";

const BUTTON: readonly MouseButtonName[] = ["left", "middle", "right"];

function buttonsOf(bits: number): MouseButtonName[] {
  const out: MouseButtonName[] = [];
  if (bits & 1) out.push("left");
  if (bits & 4) out.push("middle");
  if (bits & 2) out.push("right");
  return out;
}

function eventOf(s: DesktopPointerSample): ScreenPointerEvent {
  return {
    phase: s.phase,
    button: BUTTON[s.button] ?? null,
    buttons: buttonsOf(s.buttons),
    pointerId: s.pointerId ?? 1,
    pointerType: s.pointerType ?? "mouse",
    detail: s.detail ?? 0,
    x: s.x,
    y: s.y,
    overChrome: s.overChrome,
    shift: s.shift,
    ctrl: s.ctrl,
    alt: s.alt,
    meta: s.meta,
  };
}

/** A feed for desktop samples that delivers them as ScreenPointerEvents. */
export function screenPointerAdapter(
  deliver: (e: ScreenPointerEvent) => ScreenPointerDisposition,
  nextFrame: (fn: () => void) => () => void,
  immediate = false,
): (sample: DesktopPointerSample) => ScreenPointerDisposition {
  let pending: DesktopPointerSample | null = null;
  let cancel: (() => void) | null = null;
  const flush = () => {
    cancel = null;
    const move = pending;
    pending = null;
    if (move) deliver(eventOf(move));
  };
  return (sample) => {
    if (sample.phase === "move" && !immediate) {
      pending = sample;
      cancel ??= nextFrame(flush);
      return;
    }
    if (pending) {
      cancel?.();
      flush();
    }
    return deliver(eventOf(sample));
  };
}
