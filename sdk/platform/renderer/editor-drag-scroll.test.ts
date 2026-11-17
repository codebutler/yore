import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { EditorDragScroll } from "./editor-drag-scroll.ts";

test("stationary outside pointer keeps scrolling, boundaries stop, and stale drag callbacks retire", () => {
  const queue: (() => void)[] = [];
  const steps: number[][] = [];
  let canScroll = true;
  const scroll = new EditorDragScroll(
    () => ({ left: 0, top: 0, right: 100, bottom: 100 }),
    (_point, dx, dy) => {
      steps.push([dx, dy]);
      return canScroll;
    },
    (callback) => {
      queue.push(callback);
      return () => {};
    },
  );
  scroll.update({ x: 50, y: 50 });
  expect(queue).toHaveLength(0);
  scroll.update({ x: -30, y: 220 });
  requireFixture(queue.shift(), "editor-drag-scroll.test.ts:23: expected queue.shift()")();
  expect(steps).toEqual([[-10, 40]]);
  expect(queue).toHaveLength(1);
  const stale = requireFixture(
    queue.shift(),
    "editor-drag-scroll.test.ts:25: expected queue.shift()",
  );
  scroll.stop();
  stale();
  expect(steps).toHaveLength(1);
  scroll.update({ x: 50, y: 130 });
  canScroll = false;
  requireFixture(queue.shift(), "editor-drag-scroll.test.ts:32: expected queue.shift()")();
  expect(steps).toEqual([
    [-10, 40],
    [0, 10],
  ]);
  expect(queue).toHaveLength(0);
  scroll.update({ x: 50, y: 130 });
  const retired = requireFixture(
    queue.shift(),
    "editor-drag-scroll.test.ts:38: expected queue.shift()",
  );
  scroll.dispose();
  retired();
  scroll.update({ x: 50, y: 130 });
  expect(steps).toHaveLength(2);
  expect(queue).toHaveLength(0);
});
