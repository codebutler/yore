import { expect, jest, test } from "bun:test";
import type { WorkerMessage } from "../../../../gui/internal/app-worker-protocol.ts";
import { WorkerMessageOrder } from "./worker-message-order.ts";
import { closePatchRing, createPatchRing, readPatchRing, writePatchRing } from "./patch-ring.ts";

const patch = (seq: number, window: number): WorkerMessage => ({
  kind: "patches",
  seq,
  window,
  batch: [],
  controlRevision: 0,
  sent: 0,
});

test("a port gap is buffered and released when its predecessor arrives", () => {
  const seen: number[] = [];
  const order = new WorkerMessageOrder((message) => seen.push(message.seq));
  order.port(patch(3, 1));
  expect(seen).toEqual([]);
  order.port(patch(1, 1));
  expect(seen).toEqual([1]);
  order.port(patch(2, 1));
  expect(seen).toEqual([1, 2, 3]);
});

test("two windows share one sequence; an early patch cannot jump a port message", () => {
  const seen: number[] = [];
  const order = new WorkerMessageOrder((message) => seen.push(message.seq));
  expect(order.early(patch(2, 2))).toBe(false);
  order.port(patch(1, 1));
  expect(order.early(patch(2, 2))).toBe(true);
  expect(order.port(patch(2, 2))).toBe(false);
  expect(seen).toEqual([1, 2]);
});

test("death discards buffered port messages", () => {
  const seen: number[] = [];
  const order = new WorkerMessageOrder((message) => seen.push(message.seq));
  const { ring } = createPatchRing();
  expect(writePatchRing(ring, patch(1, 1) as Extract<WorkerMessage, { kind: "patches" }>)).toBe(
    true,
  );
  order.port(patch(2, 1));
  order.clear();
  closePatchRing(ring);
  expect(readPatchRing(ring, 1)).toBeNull();
  order.port(patch(1, 1));
  expect(order.early(patch(1, 1))).toBe(false);
  expect(seen).toEqual([]);
});

test("a permanently missing port predecessor faults instead of wedging replies", () => {
  jest.useFakeTimers();
  try {
    const gaps: number[] = [];
    const order = new WorkerMessageOrder(
      () => {},
      (seq) => gaps.push(seq),
    );
    order.port(patch(2, 1));
    jest.advanceTimersByTime(5000);
    expect(gaps).toEqual([1]);
    order.clear();
  } finally {
    jest.useRealTimers();
  }
});
