import { expect, test } from "bun:test";
import { createFrameLoop } from "./frame-loop.ts";

function clock() {
  let queue: Array<() => void> = [];
  return {
    schedule: (fn: () => void) => void queue.push(fn),
    get waiting() {
      return queue.length;
    },
    frame() {
      const due = queue;
      queue = [];
      for (const fn of due) fn();
    },
  };
}

test("draws once a frame while it runs, and not at all once stopped", () => {
  const c = clock();
  let draws = 0;
  const loop = createFrameLoop(c.schedule, () => (draws++, true));
  loop.run(true);
  c.frame();
  c.frame();
  expect(draws).toBe(2);
  loop.run(false);
  c.frame();
  c.frame();
  expect(draws).toBe(2);
  expect(c.waiting).toBe(0);
  expect(loop.running).toBe(false);
  loop.run(true);
  c.frame();
  expect(draws).toBe(3);
});

test("stopping and starting between two frames schedules one callback", () => {
  const c = clock();
  let draws = 0;
  const loop = createFrameLoop(c.schedule, () => (draws++, true));
  loop.run(true);
  loop.run(false);
  loop.run(true);
  loop.run(true);
  expect(c.waiting).toBe(1);
  c.frame();
  expect(draws).toBe(1);
  expect(c.waiting).toBe(1);
});

test("a draw that fails stops the clock", () => {
  const c = clock();
  let draws = 0;
  const loop = createFrameLoop(c.schedule, () => (++draws, draws < 2));
  loop.run(true);
  c.frame();
  c.frame();
  c.frame();
  expect(draws).toBe(2);
  expect(c.waiting).toBe(0);
});
