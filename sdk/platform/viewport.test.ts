import { expect, test } from "bun:test";
import { ViewportService } from "./viewport.ts";

test("viewport services keep independent values and release replaced subscriptions", () => {
  const first = new ViewportService(),
    second = new ViewportService();
  let notify: (() => void) | undefined,
    stopped = 0,
    updates = 0;
  const unsubscribe = first.subscribe(() => updates++);
  const old = first.install({
    read: () => ({ width: 320, height: 480 }),
    scrollY: () => 4,
    subscribe: (listener) => {
      notify = listener;
      return () => {
        stopped++;
      };
    },
  });
  second.install({
    read: () => ({ width: 800, height: 600 }),
    scrollY: () => 0,
    subscribe: () => () => {},
  });
  expect(first.read()).toEqual({ width: 320, height: 480 });
  expect(second.read()).toEqual({ width: 800, height: 600 });
  expect(first.scrollY()).toBe(4);
  notify!();
  expect(updates).toBe(1);
  const latest = first.install({
    read: () => ({ width: 400, height: 500 }),
    scrollY: () => 0,
    subscribe: () => () => {
      stopped++;
    },
  });
  expect(stopped).toBe(1);
  notify!();
  expect(updates).toBe(1);
  old();
  expect(first.read().width).toBe(400);
  latest();
  expect(stopped).toBe(2);
  expect(first.read()).toEqual({ width: 0, height: 0 });
  unsubscribe();
});
