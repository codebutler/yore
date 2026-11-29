import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { CaretBlink } from "./caret-blink.ts";

test("caret blink restarts on editing and retires stale focus/disposal callbacks", () => {
  const callbacks: (() => void)[] = [];
  let paints = 0,
    cancellations = 0;
  const blink = new CaretBlink(
    () => paints++,
    (callback, delay) => {
      expect(delay).toBe(600);
      callbacks.push(callback);
      return () => {
        cancellations++;
      };
    },
  );
  blink.enable(true);
  requireFixture(callbacks.shift(), "caret-blink.test.ts:20: expected callbacks.shift()")();
  expect(blink.visible).toBe(false);
  const stale = requireFixture(
    callbacks.shift(),
    "caret-blink.test.ts:21: expected callbacks.shift()",
  );
  blink.reset();
  expect(blink.visible).toBe(true);
  stale();
  expect(paints).toBe(1);
  const lostFocus = requireFixture(
    callbacks.shift(),
    "caret-blink.test.ts:26: expected callbacks.shift()",
  );
  blink.enable(false);
  lostFocus();
  expect(blink.visible).toBe(true);
  expect(paints).toBe(1);
  blink.enable(true);
  const retired = requireFixture(
    callbacks.shift(),
    "caret-blink.test.ts:32: expected callbacks.shift()",
  );
  blink.dispose();
  retired();
  expect(paints).toBe(1);
  expect(cancellations).toBe(3);
  blink.enable(true);
  expect(callbacks).toHaveLength(0);
});
