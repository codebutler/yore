import { expect, test } from "bun:test";
import type { DesktopPointerSample } from "../../../platform/input.ts";
import type { ScreenPointerEvent } from "../../screen.ts";
import { screenPointerAdapter } from "./pointer.ts";

const sample = (over: Partial<DesktopPointerSample>): DesktopPointerSample => ({
  phase: "move",
  button: -1,
  buttons: 0,
  x: 0,
  y: 0,
  overChrome: false,
  shift: false,
  ctrl: false,
  alt: false,
  meta: false,
  ...over,
});

function harness() {
  const heard: ScreenPointerEvent[] = [];
  const frames: (() => void)[] = [];
  const feed = screenPointerAdapter(
    (e) => heard.push(e),
    (fn) => {
      frames.push(fn);
      return () => {};
    },
  );
  const frame = () => frames.splice(0).forEach((fn) => fn());
  return { heard, feed, frame };
}

test("a press is heard at once, with its buttons by name", () => {
  const h = harness();
  h.feed(sample({ phase: "down", button: 2, buttons: 2, x: 40, y: 50, shift: true }));
  expect(h.heard).toEqual([
    {
      phase: "down",
      button: "right",
      buttons: ["right"],
      pointerId: 1,
      pointerType: "mouse",
      detail: 0,
      x: 40,
      y: 50,
      overChrome: false,
      shift: true,
      ctrl: false,
      alt: false,
      meta: false,
    },
  ]);
});

test("cancellation keeps its pointer identity and is delivered before a waiting move can overtake it", () => {
  const h = harness();
  h.feed(sample({ phase: "move", x: 3, pointerId: 7, pointerType: "touch" }));
  h.feed(
    sample({ phase: "cancel", button: 0, buttons: 0, x: 5, pointerId: 7, pointerType: "touch" }),
  );
  expect(h.heard.map((e) => [e.phase, e.x, e.pointerId, e.pointerType])).toEqual([
    ["move", 3, 7, "touch"],
    ["cancel", 5, 7, "touch"],
  ]);
  h.frame();
  expect(h.heard).toHaveLength(2);
});

test("moves are heard once a frame, the latest one", () => {
  const h = harness();
  h.feed(sample({ x: 1 }));
  h.feed(sample({ x: 2 }));
  h.feed(sample({ x: 3, buttons: 1 }));
  expect(h.heard).toEqual([]);
  h.frame();
  expect(h.heard.map((e) => [e.phase, e.x, e.button, e.buttons])).toEqual([
    ["move", 3, null, ["left"]],
  ]);
  h.frame();
  expect(h.heard).toHaveLength(1);
});

test("a move still waiting is heard before the press that follows it", () => {
  const h = harness();
  h.feed(sample({ x: 7 }));
  h.feed(sample({ phase: "up", button: 0, x: 8 }));
  expect(h.heard.map((e) => [e.phase, e.x])).toEqual([
    ["move", 7],
    ["up", 8],
  ]);
  h.frame();
  expect(h.heard).toHaveLength(2);
});

test("action feed delivers each move synchronously and returns its disposition", () => {
  const seen: number[] = [];
  const feed = screenPointerAdapter(
    (event) => {
      seen.push(event.x);
      return event.phase === "up" ? "consume" : "prevent-default";
    },
    () => {
      throw new Error("action feed must not schedule a frame");
    },
    true,
  );
  expect(feed(sample({ x: 1 }))).toBe("prevent-default");
  expect(feed(sample({ x: 2 }))).toBe("prevent-default");
  expect(feed(sample({ phase: "up", x: 3 }))).toBe("consume");
  expect(seen).toEqual([1, 2, 3]);
});
