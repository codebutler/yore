import { expect, test } from "bun:test";
import type { WidgetId } from "./renderer/types.ts";
import {
  holdWindowPresentation,
  onWindowPresentationResumed,
  windowPresentationHeld,
} from "./window-work.ts";

test("presentation holds are per window and resume only after the last lease", () => {
  const first = 1001 as WidgetId;
  const second = 1002 as WidgetId;
  let resumed = 0;
  const stop = onWindowPresentationResumed(first, () => resumed++);
  const releaseA = holdWindowPresentation(first);
  const releaseB = holdWindowPresentation(first);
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
