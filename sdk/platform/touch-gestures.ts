// Fingers on a touch screen, as the desktop's pointer and wheel. A host whose
// OS reports raw touches (SDL's finger events on iOS) feeds each one here and
// routes what comes out like any other pointer or wheel sample, so a tap is a
// primary press and a swipe scrolls whatever is under it. Nothing here knows
// which widget is under a finger: whether a swipe scrolls is the wheel
// route's answer.
//
// One finger:
// - down is a touch press at once (a button shows pressed while held);
// - lifted before it moved past the slop, the press ends where it was lifted:
//   a tap (the desktop's router ends a touch pointer's hover at its up);
// - moved past the slop, the movement is offered as a wheel at the press's
//   point first. When something takes it (a list, a scroll box), the press is
//   cancelled and the rest of the gesture scrolls: one-finger panning. When
//   nothing does, the press becomes a drag and every later movement is a
//   pointer move (a slider, a window, a selection).
// A second finger turns the gesture into a two-finger pan at the fingers'
// centre, cancelling the press (a drag included), until every finger is up.
//
// There is no fling (a pan stops when the finger does), and a long press is
// not a secondary press yet.

import type { DesktopPointerSample, DesktopWheelSample } from "./desktop-input-routing.ts";

/** One finger's report, in window points. */
export interface TouchPoint {
  readonly phase: "down" | "move" | "up" | "cancel";
  /** The OS's id for the finger, stable while it touches. */
  readonly finger: number;
  readonly x: number;
  readonly y: number;
  /** 0–1; a device that cannot tell reports 1 for a touching finger. */
  readonly pressure: number;
}

/** Where the samples go: the desktop's input router, admitted by the host. */
export interface TouchSink {
  pointer(sample: DesktopPointerSample): boolean;
  /** True when something took the wheel (scrolled, or consumed it). */
  wheel(sample: DesktopWheelSample): boolean;
  cancelPointer(pointerId: number): void;
}

/** How far a finger moves (points) before a press becomes a drag or a pan. */
export const TOUCH_SLOP = 8;

/** The first pointer id a touch press uses; each gesture takes the next, so
 *  a press never shares its id with the mouse's (1) or an earlier touch. */
const FIRST_TOUCH_POINTER = 2;

type Mode = "idle" | "pending" | "drag" | "pan";

export interface TouchGestures {
  touch(point: TouchPoint): void;
  /** The OS took the touches away (the app left the foreground). */
  cancel(): void;
  /** What the gesture in progress is, for a trace. */
  readonly mode: Mode;
}

export function createTouchGestures(
  sink: TouchSink,
  options: { readonly slop?: number; readonly debug?: (...values: unknown[]) => void } = {},
): TouchGestures {
  const slop = options.slop ?? TOUCH_SLOP;
  const debug = options.debug;
  let mode: Mode = "idle";
  let nextPointer = FIRST_TOUCH_POINTER;
  let pointerId = 0;
  /** The fingers down, by OS id. */
  const fingers = new Map<number, { x: number; y: number }>();
  /** The finger that pressed, while the gesture is one finger's. */
  let primary: number | null = null;
  let start = { x: 0, y: 0 };
  /** Where a pan's last movement ended (the centre, for two fingers). */
  let last = { x: 0, y: 0 };
  /** Where a pan's wheels are aimed: the press's point, which stays over
   *  what scrolls while the content moves under the finger. */
  let anchor = { x: 0, y: 0 };

  function press(type: DesktopPointerSample["type"], x: number, y: number, pressure: number) {
    sink.pointer({
      type,
      x,
      y,
      pointerId,
      button: 0,
      buttons: type === "up" || type === "cancel" ? 0 : 1,
      pointerType: "touch",
      primary: true,
      pressure: type === "up" ? 0 : pressure,
    });
  }

  function centre(): { x: number; y: number } {
    let x = 0;
    let y = 0;
    for (const finger of fingers.values()) {
      x += finger.x;
      y += finger.y;
    }
    const count = Math.max(1, fingers.size);
    return { x: x / count, y: y / count };
  }

  function scroll(to: { x: number; y: number }): boolean {
    const deltaX = last.x - to.x;
    const deltaY = last.y - to.y;
    last = to;
    if (deltaX === 0 && deltaY === 0) return true;
    return sink.wheel({ x: anchor.x, y: anchor.y, deltaX, deltaY, unit: "pixel" });
  }

  function cancelPress() {
    if (mode === "pending" || mode === "drag") sink.cancelPointer(pointerId);
  }

  function toPan(from: { x: number; y: number }) {
    cancelPress();
    mode = "pan";
    primary = null;
    last = from;
    debug?.("pan", from);
  }

  function reset() {
    mode = "idle";
    primary = null;
    fingers.clear();
  }

  return {
    get mode() {
      return mode;
    },
    touch(point) {
      const { finger, x, y } = point;
      switch (point.phase) {
        case "down": {
          fingers.set(finger, { x, y });
          if (mode === "idle") {
            mode = "pending";
            primary = finger;
            pointerId = nextPointer++;
            start = { x, y };
            anchor = { x, y };
            debug?.("down", { pointerId, x, y });
            press("down", x, y, point.pressure);
          } else if (mode === "pan") {
            // Another finger joins a pan: it goes on from the new centre.
            last = centre();
          } else {
            toPan(centre());
          }
          return;
        }
        case "move": {
          if (!fingers.has(finger)) return;
          fingers.set(finger, { x, y });
          if (mode === "pan") {
            scroll(fingers.size > 1 ? centre() : { x, y });
            return;
          }
          if (finger !== primary) return;
          if (mode === "drag") {
            press("move", x, y, point.pressure);
            return;
          }
          // Pending: still a tap until it moves past the slop.
          if (Math.hypot(x - start.x, y - start.y) < slop) return;
          last = start;
          if (scroll({ x, y })) {
            debug?.("scrolls", { pointerId });
            cancelPress();
            mode = "pan";
            primary = null;
            return;
          }
          debug?.("drag", { pointerId });
          mode = "drag";
          press("move", x, y, point.pressure);
          return;
        }
        case "up": {
          if (!fingers.delete(finger)) return;
          if (mode === "pan") {
            if (fingers.size === 0) reset();
            else last = centre();
            return;
          }
          if (finger === primary) {
            debug?.("up", { pointerId, x, y, mode });
            press("up", x, y, 0);
            reset();
          }
          return;
        }
        case "cancel": {
          if (!fingers.delete(finger)) return;
          if (mode === "pending" || mode === "drag") {
            if (finger === primary) {
              cancelPress();
              reset();
            }
            return;
          }
          if (fingers.size === 0) reset();
          return;
        }
      }
    },
    cancel() {
      cancelPress();
      reset();
    },
  };
}
