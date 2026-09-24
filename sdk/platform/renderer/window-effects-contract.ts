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
  /**
   * Run `fn` right after each successful paint of the window's host — the one
   * moment its bitmap is guaranteed current. Returns the unsubscribe.
   */
  readonly onHostPainted: (window: WindowHandle, fn: () => void) => () => void;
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
 * The close-window looks. `fade` is the plain fade-out with a slight
 * backward tilt (and, reversed, how every window arrives — see `reveal`);
 * `burn` is Compiz's fire; `dust` turns the window to dust that blows away;
 * `wipe` is a CRT switching off — collapse to a bright line, then a dot.
 */
export type WindowCloseEffect = "fade" | "burn" | "dust" | "wipe";

/**
 * The arrival looks. `fade` is the close fade's tilt in reverse; `interlace`
 * opens the window in interlaced bands from its vertical center.
 */
export type WindowRevealEffect = "fade" | "interlace";

export interface WindowRevealOptions {
  /** Hold the window's controls back and flicker them in after the frame. */
  readonly staggerContents?: boolean;
}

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
  /**
   * Play an arrival over windows that just became visible — by default the
   * fade's tilt in reverse (they arrive tipped back and clear, settling flat
   * as they fill in); `style` picks another look. The live windows are
   * omitted from the composite for the run. Resolves true once at least one
   * window played; false when hosts are off or nothing could be captured
   * (the caller has nothing to undo either way).
   *
   * `staggerContents` is the Cyber FX panel build: the controls inside are
   * held back so the arrival draws an empty panel, then flicker on one by
   * one in reading order. It also runs with hosts off (after the frame's
   * plain fade-in), so a caller may ask for it whatever `hostsEnabled` says.
   */
  readonly reveal: (
    members: readonly WindowHandle[],
    style?: WindowRevealEffect,
    options?: WindowRevealOptions,
  ) => Promise<boolean>;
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
