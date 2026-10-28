import { expect, test } from "bun:test";
import type { WidgetId } from "./renderer/types.ts";
import {
  drainWindowFramePatch,
  holdWindowPresentation,
  onWindowPresentationResumed,
  ownFrameEndPatchDrain,
  windowPresentationHeld,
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

test("frame patch drains remain available after the hold expires, until their owner leaves", () => {
  const first = 1004 as WidgetId;
  const second = 1005 as WidgetId;
  let calls = 0;
  const stop = ownFrameEndPatchDrain(first, () => {
    calls++;
    return true;
  });
  const release = holdWindowPresentation(first, performance.now() + 100);
  expect(drainWindowFramePatch(first)).toBe(true);
  expect(drainWindowFramePatch(second)).toBe(false);
  release();
  expect(drainWindowFramePatch(first)).toBe(true);
  const expired = holdWindowPresentation(first, performance.now() - 1);
  expect(windowPresentationHeld(first)).toBe(false);
  expect(drainWindowFramePatch(first)).toBe(true);
  expired();
  stop();
  const another = holdWindowPresentation(first, performance.now() + 100);
  expect(drainWindowFramePatch(first)).toBe(false);
  expect(calls).toBe(3);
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
