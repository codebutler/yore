import { expect, test } from "bun:test";
import { Window } from "../../../gui/toolkit.ts";
import { clearWindowAnimationState, windowAnimationState } from "./window-state.ts";

test("transient window policy lives on the semantic Window and resets with it", () => {
  const win = new Window();
  let cancelled = 0;
  const state = windowAnimationState(win);
  expect(state).toMatchObject({ animating: false, snapRegion: null, preMaxRect: null });
  state.animating = true;
  state.snapRegion = "left";
  state.hideTimer = () => cancelled++;
  // One record per Window: every reader sees the same state.
  expect(windowAnimationState(win)).toBe(state);
  clearWindowAnimationState(win);
  expect(cancelled).toBe(1);
  expect(windowAnimationState(win)).toMatchObject({ animating: false, snapRegion: null });
  clearWindowAnimationState(win);
  win.dispose();
});
