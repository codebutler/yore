// Renderer-owned window animation operations.
//
// Window policy chooses the operation, target, members, and fallback. The
// renderer owns capture, native animation, and compositor handoff. No native
// node, canvas, stylesheet, or browser event crosses this contract.

import type { WidgetId } from "../../gui/widget-kernel.ts";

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

/** One control's place in a window's panel build sweep. */
export interface PanelBuildStep {
  /** The control (a widget in the arriving window). */
  readonly id: WidgetId;
  /** When it starts, in unscaled ms after the sweep starts. */
  readonly delay: number;
  /** False past the cap: it appears at `delay` without flickering. */
  readonly animate: boolean;
}

/**
 * The panel build for one arriving window, decided by shared policy from the
 * retained widget tree. Values only; the renderer reads each when its
 * realization reaches that moment.
 */
export interface PanelBuild {
  /** Every control the build brings on. The renderer hides them now, before
   *  the arrival is captured, so the frame lands as an empty panel. */
  readonly units: () => readonly WidgetId[];
  /** The sweep: the controls that show, in reading order with their start
   *  offsets. Read when the sweep starts (after the arrival), so controls
   *  built since `units` take part; a held control left out appears at once. */
  readonly steps: () => readonly PanelBuildStep[];
}

export interface WindowRevealOptions {
  /** The panel build for an arriving member, or null when it has none. */
  readonly panelBuild?: (member: WidgetId) => PanelBuild | null;
}

export interface WindowEffectsHost {
  readonly sheet: (
    window: WidgetId,
    target: () => WindowEffectRect,
    direction: WindowEffectDirection,
    onFrame: (progress: number) => void,
  ) => Promise<boolean>;
  readonly hostsEnabled: () => boolean;
  /** Capture live window content before a close action can tear down its program.
   * The returned release discards an unused capture when close is refused. */
  readonly prepareCloseCapture?: (members: readonly WidgetId[]) => Promise<() => void>;
  readonly flip: (
    windows: readonly WidgetId[],
    target: WindowEffectRect,
    direction: WindowEffectDirection,
    onComplete: () => void,
  ) => void;
  readonly genieMinimize: (
    lead: WidgetId,
    target: WindowEffectRect,
    members: readonly WidgetId[],
    onComplete: () => void,
  ) => Promise<boolean>;
  readonly genieRestore: (
    lead: WidgetId,
    target: WindowEffectRect,
    members: readonly WidgetId[],
    onComplete: () => void,
  ) => Promise<boolean>;
  /**
   * Dissolve closing windows away in the given style. `origin` is the
   * control that triggered the close (viewport px); the effect spreads out
   * from it. Without one the front sweeps along the style's own axis.
   */
  readonly dissolve: (
    style: WindowCloseEffect,
    members: readonly WidgetId[],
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
   * `panelBuild` is the panel build: the controls inside are held back so
   * the arrival draws an empty panel, then flicker on one by one in reading
   * order. Policy decides when it applies (a fresh arrival, the interlaced
   * look, no reduced motion) and which controls, in what order; the renderer
   * only hides them and plays `FLICKER_KEYFRAMES` on each. It also runs with
   * hosts off (after the frame's plain arrival), so a caller may ask for it
   * whatever `hostsEnabled` says.
   */
  readonly reveal: (
    members: readonly WidgetId[],
    style?: WindowRevealEffect,
    options?: WindowRevealOptions,
  ) => Promise<boolean>;
  readonly morphResize: (window: WidgetId, apply: () => void) => Promise<void>;
  /**
   * Jelly-mesh live windows for the length of a drag/resize. `windows[0]` is
   * the window under the gesture; any others move rigidly with it (a docked
   * cluster) and wobble as one body with it — one lattice over the group.
   * `grab` pins the nearest lattice point (titlebar drag); `null` pins the
   * origin corner (resize). Returns null when hosts are off or the grabbed
   * window is not wrapped — callers treat that as the normal no-decoration
   * case.
   */
  readonly wobble: (
    windows: readonly WidgetId[],
    grab: { readonly x: number; readonly y: number } | null,
  ) => WindowWobbleGesture | null;
}

/** Handle returned by `wobble` so policy can settle or abort the decoration. */
export interface WindowWobbleGesture {
  readonly release: () => void;
  readonly cancel: () => void;
  readonly anchorAt: (x: number, y: number) => void;
}
