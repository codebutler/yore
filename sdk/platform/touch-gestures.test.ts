import { describe, expect, test } from "bun:test";
import { ManualUiScheduler } from "./ui-scheduler.ts";
import { FLING_MAX_STEP_MS } from "./fling.ts";
import {
  createTouchGestures,
  LONG_PRESS_MS,
  TOUCH_SLOP,
  type TouchPoint,
  type TouchSink,
} from "./touch-gestures.ts";

function recorder(scrolls: boolean | (() => boolean)) {
  const log: string[] = [];
  const sink: TouchSink = {
    pointer(sample) {
      log.push(
        `${sample.type} ${String(sample.pointerId)} ${String(sample.x)},${String(sample.y)}${sample.button === 2 ? " secondary" : ""} b${String(sample.buttons)} ${String(sample.pointerType)}`,
      );
      return true;
    },
    wheel(sample) {
      log.push(
        `wheel ${String(sample.x)},${String(sample.y)} ${String(sample.deltaX)},${String(sample.deltaY)} ${String(sample.unit)}`,
      );
      return typeof scrolls === "function" ? scrolls() : scrolls;
    },
    cancelPointer(id) {
      log.push(`cancel ${String(id)}`);
    },
  };
  return { sink, log };
}

const at = (
  phase: TouchPoint["phase"],
  x: number,
  y: number,
  finger = 7,
  pressure = 1,
): TouchPoint => ({ phase, finger, x, y, pressure });

describe("touch gestures", () => {
  test("a tap is a primary touch press and release", () => {
    const { sink, log } = recorder(false);
    const touch = createTouchGestures(sink);
    touch.touch(at("down", 10, 20));
    touch.touch(at("move", 12, 21));
    touch.touch(at("up", 12, 21));
    expect(log).toEqual(["down 2 10,20 b1 touch", "up 2 12,21 b0 touch"]);
    expect(touch.mode).toBe("idle");
  });

  test("each gesture presses with a pointer id of its own", () => {
    const { sink, log } = recorder(false);
    const touch = createTouchGestures(sink);
    touch.touch(at("down", 1, 1));
    touch.touch(at("up", 1, 1));
    touch.touch(at("down", 2, 2));
    touch.touch(at("up", 2, 2));
    expect(log).toEqual([
      "down 2 1,1 b1 touch",
      "up 2 1,1 b0 touch",
      "down 3 2,2 b1 touch",
      "up 3 2,2 b0 touch",
    ]);
  });

  test("a swipe over something that scrolls cancels the press and pans", () => {
    const { sink, log } = recorder(true);
    const touch = createTouchGestures(sink);
    touch.touch(at("down", 100, 200));
    touch.touch(at("move", 100, 200 - TOUCH_SLOP));
    touch.touch(at("move", 100, 180));
    touch.touch(at("up", 100, 180));
    expect(log).toEqual([
      "down 2 100,200 b1 touch",
      // Up the screen scrolls down: the wheel's delta is the finger's, reversed.
      `wheel 100,200 0,${String(TOUCH_SLOP)} pixel`,
      "cancel 2",
      `wheel 100,200 0,${String(20 - TOUCH_SLOP)} pixel`,
    ]);
    expect(touch.mode).toBe("idle");
  });

  test("a swipe over nothing that scrolls drags the press", () => {
    const { sink, log } = recorder(false);
    const touch = createTouchGestures(sink);
    touch.touch(at("down", 10, 10));
    touch.touch(at("move", 30, 10));
    touch.touch(at("move", 40, 10));
    touch.touch(at("up", 40, 12));
    expect(log).toEqual([
      "down 2 10,10 b1 touch",
      "wheel 10,10 -20,0 pixel",
      "move 2 30,10 b1 touch",
      "move 2 40,10 b1 touch",
      "up 2 40,12 b0 touch",
    ]);
  });

  test("a second finger cancels the press and pans from the fingers' centre", () => {
    const { sink, log } = recorder(true);
    const touch = createTouchGestures(sink);
    touch.touch(at("down", 0, 0, 1));
    touch.touch(at("down", 20, 0, 2));
    touch.touch(at("move", 0, 10, 1));
    touch.touch(at("move", 20, 10, 2));
    touch.touch(at("up", 0, 10, 1));
    touch.touch(at("up", 20, 10, 2));
    expect(log).toEqual([
      "down 2 0,0 b1 touch",
      "cancel 2",
      // The centre moved from (10,0) to (10,5), then to (10,10).
      "wheel 0,0 0,-5 pixel",
      "wheel 0,0 0,-5 pixel",
    ]);
    expect(touch.mode).toBe("idle");
  });

  test("an OS cancel ends the press without a release", () => {
    const { sink, log } = recorder(false);
    const touch = createTouchGestures(sink);
    touch.touch(at("down", 5, 5));
    touch.touch(at("cancel", 5, 5));
    touch.touch(at("down", 6, 6));
    touch.cancel();
    expect(log).toEqual(["down 2 5,5 b1 touch", "cancel 2", "down 3 6,6 b1 touch", "cancel 3"]);
    expect(touch.mode).toBe("idle");
  });

  test("a finger the gesture never saw is ignored", () => {
    const { sink, log } = recorder(false);
    const touch = createTouchGestures(sink);
    touch.touch(at("move", 5, 5));
    touch.touch(at("up", 5, 5));
    expect(log).toEqual([]);
  });
});

