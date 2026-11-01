import { expect, test } from "bun:test";
import type { WidgetId } from "./renderer/types.ts";
import {
  drainHeldWindowPatch,
  drainWindowFramePatch,
  holdWindowPresentation,
  onWindowPresentationResumed,
  ownFrameEndPatchDrain,
  windowPresentationHeld,
  windowFramePatchPending,
} from "./window-work.ts";

test("presentation holds are per window and resume only after the last lease", () => {
  const first = 1001 as WidgetId;
  const second = 1002 as WidgetId;
  let resumed = 0;
  const stop = onWindowPresentationResumed(first, () => resumed++);
  const now = performance.now();
  const releaseA = holdWindowPresentation(first, now + 12);
  const releaseB = holdWindowPresentation(first, now + 20);
  expect(windowPresentationHeld(first)).toBe(true);
  expect(windowPresentationHeld(second)).toBe(false);
  releaseA();
  expect(windowPresentationHeld(first)).toBe(true);
  expect(resumed).toBe(0);
  releaseB();
  releaseB();
  expect(windowPresentationHeld(first)).toBe(false);
  expect(resumed).toBe(1);
  stop();
});

test("frame-end patch drains are scoped to an active hold and their owner", () => {
  const first = 1004 as WidgetId;
  const second = 1005 as WidgetId;
  let calls = 0;
  const stop = ownFrameEndPatchDrain(first, () => {
    calls++;
    return true;
  });
  const release = holdWindowPresentation(first, performance.now() + 100);
  expect(drainHeldWindowPatch(first)).toBe(true);
  expect(drainHeldWindowPatch(second)).toBe(false);
  release();
  expect(drainHeldWindowPatch(first)).toBe(false);
  stop();
  const another = holdWindowPresentation(first, performance.now() + 100);
  expect(drainHeldWindowPatch(first)).toBe(false);
  expect(calls).toBe(1);
  another();
});

test("an expired lease is ignored at paint time even before its timer runs", () => {
  const id = 1003 as WidgetId;
  let resumed = 0;
  const stop = onWindowPresentationResumed(id, () => resumed++);
  const release = holdWindowPresentation(id, 112);
  expect(windowPresentationHeld(id, 111.999)).toBe(true);
  expect(windowPresentationHeld(id, 112)).toBe(false);
  expect(resumed).toBe(0);
  release();
  expect(resumed).toBe(1);
  stop();
});

test("frame-end drain can read an owner's patch after the hold expires", () => {
  const id = 1006 as WidgetId;
  let reads = 0;
  let pending = true;
  const stop = ownFrameEndPatchDrain(
    id,
    () => {
      reads++;
      pending = false;
      return true;
    },
    () => pending,
  );
  expect(drainHeldWindowPatch(id)).toBe(false);
  expect(windowFramePatchPending(id)).toBe(true);
  expect(drainWindowFramePatch(id)).toBe(true);
  expect(reads).toBe(1);
  expect(windowFramePatchPending(id)).toBe(false);
  stop();
  expect(windowFramePatchPending(id)).toBe(false);
  expect(drainWindowFramePatch(id)).toBe(false);
});
