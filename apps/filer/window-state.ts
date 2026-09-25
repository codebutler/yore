// Filer's per-window navigation state. Keep app policy state keyed by the
// platform window handle instead of storing private expandos on the renderer's
// host element.

import type { Window } from "../../../sdk/gui/toolkit.ts";

export interface FilerWindowState {
  currentId: string | null;
  currentPath: string | null;
  selectedPaths: Set<string>;
}

const states = new WeakMap<Window, FilerWindowState>();

export function filerWindowState(window: Window): FilerWindowState {
  let state = states.get(window);
  if (!state) {
    state = { currentId: null, currentPath: null, selectedPaths: new Set<string>() };
    states.set(window, state);
  }
  return state;
}

export function clearFilerWindowState(window: Window): void {
  states.delete(window);
}
