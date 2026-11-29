import { expect, test } from "bun:test";
import { Window } from "../../../gui/toolkit.ts";
import { windowSystem } from "../../../gui/internal/widgets/window.ts";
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

test("tiling a window tells its frame, so a toolbar change keeps the tile", () => {
  const win = new Window();
  const told: boolean[] = [];
  const system = windowSystem(win);
  const setTiled = system.setTiled.bind(system);
  system.setTiled = (tiled) => {
    told.push(tiled);
    return setTiled(tiled);
  };
  windowAnimationState(win).snapRegion = "left";
  windowAnimationState(win).snapRegion = null;
  expect(told).toEqual([true, false]);
  win.dispose();
});

test("clearing a tiled window's state untiles its frame", () => {
  const win = new Window();
  const told: boolean[] = [];
  const system = windowSystem(win);
  const setTiled = system.setTiled.bind(system);
  system.setTiled = (tiled) => {
    told.push(tiled);
    return setTiled(tiled);
  };
  windowAnimationState(win).snapRegion = "left";
  // Closed while tiled: shown again, its frame is no tile's.
  clearWindowAnimationState(win);
  expect(told).toEqual([true, false]);
  expect(windowAnimationState(win).snapRegion).toBeNull();
  win.dispose();
});
