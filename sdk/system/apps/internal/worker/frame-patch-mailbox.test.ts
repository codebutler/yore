import { required as requireFixture } from "../../../../std/testing/required.ts";
import { expect, test } from "bun:test";
import type { WorkerMessage } from "../../../../gui/internal/app-worker-protocol.ts";
import {
  attachFramePatchMailbox,
  closeFramePatchMailbox,
  createFramePatchMailbox,
  encodeFrameMessage,
  encodeFramePatchBundle,
  framePatchReady,
  publishFramePatch,
  takeFramePatch,
} from "./frame-patch-mailbox.ts";

type PatchMessage = Extract<WorkerMessage, { kind: "patches" }>;
const patch = (seq: number, round = 3): PatchMessage => ({
  seq,
  kind: "patches",
  window: 1,
  inputRound: round,
  batch: [{ type: "semantics", id: 2, changes: { selected: true } }],
  controlRevision: 0,
  sent: 123,
});
const frame = (seq: number): WorkerMessage => ({
  seq,
  kind: "frame",
  window: 1,
  command: { type: "set-title", title: "Selected" },
});
const publish = (buffer: SharedArrayBuffer, messages: WorkerMessage[]): boolean => {
  const encoded = messages.map(encodeFrameMessage);
  if (encoded.some((message) => message === null)) return false;
  const bundle = encodeFramePatchBundle(encoded as Uint8Array[]);
  return (
    bundle !== null &&
    publishFramePatch(
      attachFramePatchMailbox(buffer),
      messages[0].seq,
      requireFixture(messages.at(-1), "frame-patch-mailbox.test.ts:39: expected messages.at(-1)")
        .seq,
      requireFixture(
        (messages[0] as PatchMessage).inputRound,
        "frame-patch-mailbox.test.ts:40: expected (messages[0] as PatchMessage).inputRound",
      ),
      1,
      bundle,
    )
  );
};

test("a completed patch and following frame command cross in one ordered bundle", () => {
  const { buffer, mailbox } = createFramePatchMailbox();
  expect(publish(buffer, [patch(5), frame(6)])).toBe(true);
  expect(framePatchReady(mailbox)).toEqual({ seq: 5, lastSeq: 6, round: 3, window: 1 });
  expect(takeFramePatch(mailbox, 4)).toBeNull(); // gap: leave it ready
  expect(framePatchReady(mailbox)?.seq).toBe(5);
  expect(takeFramePatch(mailbox, 5)).toEqual([patch(5), frame(6)]);
});

test("a stale port copy is dropped and does not block the next input", () => {
  const { buffer, mailbox } = createFramePatchMailbox();
  expect(publish(buffer, [patch(4)])).toBe(true);
  expect(takeFramePatch(mailbox, 5)).toBeNull();
  expect(framePatchReady(mailbox)).toBeNull();
  expect(publish(buffer, [patch(6, 4)])).toBe(true);
  expect(takeFramePatch(mailbox, 6)).toEqual([patch(6, 4)]);
});

test("one worker mailbox carries independent windows without retaining a window slot", () => {
  const { buffer, mailbox } = createFramePatchMailbox();
  expect(publish(buffer, [patch(1)])).toBe(true);
  expect(takeFramePatch(mailbox, 1)).toEqual([patch(1)]);
  const second = { ...patch(2, 4), window: 2 };
  const encoded = requireFixture(
    encodeFramePatchBundle([
      requireFixture(
        encodeFrameMessage(second),
        "frame-patch-mailbox.test.ts:70: expected encodeFrameMessage(second)",
      ),
    ]),
    "frame-patch-mailbox.test.ts:70: expected encodeFramePatchBundle([encodeFrameMessage(second)!])",
  );
  expect(publishFramePatch(mailbox, 2, 2, 4, 2, encoded)).toBe(true);
  expect(framePatchReady(mailbox)?.window).toBe(2);
  expect(takeFramePatch(mailbox, 2)).toEqual([second]);
});

test("a closed worker cannot publish into its old mailbox", () => {
  const { buffer, mailbox } = createFramePatchMailbox();
  closeFramePatchMailbox(mailbox);
  expect(publish(buffer, [patch(1)])).toBe(false);
  expect(framePatchReady(mailbox)).toBeNull();
});

test("transferred disposal ids and undefined state survive the shared bundle", () => {
  const { buffer, mailbox } = createFramePatchMailbox();
  const ids = Float64Array.from([2, 5, 9]);
  const message = {
    ...patch(1),
    batch: [
      { type: "dispose-many", ids },
      { type: "semantics", id: 2, changes: { selected: undefined } },
    ],
  } as PatchMessage;
  expect(publish(buffer, [message, frame(2)])).toBe(true);
  structuredClone(message, { transfer: [ids.buffer] });
  expect(ids.byteLength).toBe(0);
  expect(takeFramePatch(mailbox, 1)).toEqual([
    {
      ...message,
      batch: [
        { type: "dispose-many", ids: Float64Array.from([2, 5, 9]) },
        { type: "semantics", id: 2, changes: { selected: undefined } },
      ],
    },
    frame(2),
  ]);
});

test("unsafe and oversized visual messages leave the slot free", () => {
  const { buffer, mailbox } = createFramePatchMailbox();
  const unsafe = { ...patch(1), batch: [{ type: "layout", id: 2, changes: { left: -0 } }] };
  const huge = {
    ...patch(1),
    batch: [{ type: "content", id: 2, changes: { text: "x".repeat(300_000) } }],
  };
  expect(encodeFrameMessage(unsafe as PatchMessage)).toBeNull();
  expect(encodeFrameMessage(huge as PatchMessage)).toBeNull();
  expect(publish(buffer, [patch(2)])).toBe(true);
  expect(takeFramePatch(mailbox, 2)).toEqual([patch(2)]);
});
