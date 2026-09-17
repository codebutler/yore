// Per-window policy state that must not be stored on the renderer-owned DOM
// node. The WindowHandle is interned, so this map has the same identity and
// lifetime as the corresponding window while keeping policy data out of the
// platform element.

import type { WindowHandle } from "../../sdk/platform/window.ts";
import type { WindowFrameAuthoredGeometry } from "../../sdk/platform/renderer/window-frame-contract.ts";

export interface WindowAnimationState {
  hideTimer: ReturnType<typeof setTimeout> | null;
  preMaxRect: Pick<WindowFrameAuthoredGeometry, "left" | "top" | "width" | "height"> | null;
}

const states = new WeakMap<WindowHandle, WindowAnimationState>();

export function windowAnimationState(handle: WindowHandle): WindowAnimationState {
  let state = states.get(handle);
  if (!state) {
    state = { hideTimer: null, preMaxRect: null };
    states.set(handle, state);
  }
  return state;
}

export function clearWindowAnimationState(handle: WindowHandle): void {
  const state = states.get(handle);
  if (!state) return;
  if (state.hideTimer) clearTimeout(state.hideTimer);
  states.delete(handle);
}
