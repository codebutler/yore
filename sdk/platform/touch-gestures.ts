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
// With a clock (the host's frame scheduler):
// - a pan whose fingers lift while moving flings: its wheels go on at the
//   press's point, slowing as UIScrollView's do (fling.ts), until the scroll
//   stops, nothing takes a wheel (an edge), a finger touches the screen
//   (which catches it: that finger's lift is no tap, its movement pans on),
//   or the OS cancels the touches. Reduced motion stops a pan where the
//   fingers lift.
// - a finger held still for `LONG_PRESS_MS` is a secondary press (the
//   right-click: a context menu). The primary press is cancelled, so it
//   never clicks, and a secondary touch press and release follow at once,
//   where the finger pressed. What that finger does afterwards is not
//   delivered: the menu opened under it, and its lift must not choose an
//   item. Moving past the slop first, a second finger or a lift cancels it.
//   While the finger is held its press shows as any press does.

import type { DesktopPointerSample, DesktopWheelSample } from "./desktop-input-routing.ts";
import { createVelocityTracker, flingStep, flings, type Velocity } from "./fling.ts";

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

/** How long a finger stays put before its press is a secondary one, ms
 *  (the browser's long press, browser-long-press.ts, waits as long). */
export const LONG_PRESS_MS = 500;

/** The time and frames a gesture's fling and long press run on: the host's
 *  UI scheduler (`ManualUiScheduler` satisfies it). A hold is measured on
 *  `now` (ms), so a host whose frame clock lags real time passes real time
 *  there, and a hold never ends early. */
export interface TouchClock {
  now(): number;
  frame(callback: (time: number) => void): () => void;
  delay(milliseconds: number, callback: () => void): () => void;
}

/** The first pointer id a touch press uses; each gesture takes the next, so
 *  a press never shares its id with the mouse's (1) or an earlier touch. */
const FIRST_TOUCH_POINTER = 2;

/** What a gesture is: `pending` a press that is still a tap, `drag` a press
 *  that moved, `pan` scrolling, `fling` scrolling on after the fingers
 *  lifted, `catch` a finger that stopped a fling, `held` a finger whose long
 *  press made a secondary press. */
type Mode = "idle" | "pending" | "drag" | "pan" | "fling" | "catch" | "held";

export interface TouchGestures {
  touch(point: TouchPoint): void;
  /** The OS took the touches away (the app left the foreground). */
  cancel(): void;
  /** What the gesture in progress is, for a trace. */
  readonly mode: Mode;
}

export interface TouchGestureOptions {
  readonly slop?: number;
  /** Fling and long press run on it; without one neither happens. */
  readonly clock?: TouchClock;
  /** Whether the user asked for less motion: then no fling. */
  readonly reducedMotion?: () => boolean;
  readonly longPressMs?: number;
  readonly debug?: (...values: unknown[]) => void;
}

