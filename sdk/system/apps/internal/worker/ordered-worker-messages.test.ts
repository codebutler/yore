import { required as requireFixture } from "../../../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { OrderedWorkerMessages } from "./ordered-worker-messages.ts";
import {
  createFramePatchMailbox,
  encodeFrameMessage,
  encodeFramePatchBundle,
  framePatchReady,
  publishFramePatch,
  takeFramePatch,
  takeWindowFramePatch,
} from "./frame-patch-mailbox.ts";
import type { WorkerMessage } from "../../../../gui/internal/app-worker-protocol.ts";

const message = (seq: number): WorkerMessage => ({
  kind: "patches",
  seq,
  window: 1,
  inputRound: 3,
  batch: [],
  controlRevision: 0,
  sent: 0,
});

test("mailbox delivery wins once and later port copies are discarded", () => {
  const order = new OrderedWorkerMessages<WorkerMessage>();
  const applied: number[] = [];
  const { mailbox } = createFramePatchMailbox();
  const encoded = requireFixture(
    encodeFramePatchBundle([
      requireFixture(
        encodeFrameMessage(message(1)),
        "ordered-worker-messages.test.ts:28: expected encodeFrameMessage(message(1))",
      ),
    ]),
    "ordered-worker-messages.test.ts:28: expected encodeFramePatchBundle([encodeFrameMessage(message(1))!])",
  );
  expect(publishFramePatch(mailbox, 1, 1, 3, 1, encoded)).toBe(true);
  for (const patch of requireFixture(
    takeFramePatch(mailbox, order.expected),
    "ordered-worker-messages.test.ts:30: expected takeFramePatch(mailbox, order.expected)",
  ))
    order.deliver(patch, (next) => applied.push(next.seq));
  expect(order.deliver(message(1), (next) => applied.push(next.seq))).toBe(false);
  expect(applied).toEqual([1]);
});

test("a future port reply waits for a gap, then drains in sequence", () => {
  const order = new OrderedWorkerMessages<WorkerMessage>();
  const applied: number[] = [];
  expect(order.deliver(message(2), (next) => applied.push(next.seq))).toBe(false);
  expect(applied).toEqual([]);
  expect(order.deliver(message(1), (next) => applied.push(next.seq))).toBe(true);
  expect(applied).toEqual([1, 2]);
  expect(order.expected).toBe(3);
});

test("a slot for another window or a future sequence remains ready until port catches up", () => {
  const order = new OrderedWorkerMessages<WorkerMessage>();
  const { mailbox } = createFramePatchMailbox();
  const encoded = requireFixture(
    encodeFramePatchBundle([
      requireFixture(
        encodeFrameMessage(message(2)),
        "ordered-worker-messages.test.ts:49: expected encodeFrameMessage(message(2))",
      ),
    ]),
    "ordered-worker-messages.test.ts:49: expected encodeFramePatchBundle([encodeFrameMessage(message(2))!])",
  );
  expect(publishFramePatch(mailbox, 2, 2, 3, 2, encoded)).toBe(true);
  expect(framePatchReady(mailbox)?.window).toBe(2);
  expect(takeWindowFramePatch(mailbox, order.expected, 1)).toBeNull();
  expect(framePatchReady(mailbox)?.seq).toBe(2);
  order.deliver(message(1), () => {});
  expect(takeWindowFramePatch(mailbox, order.expected, 1)).toBeNull();
  expect(framePatchReady(mailbox)?.seq).toBe(2);
  order.deliver(message(2), () => {});
  expect(takeWindowFramePatch(mailbox, order.expected, 1)).toBeNull();
  expect(framePatchReady(mailbox)).toBeNull();
});

test("a handler error still drains buffered later port messages", () => {
  const order = new OrderedWorkerMessages<WorkerMessage>();
  const applied: number[] = [];
  order.deliver(message(2), (next) => applied.push(next.seq));
  expect(() =>
    order.deliver(message(1), (next) => {
      applied.push(next.seq);
      if (next.seq === 1) throw new Error("handler");
    }),
  ).toThrow("handler");
  expect(applied).toEqual([1, 2]);
  expect(order.expected).toBe(3);
});
