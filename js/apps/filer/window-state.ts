// Filer's per-window navigation state. Keep app policy state keyed by the
// platform window handle instead of storing private expandos on the renderer's
// host element.

import type { WindowHandle } from "../../../sdk/platform/window.ts";

export interface FilerWindowState {
  currentId: string | null;
  currentPath: string | null;
  selectedPaths: Set<string>;
}

const states = new WeakMap<WindowHandle, FilerWindowState>();

export function filerWindowState(handle: WindowHandle): FilerWindowState {
  let state = states.get(handle);
  if (!state) {
    state = { currentId: null, currentPath: null, selectedPaths: new Set<string>() };
    states.set(handle, state);
  }
  return state;
}

export function clearFilerWindowState(handle: WindowHandle): void {
  states.delete(handle);
}
