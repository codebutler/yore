import { expect, test } from "bun:test";
import { copyPublishedFrame, scheduleFramePoll } from "./shared-framebuffer.ts";

test("shared framebuffer skips an in-progress write and accepts only a stable new frame", () => {
  const control = new Int32Array(new SharedArrayBuffer(4));
  const source = new Uint8ClampedArray(new SharedArrayBuffer(8));
  const destination = new Uint8ClampedArray(8);
  Atomics.store(control, 0, 1);
  source.fill(7);
  expect(copyPublishedFrame(control, 0, 0, source, destination, 8)).toBeNull();
  expect([...destination]).toEqual(Array.from({ length: 8 }, () => 0));
  Atomics.store(control, 0, 2);
  expect(copyPublishedFrame(control, 0, 0, source, destination, 8)).toBe(2);
  expect([...destination]).toEqual(Array.from({ length: 8 }, () => 7));
  expect(copyPublishedFrame(control, 0, 2, source, destination, 8)).toBeNull();
});

test("a frame rewritten during the copy is retried on the next poll", () => {
  const control = new Int32Array(new SharedArrayBuffer(4));
  const source = new Uint8ClampedArray(new SharedArrayBuffer(8));
  class RacingDestination extends Uint8ClampedArray {
    override set(arrayLike: ArrayLike<number>, offset?: number): void {
      super.set(arrayLike, offset);
      Atomics.store(control, 0, 4);
    }
  }
  Atomics.store(control, 0, 2);
  expect(copyPublishedFrame(control, 0, 0, source, new RacingDestination(8), 8)).toBeNull();
  expect(() => copyPublishedFrame(control, 0, 0, source, new Uint8ClampedArray(4), 8)).toThrow(
    "staging buffer",
  );
});

test("a scheduled framebuffer poll can be cancelled before it fires", async () => {
  let called = false;
  const cancel = scheduleFramePoll(() => {
    called = true;
  });
  cancel();
  await Bun.sleep(25);
  expect(called).toBe(false);
});