export function createTouchGestures(
  sink: TouchSink,
  options: TouchGestureOptions = {},
): TouchGestures {
  const slop = options.slop ?? TOUCH_SLOP;
  const clock = options.clock;
  const longPressMs = options.longPressMs ?? LONG_PRESS_MS;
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
  /** Where the pan was, and when: its speed when the fingers lift. */
  const tracker = createVelocityTracker();
  /** When the press began (`clock.now()`), and its long-press timer. */
  let downAt = 0;
  let stopHold: (() => void) | null = null;
  /** A fling's velocity (the fingers', points per ms), its last frame's
   *  time, and its frame request. */
  let velocity: Velocity = { x: 0, y: 0 };
  let flungAt = 0;
  let stopFrame: (() => void) | null = null;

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
    track(to.x, to.y);
    if (deltaX === 0 && deltaY === 0) return true;
    return sink.wheel({ x: anchor.x, y: anchor.y, deltaX, deltaY, unit: "pixel" });
  }

  function cancelPress() {
    if (mode === "pending" || mode === "drag") sink.cancelPointer(pointerId);
  }

  /** The pan's point jumped by itself (a finger joined or left, and the
   *  centre moved): the jump scrolls nothing and is no speed. */
  function rebase(to: { x: number; y: number }) {
    tracker.shift(to.x - last.x, to.y - last.y);
    last = to;
  }

  function track(x: number, y: number) {
    if (clock) tracker.add(clock.now(), x, y);
  }

  function toPan(from: { x: number; y: number }) {
    disarmHold();
    cancelPress();
    mode = "pan";
    primary = null;
    tracker.clear();
    last = from;
    track(from.x, from.y);
    debug?.("pan", from);
  }

  function disarmHold() {
    stopHold?.();
    stopHold = null;
  }

  function armHold() {
    if (!clock) return;
    const fire = () => {
      stopHold = null;
      if (mode !== "pending") return;
      // The frame clock may run behind real time: wait out the rest.
      const left = longPressMs - (clock.now() - downAt);
      if (left > 0) {
        stopHold = clock.delay(left, fire);
        return;
      }
      cancelPress();
      mode = "held";
      const id = nextPointer++;
      debug?.("long press", { pointerId: id, x: start.x, y: start.y });
      const secondary = {
        x: start.x,
        y: start.y,
        pointerId: id,
        button: 2,
        pointerType: "touch",
        primary: true,
      } as const;
      sink.pointer({ ...secondary, type: "down", buttons: 2, pressure: 1 });
      sink.pointer({ ...secondary, type: "up", buttons: 0, pressure: 0 });
    };
    stopHold = clock.delay(longPressMs, fire);
  }

  function stopFling() {
    stopFrame?.();
    stopFrame = null;
  }

  function flingFrame() {
    stopFrame = null;
    if (mode !== "fling" || !clock) return;
    const now = clock.now();
    const step = flingStep(velocity, now - flungAt);
    flungAt = now;
    velocity = step.velocity;
    // The fingers' motion, continued: the wheel's delta is its reverse.
    const taken =
      step.dx === 0 && step.dy === 0
        ? true
        : sink.wheel({
            x: anchor.x,
            y: anchor.y,
            deltaX: -step.dx,
            deltaY: -step.dy,
            unit: "pixel",
          });
    if (!taken || step.done) {
      debug?.("fling ends", { taken, velocity });
      reset();
      return;
    }
    stopFrame = clock.frame(flingFrame);
  }

  /** A pan's fingers all lifted: it flings, or it is over. */
  function release() {
    const lifted = clock ? tracker.velocity(clock.now()) : null;
    if (!clock || !lifted || options.reducedMotion?.() || !flings(lifted)) {
      reset();
      return;
    }
    debug?.("fling", { velocity: lifted, anchor });
    reset();
    mode = "fling";
    velocity = lifted;
    flungAt = clock.now();
    stopFrame = clock.frame(flingFrame);
  }

  function reset() {
    disarmHold();
    stopFling();
    tracker.clear();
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
          if (mode === "fling") {
            // A finger on a fling stops it, and is no press: it pans on if
            // it moves, and lifts as nothing.
            debug?.("catch", { x, y });
            reset();
            fingers.set(finger, { x, y });
            mode = "catch";
            primary = finger;
            start = { x, y };
            anchor = { x, y };
            track(x, y);
            return;
          }
          fingers.set(finger, { x, y });
          if (mode === "idle") {
            mode = "pending";
            primary = finger;
            pointerId = nextPointer++;
            start = { x, y };
            anchor = { x, y };
            downAt = clock?.now() ?? 0;
            track(x, y);
            debug?.("down", { pointerId, x, y });
            press("down", x, y, point.pressure);
            armHold();
          } else if (mode === "pan") {
            // Another finger joins a pan: it goes on from the new centre.
            rebase(centre());
          } else if (mode !== "held") {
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
          if (finger !== primary || mode === "held") return;
          if (mode === "drag") {
            press("move", x, y, point.pressure);
            return;
          }
          // Pending, or a caught fling: still a tap until it moves past the
          // slop. Its movement counts toward a fling's speed from the start.
          if (Math.hypot(x - start.x, y - start.y) < slop) {
            track(x, y);
            return;
          }
          disarmHold();
          last = start;
          if (mode === "catch") {
            if (scroll({ x, y })) {
              debug?.("catch pans");
              mode = "pan";
              primary = null;
            }
            return;
          }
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
            if (fingers.size === 0) release();
            else rebase(centre());
            return;
          }
          if (mode === "held" || mode === "catch") {
            if (fingers.size === 0) reset();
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