/** A gesture's clock: the scheduler's frames and delays, its time. */
function clocked(scrolls: boolean | (() => boolean), options: { reducedMotion?: boolean } = {}) {
  const clock = new ManualUiScheduler();
  const { sink, log } = recorder(scrolls);
  const touch = createTouchGestures(sink, {
    clock,
    reducedMotion: () => options.reducedMotion ?? false,
  });
  return { clock, touch, log };
}

/** A finger moving `dy` points every 8 ms, `steps` times, from (x, y). */
function swipe(
  clock: ManualUiScheduler,
  touch: ReturnType<typeof createTouchGestures>,
  x: number,
  y: number,
  dy: number,
  steps: number,
) {
  touch.touch(at("down", x, y));
  for (let step = 1; step <= steps; step++) {
    clock.advance(8);
    touch.touch(at("move", x, y + dy * step));
  }
  return y + dy * steps;
}

const wheels = (log: readonly string[]) =>
  log.filter((line) => line.startsWith("wheel")).map((line) => Number(line.split(/[ ,]/)[4]));

describe("fling", () => {
  test("a flick keeps scrolling after the finger lifts, slowing to a stop", () => {
    const { clock, touch, log } = clocked(true);
    const end = swipe(clock, touch, 100, 600, -16, 10);
    touch.touch(at("up", 100, end));
    const lifted = log.length;
    expect(touch.mode).toBe("fling");
    for (let frame = 0; frame < 400 && touch.mode === "fling"; frame++) clock.advance(16);
    expect(touch.mode).toBe("idle");
    const after = wheels(log.slice(lifted));
    // Up the screen at 2 pt/ms scrolls down, aimed where the finger pressed.
    expect(after.length).toBeGreaterThan(30);
    expect(log[lifted]?.startsWith("wheel 100,600 ")).toBe(true);
    expect(after.every((delta) => delta > 0)).toBe(true);
    // Slower each frame.
    for (let index = 1; index < after.length; index++)
      expect(after[index]).toBeLessThanOrEqual(after[index - 1] ?? Infinity);
    // The first frame keeps the finger's speed: about 2 pt/ms × 16 ms.
    expect(after[0]).toBeGreaterThan(25);
    expect(after[0]).toBeLessThan(33);
  });

  test("a stalled frame continues the glide instead of jumping to where it would be", () => {
    // A slow frame (a heavy repaint) is no reason to teleport the page: the
    // next step is no longer than a short frame's, and the glide goes on.
    const { clock, touch, log } = clocked(true);
    const end = swipe(clock, touch, 100, 600, -16, 10);
    touch.touch(at("up", 100, end));
    const lifted = log.length;
    clock.advance(900);
    const [first] = wheels(log.slice(lifted));
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThan(2 * FLING_MAX_STEP_MS + 1);
    expect(touch.mode).toBe("fling");
  });

  test("a finger that stops before lifting does not fling", () => {
    const { clock, touch, log } = clocked(true);
    const end = swipe(clock, touch, 100, 600, -16, 10);
    clock.advance(120);
    touch.touch(at("up", 100, end));
    const lifted = log.length;
    for (let frame = 0; frame < 20; frame++) clock.advance(16);
    expect(log.length).toBe(lifted);
    expect(touch.mode).toBe("idle");
  });

  test("a slow swipe does not fling", () => {
    const { clock, touch, log } = clocked(true);
    const end = swipe(clock, touch, 100, 600, -1, 30);
    touch.touch(at("up", 100, end));
    const lifted = log.length;
    for (let frame = 0; frame < 20; frame++) clock.advance(16);
    expect(log.length).toBe(lifted);
  });

  test("reduced motion stops the scroll where the finger lifts", () => {
    const { clock, touch, log } = clocked(true, { reducedMotion: true });
    const end = swipe(clock, touch, 100, 600, -16, 10);
    touch.touch(at("up", 100, end));
    const lifted = log.length;
    for (let frame = 0; frame < 20; frame++) clock.advance(16);
    expect(log.length).toBe(lifted);
    expect(touch.mode).toBe("idle");
  });

  test("a finger that touches a fling stops it, and its lift is no tap", () => {
    const { clock, touch, log } = clocked(true);
    const end = swipe(clock, touch, 100, 600, -16, 10);
    touch.touch(at("up", 100, end));
    clock.advance(16);
    clock.advance(16);
    touch.touch(at("down", 300, 300));
    const caught = log.length;
    for (let frame = 0; frame < 20; frame++) clock.advance(16);
    touch.touch(at("up", 300, 300));
    expect(log.length).toBe(caught);
    expect(touch.mode).toBe("idle");
    // The next tap is one again.
    touch.touch(at("down", 50, 50));
    touch.touch(at("up", 50, 50));
    expect(log.slice(caught)).toEqual(["down 3 50,50 b1 touch", "up 3 50,50 b0 touch"]);
  });

  test("a finger that catches a fling and moves pans on", () => {
    const { clock, touch, log } = clocked(true);
    const end = swipe(clock, touch, 100, 600, -16, 10);
    touch.touch(at("up", 100, end));
    clock.advance(16);
    touch.touch(at("down", 300, 300));
    const caught = log.length;
    touch.touch(at("move", 300, 300 + TOUCH_SLOP));
    touch.touch(at("move", 300, 320));
    expect(log.slice(caught)).toEqual([
      `wheel 300,300 0,${String(-TOUCH_SLOP)} pixel`,
      `wheel 300,300 0,${String(-(20 - TOUCH_SLOP))} pixel`,
    ]);
    expect(touch.mode).toBe("pan");
  });

  test("a fling stops when nothing takes its wheel any more (an edge)", () => {
    let room = 15;
    const { clock, touch, log } = clocked(() => room-- > 0);
    const end = swipe(clock, touch, 100, 600, -16, 10);
    touch.touch(at("up", 100, end));
    for (let frame = 0; frame < 50; frame++) clock.advance(16);
    expect(touch.mode).toBe("idle");
    // The swipe's wheels, then the fling's until one was refused.
    expect(wheels(log).length).toBe(16);
  });

  test("an OS cancel stops a fling", () => {
    const { clock, touch, log } = clocked(true);
    const end = swipe(clock, touch, 100, 600, -16, 10);
    touch.touch(at("up", 100, end));
    clock.advance(16);
    touch.cancel();
    const cancelled = log.length;
    for (let frame = 0; frame < 20; frame++) clock.advance(16);
    expect(log.length).toBe(cancelled);
    expect(touch.mode).toBe("idle");
  });

  test("a two-finger flick flings too", () => {
    const { clock, touch } = clocked(true);
    touch.touch(at("down", 100, 600, 1));
    touch.touch(at("down", 200, 600, 2));
    for (let step = 1; step <= 10; step++) {
      clock.advance(8);
      touch.touch(at("move", 100, 600 - 16 * step, 1));
      touch.touch(at("move", 200, 600 - 16 * step, 2));
    }
    touch.touch(at("up", 100, 440, 1));
    touch.touch(at("up", 200, 440, 2));
    expect(touch.mode).toBe("fling");
  });

  test("without a clock there is no fling", () => {
    const { sink, log } = recorder(true);
    const touch = createTouchGestures(sink);
    touch.touch(at("down", 100, 600));
    for (let step = 1; step <= 10; step++) touch.touch(at("move", 100, 600 - 16 * step));
    touch.touch(at("up", 100, 440));
    expect(touch.mode).toBe("idle");
    // The press, the first wheel and the cancel, then nine wheels: none after.
    expect(log.length).toBe(12);
  });
});

