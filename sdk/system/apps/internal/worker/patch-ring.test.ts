import { expect, test } from "bun:test";
import type { WorkerMessage } from "../../../../gui/internal/app-worker-protocol.ts";
import {
  attachPatchRing,
  clearPatchRingThrough,
  closePatchRing,
  completePatchRound,
  completedPatchRound,
  createPatchRing,
  patchRingClosed,
  preparePatchRing,
  publishPatchRing,
  readPatchRing,
  writePatchRing,
} from "./patch-ring.ts";

type PatchMessage = Extract<WorkerMessage, { kind: "patches" }>;
const patch = (seq: number): PatchMessage => ({
  seq,
  kind: "patches",
  window: 1,
  batch: [{ type: "semantics", id: 2, changes: { selected: true } }],
  controlRevision: 0,
  sent: 123,
});

test("a patch slot delivers one value and becomes reusable", () => {
  const { buffer, ring } = createPatchRing();
  const reader = attachPatchRing(buffer);
  expect(writePatchRing(ring, patch(1))).toBe(true);
  expect(writePatchRing(ring, patch(2))).toBe(true);
  expect(readPatchRing(reader)).toEqual(patch(2));
  expect(readPatchRing(reader)).toBeNull();
  expect(writePatchRing(ring, patch(2))).toBe(true);
  expect(readPatchRing(reader)).toEqual(patch(2));
  closePatchRing(reader);
  expect(patchRingClosed(ring)).toBe(true);
  expect(writePatchRing(ring, patch(3))).toBe(false);
});

test("values JSON would change stay on the structured-clone fallback", () => {
  const { ring } = createPatchRing();
  const unsafe = [
    { ...patch(1), batch: [{ type: "content", id: 2, changes: { bytes: new Uint8Array(2) } }] },
    { ...patch(1), batch: [{ type: "layout", id: 2, changes: { left: -0 } }] },
    { ...patch(1), batch: [{ type: "semantics", id: 2, changes: { $appWorkerUndefined: 1 } }] },
  ];
  for (const message of unsafe) {
    expect(writePatchRing(ring, message as PatchMessage)).toBe(false);
    expect(readPatchRing(ring)).toBeNull();
  }
});

test("undefined properties survive the shared slot", () => {
  const { ring } = createPatchRing();
  const message = {
    ...patch(1),
    batch: [{ type: "semantics", id: 2, changes: { selected: undefined } }],
  } as PatchMessage;
  expect(writePatchRing(ring, message)).toBe(true);
  expect(readPatchRing(ring)).toEqual(message);
});

test("a transferred disposal list has an independent typed copy in the shared slot", () => {
  const { ring } = createPatchRing();
  const ids = Float64Array.from([2, 5, 9]);
  const message = { ...patch(1), batch: [{ type: "dispose-many", ids }] } as PatchMessage;
  expect(writePatchRing(ring, message)).toBe(true);
  structuredClone(message, { transfer: [ids.buffer] });
  expect(ids.byteLength).toBe(0);
  const read = readPatchRing(ring) as PatchMessage;
  expect(read.batch[0]).toEqual({ type: "dispose-many", ids: Float64Array.from([2, 5, 9]) });
});

test("a failed port send leaves no slot and a retry may reuse its sequence", () => {
  const { ring } = createPatchRing();
  const failed = preparePatchRing(patch(1));
  expect(failed).not.toBeNull();
  // The caller's postMessage throws here, before publication.
  expect(readPatchRing(ring)).toBeNull();
  const retry = patch(1);
  expect(writePatchRing(ring, retry)).toBe(true);
  expect(readPatchRing(ring, 1)).toEqual(retry);
});

test("a prepared slot survives the port detaching its disposal buffer", () => {
  const { ring } = createPatchRing();
  const ids = Float64Array.from([2, 5, 9]);
  const message = { ...patch(1), batch: [{ type: "dispose-many", ids }] } as PatchMessage;
  const encoded = preparePatchRing(message)!;
  structuredClone(message, { transfer: [ids.buffer] });
  expect(publishPatchRing(ring, encoded, 1)).toBe(true);
  expect(readPatchRing(ring, 1)).toEqual({
    ...message,
    batch: [{ type: "dispose-many", ids: Float64Array.from([2, 5, 9]) }],
  });
});

test("an oversized batch leaves the slot free for a later small input", () => {
  const { ring } = createPatchRing();
  const large = {
    ...patch(1),
    batch: [{ type: "content", id: 2, changes: { text: "x".repeat(300_000) } }],
  };
  expect(writePatchRing(ring, large as PatchMessage)).toBe(false);
  expect(writePatchRing(ring, patch(2))).toBe(true);
  expect(readPatchRing(ring)).toEqual(patch(2));
});

test("an early patch waits for preceding worker-port messages", () => {
  const { ring } = createPatchRing();
  expect(writePatchRing(ring, patch(3))).toBe(true);
  expect(readPatchRing(ring, 2)).toBeNull();
  expect(readPatchRing(ring, 3)).toEqual(patch(3));
  expect(writePatchRing(ring, patch(4))).toBe(true);
  expect(readPatchRing(ring, 4)).toEqual(patch(4));
});

test("a port copy clears only its own or older slot", () => {
  const { ring } = createPatchRing();
  expect(writePatchRing(ring, patch(4))).toBe(true);
  clearPatchRingThrough(ring, 3);
  expect(readPatchRing(ring, 4)).toEqual(patch(4));
  expect(writePatchRing(ring, patch(5))).toBe(true);
  clearPatchRingThrough(ring, 5);
  expect(readPatchRing(ring)).toBeNull();
});

test("a completed round names the final worker sequence even when its final flush is empty", () => {
  const { ring: first } = createPatchRing();
  const { ring: second } = createPatchRing();
  expect(writePatchRing(first, patch(7))).toBe(true);
  expect(readPatchRing(first, 7)).toEqual(patch(7));
  completePatchRound(first, 3, 7);
  expect(completedPatchRound(first)).toEqual({ round: 3, lastSeq: 7 });
  expect(completedPatchRound(second)).toBeNull();
  closePatchRing(first);
  expect(completedPatchRound(first)).toBeNull();
});
