import { describe, expect, test } from "bun:test";
import {
  createTouchGestures,
  TOUCH_SLOP,
  type TouchPoint,
  type TouchSink,
} from "./touch-gestures.ts";

function recorder(scrolls: boolean) {
  const log: string[] = [];
  const sink: TouchSink = {
    pointer(sample) {
      log.push(
        `${sample.type} ${String(sample.pointerId)} ${String(sample.x)},${String(sample.y)} b${String(sample.buttons)} ${String(sample.pointerType)}`,
      );
      return true;
    },
    wheel(sample) {
      log.push(
        `wheel ${String(sample.x)},${String(sample.y)} ${String(sample.deltaX)},${String(sample.deltaY)} ${String(sample.unit)}`,
      );
      return scrolls;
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
