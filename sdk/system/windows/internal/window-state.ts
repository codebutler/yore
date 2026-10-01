// Per-window policy state that must not be stored on the renderer-owned DOM
// node. State follows the semantic Window lifetime across renderer hosts.

import type { Window } from "../../../gui/toolkit.ts";
import type { Dispose } from "../../../platform/lifecycle.ts";
import type { WindowFrameAuthoredGeometry } from "../../../platform/renderer/window-frame-contract.ts";

export interface WindowAnimationState {
  hideTimer: Dispose | null;
  animating: boolean;
  snapRegion: string | null;
  preMaxRect: Pick<WindowFrameAuthoredGeometry, "left" | "top" | "width" | "height"> | null;
}

const states = new WeakMap<Window, WindowAnimationState>();

export function windowAnimationState(win: Window): WindowAnimationState {
  let state = states.get(win);
  if (!state) {
    state = { hideTimer: null, preMaxRect: null, animating: false, snapRegion: null };
    states.set(win, state);
  }
  return state;
}

export function clearWindowAnimationState(win: Window): void {
  const state = states.get(win);
  if (!state) return;
  state.hideTimer?.();
  states.delete(win);
}
