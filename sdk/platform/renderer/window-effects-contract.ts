// Renderer-owned window animation operations.
//
// Window policy chooses the operation, target, members, and fallback. The
// renderer owns capture, native animation, and compositor handoff. No native
// node, canvas, stylesheet, or browser event crosses this contract.

import type { WindowHandle } from "../window.ts";

export interface WindowEffectsCompositor {
  readonly hostsEnabled: () => boolean;
  readonly screenHost: () => HTMLCanvasElement | null;
  readonly windowHost: (window: WindowHandle) => HTMLCanvasElement | null;
  readonly skip: (
    window: WindowHandle,
    skipped: boolean,
    options?: { readonly hide?: boolean; readonly interactive?: boolean },
  ) => void;
  readonly shadow: (window: WindowHandle) => {
    readonly dx: number;
    readonly dy: number;
    readonly rgba: readonly [number, number, number, number];
  } | null;
  readonly animationDuration: (baseMs: number) => number;
}

export interface WindowEffectRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export type WindowEffectDirection = "minimize" | "restore";

/**
 * The close-window dissolve looks. `burn` is Compiz's fire; `dust` turns the
 * window to dust that blows away. Policy (`js/window-effects/prefs.ts`)
 * adds `none` on top of this as the user's off switch.
 */
export type WindowCloseEffect = "burn" | "dust";

export interface WindowEffectsHost {
  readonly hostsEnabled: () => boolean;
  readonly minimizeTarget: (window: WindowHandle) => WindowEffectRect | null;
  readonly clearMinimizeTarget: (window: WindowHandle) => void;
  readonly flip: (
    windows: readonly WindowHandle[],
    target: WindowEffectRect,
    direction: WindowEffectDirection,
    onComplete: () => void,
  ) => void;
  readonly genieMinimize: (
    lead: WindowHandle,
    target: WindowEffectRect,
    members: readonly WindowHandle[],
    onComplete: () => void,
  ) => Promise<boolean>;
  readonly genieRestore: (
    lead: WindowHandle,
    target: WindowEffectRect,
    members: readonly WindowHandle[],
    onComplete: () => void,
  ) => Promise<boolean>;
  /**
   * Dissolve closing windows away in the given style. `origin` is the
   * control that triggered the close (viewport px); the effect spreads out
   * from it. Without one the front sweeps along the style's own axis.
   */
  readonly dissolve: (
    style: WindowCloseEffect,
    members: readonly WindowHandle[],
    origin?: WindowEffectRect | null,
  ) => void;
  readonly morphResize: (window: WindowHandle, apply: () => void) => Promise<void>;
  /**
   * Jelly-mesh a live window for the length of a drag/resize. `grab` pins the
   * nearest lattice point (titlebar drag); `null` pins the origin corner
   * (resize). Returns null when hosts are off or the window is not wrapped —
   * callers treat that as the normal no-decoration case.
   */
  readonly wobble: (
    window: WindowHandle,
    grab: { readonly x: number; readonly y: number } | null,
  ) => WindowWobbleGesture | null;
  readonly compositor?: WindowEffectsCompositor;
}

/** Handle returned by `wobble` so policy can settle or abort the decoration. */
export interface WindowWobbleGesture {
  readonly release: () => void;
  readonly cancel: () => void;
  readonly anchorAt: (x: number, y: number) => void;
}
