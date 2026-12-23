import { expect, test } from "bun:test";
import { createReloadQueue } from "./reload-queue.ts";

test("a reload requested during an in-flight reload runs again", async () => {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const calls: number[] = [];
  const notifications: number[] = [];
  const queue = createReloadQueue(
    async () => {
      calls.push(calls.length + 1);
      if (calls.length === 1) await held;
    },
    () => notifications.push(calls.length),
  );
  queue.request();
  const running = queue.flush();
  queue.request();
  release();
  await running;
  expect(calls).toEqual([1, 2]);
  expect(notifications).toEqual([1, 2]);
});
