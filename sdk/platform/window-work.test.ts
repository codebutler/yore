import { expect, test } from "bun:test";
import type { WidgetId } from "./renderer/types.ts";
import {
  holdWindowPresentation,
  onWindowPresentationResumed,
  withWorkerWindowPatch,
  workerWindowPatchSource,
  windowPresentationHeld,
} from "./window-work.ts";

test("a worker patch source is scoped through nested and throwing applies", () => {
  const first = 2001 as WidgetId;
  const second = 2002 as WidgetId;
  expect(workerWindowPatchSource()).toBeNull();
  expect(
    withWorkerWindowPatch(first, () => {
      expect(workerWindowPatchSource()).toBe(first);
      expect(withWorkerWindowPatch(second, () => workerWindowPatchSource())).toBe(second);
      expect(workerWindowPatchSource()).toBe(first);
      return first;
    }),
  ).toBe(first);
  expect(() =>
    withWorkerWindowPatch(first, () => {
      throw new Error("apply failed");
    }),
  ).toThrow("apply failed");
  expect(workerWindowPatchSource()).toBeNull();
});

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
