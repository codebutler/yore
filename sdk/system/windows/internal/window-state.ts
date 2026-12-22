// Per-window policy state that must not be stored on the renderer-owned DOM
// node. State follows the semantic Window lifetime across renderer hosts.

import type { Window } from "../../../gui/toolkit.ts";
import { signal } from "../../../std/signal.ts";
import type { Dispose } from "../../../platform/lifecycle.ts";
import type { WindowFrameAuthoredGeometry } from "../../../platform/renderer/window-frame-contract.ts";
import { windowSystem } from "../../../gui/internal/widgets/window.ts";

export interface WindowAnimationState {
  hideTimer: Dispose | null;
  animating: boolean;
  /** It is moving to another size: maximized, tiled, or put back. */
  morphing: boolean;
  /** The region the window is tiled to, or null. A reactive read: a menu row
   *  that marks the current tile follows it. */
  snapRegion: string | null;
  /** It covers its whole screen (a film, a game), the taskbar too: it is not
   *  fitted to the room there is. */
  coversScreen: boolean;
  /** Set for another program's window with a sheet on it: how tall the
   *  titlebar it draws is. It dims what is under the sheet itself. */
  client: { readonly titlebar: number } | null;
  preMaxRect: Pick<WindowFrameAuthoredGeometry, "left" | "top" | "width" | "height"> | null;
}

const states = new WeakMap<Window, WindowAnimationState>();

export function windowAnimationState(win: Window): WindowAnimationState {
  let state = states.get(win);
  if (!state) {
    const region = signal<string | null>(null);
    state = {
      hideTimer: null,
      preMaxRect: null,
      animating: false,
      morphing: false,
      coversScreen: false,
      client: null,
      get snapRegion() {
        return region.get();
      },
      set snapRegion(value) {
        region.set(value);
        // The window keeps a tiled frame when its toolbar comes or goes.
        windowSystem(win).setTiled(value !== null);
      },
    };
    states.set(win, state);
  }
  return state;
}

export function clearWindowAnimationState(win: Window): void {
  const state = states.get(win);
  if (!state) return;
  state.hideTimer?.();
  // Through the setter, so the frame stops treating itself as tiled: a
  // window closed while tiled and shown again is no tile's.
  if (state.snapRegion !== null) state.snapRegion = null;
  states.delete(win);
}
