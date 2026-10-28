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
import {
  drainWindowFramePatch,
  holdWindowPresentation,
  ownFrameEndPatchDrain,
  windowPresentationHeld,
} from "../../../../platform/window-work.ts";
import type { WidgetId } from "../../../../platform/renderer/types.ts";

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
  const encoded = encodeFramePatchBundle([encodeFrameMessage(message(1))!])!;
  expect(publishFramePatch(mailbox, 1, 1, 3, 1, encoded)).toBe(true);
  for (const patch of takeFramePatch(mailbox, order.expected)!)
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
  const encoded = encodeFramePatchBundle([encodeFrameMessage(message(2))!])!;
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

test("an expired hold drains an in-order patch, while a future patch waits for port ordering", () => {
  const id = 9001 as WidgetId;
  const order = new OrderedWorkerMessages<WorkerMessage>();
  const applied: number[] = [];
  const { mailbox } = createFramePatchMailbox();
  const release = holdWindowPresentation(id, performance.now() - 1);
  const stop = ownFrameEndPatchDrain(id, () => {
    const bundle = takeWindowFramePatch(mailbox, order.expected, 1);
    if (!bundle) return false;
    for (const patch of bundle.messages) order.deliver(patch, (next) => applied.push(next.seq));
    return true;
  });
  try {
    expect(windowPresentationHeld(id)).toBe(false);
    const future = encodeFramePatchBundle([encodeFrameMessage(message(2))!])!;
    expect(publishFramePatch(mailbox, 2, 2, 3, 1, future)).toBe(true);
    expect(drainWindowFramePatch(id)).toBe(false);
    expect(framePatchReady(mailbox)?.seq).toBe(2);
    order.deliver(message(1), (next) => applied.push(next.seq));
    expect(drainWindowFramePatch(id)).toBe(true);
    expect(order.deliver(message(2), (next) => applied.push(next.seq))).toBe(false);
    expect(applied).toEqual([1, 2]);
  } finally {
    stop();
    release();
  }
});

test("a bundle with a sequence gap falls back to ordered port delivery", () => {
  const order = new OrderedWorkerMessages<WorkerMessage>();
  const applied: number[] = [];
  const { mailbox } = createFramePatchMailbox();
  const encoded = encodeFramePatchBundle([
    encodeFrameMessage(message(1))!,
    encodeFrameMessage(message(3))!,
  ])!;
  expect(publishFramePatch(mailbox, 1, 3, 3, 1, encoded)).toBe(true);
  expect(takeWindowFramePatch(mailbox, order.expected, 1)).toBeNull();
  for (const seq of [1, 2, 3]) order.deliver(message(seq), (next) => applied.push(next.seq));
  expect(applied).toEqual([1, 2, 3]);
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
