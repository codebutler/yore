// Per-window policy state that must not be stored on the renderer-owned DOM
// node. State follows the semantic Window lifetime across renderer hosts.

import type { Window } from "../../sdk/gui/toolkit.ts";
import type { Dispose } from "../../sdk/platform/lifecycle.ts";
import type { WindowFrameAuthoredGeometry } from "../../sdk/platform/renderer/window-frame-contract.ts";

export interface WindowAnimationState {
  hideTimer: Dispose | null;
  preMaxRect: Pick<WindowFrameAuthoredGeometry, "left" | "top" | "width" | "height"> | null;
}

const states = new WeakMap<Window, WindowAnimationState>();

export function windowAnimationState(win: Window): WindowAnimationState {
  let state = states.get(win);
  if (!state) {
    state = { hideTimer: null, preMaxRect: null };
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