describe("long press", () => {
  test("a finger held still is a secondary press, never a primary click", () => {
    const { clock, touch, log } = clocked(false);
    touch.touch(at("down", 40, 50));
    clock.advance(LONG_PRESS_MS - 1);
    expect(log).toEqual(["down 2 40,50 b1 touch"]);
    clock.advance(1);
    expect(log).toEqual([
      "down 2 40,50 b1 touch",
      "cancel 2",
      "down 3 40,50 secondary b2 touch",
      "up 3 40,50 secondary b0 touch",
    ]);
    expect(touch.mode).toBe("held");
    // The menu opened under the finger: what the finger does next is not
    // a choice in it.
    touch.touch(at("move", 60, 90));
    touch.touch(at("up", 60, 90));
    expect(log.length).toBe(4);
    expect(touch.mode).toBe("idle");
  });

  test("moving before it fires cancels it", () => {
    const { clock, touch, log } = clocked(false);
    touch.touch(at("down", 40, 50));
    clock.advance(100);
    touch.touch(at("move", 40 + TOUCH_SLOP, 50));
    clock.advance(LONG_PRESS_MS);
    expect(log.some((line) => line.includes("secondary"))).toBe(false);
    expect(touch.mode).toBe("drag");
  });

  test("small movement inside the slop keeps it", () => {
    const { clock, touch, log } = clocked(false);
    touch.touch(at("down", 40, 50));
    clock.advance(100);
    touch.touch(at("move", 43, 52));
    clock.advance(LONG_PRESS_MS);
    expect(log.some((line) => line.includes("secondary"))).toBe(true);
  });

  test("lifting before it fires is a tap", () => {
    const { clock, touch, log } = clocked(false);
    touch.touch(at("down", 40, 50));
    clock.advance(200);
    touch.touch(at("up", 40, 50));
    clock.advance(LONG_PRESS_MS);
    expect(log).toEqual(["down 2 40,50 b1 touch", "up 2 40,50 b0 touch"]);
  });

  test("a second finger cancels it", () => {
    const { clock, touch, log } = clocked(true);
    touch.touch(at("down", 40, 50, 1));
    touch.touch(at("down", 80, 50, 2));
    clock.advance(LONG_PRESS_MS * 2);
    expect(log.some((line) => line.includes("secondary"))).toBe(false);
    expect(touch.mode).toBe("pan");
  });

  test("an OS cancel cancels it", () => {
    const { clock, touch, log } = clocked(false);
    touch.touch(at("down", 40, 50));
    touch.cancel();
    clock.advance(LONG_PRESS_MS * 2);
    expect(log).toEqual(["down 2 40,50 b1 touch", "cancel 2"]);
  });

  test("a press timed by a late clock still waits the full hold", () => {
    // The host's frame clock may lag real time (a run loop that slept);
    // the hold is measured on `now`.
    let real = 0;
    const clock = new ManualUiScheduler();
    const { sink, log } = recorder(false);
    const touch = createTouchGestures(sink, {
      clock: {
        now: () => real,
        frame: (fn) => clock.frame(fn),
        delay: (ms, fn) => clock.delay(ms, fn),
      },
    });
    touch.touch(at("down", 1, 1));
    real = 100;
    clock.advance(LONG_PRESS_MS);
    expect(log.some((line) => line.includes("secondary"))).toBe(false);
    real = LONG_PRESS_MS;
    clock.advance(LONG_PRESS_MS);
    expect(log.some((line) => line.includes("secondary"))).toBe(true);
  });
});
