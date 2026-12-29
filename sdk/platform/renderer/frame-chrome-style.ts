// How a window's frame state changes the look of its chrome parts: an
// inactive titlebar loses its stripes, a paper window's titlebar stripes
// harder while active, an unsaved window's close button turns red, and a
// client-decorated (CSD) guest window hides the host's titlebar and grip.
// Both renderers resolve each part's style and then apply this, so the
// frame states look the same in DOM and Skia.

import {
  FRAME_DEFAULTS,
  FRAME_INACTIVE_PAINT,
  FRAME_MOBILE_SEPARATOR,
  FRAME_PAPER,
  FRAME_SHEET_SHADOWS,
  FRAME_UNSAVED_CLOSE,
} from "./frame-defaults.ts";

/** The mark a window control shows (on hover, or always on a touch
 *  dialog's close): a glyph from FRAME_CONTROL_PATHS inset `inset` px from
 *  the control's border box, or one or two rules (FRAME_CONTROL_RULE). */
export interface FrameControlMark {
  readonly shape: "close" | "maximize" | "rule-bottom" | "rule-middle" | "rule-double";
  readonly inset: number;
  /** The mark's colour; `inherit` is the control's own colour. */
  readonly color: ThemeColor;
  readonly alwaysShown: boolean;
}

/** What a window control's mark looks like under the frame's state. */
export function frameControlMark(
  kind: WidgetKind,
  frame: {
    readonly unsaved: boolean;
    readonly paper: boolean;
    readonly collapsed: boolean;
    readonly touchDialog: boolean;
  },
): FrameControlMark | null {
  const inherit = { token: "inherit" } as const;
  switch (kind) {
    case "window-close":
      return {
        shape: "close",
        inset: frame.touchDialog ? 9 : 1,
        color: frame.unsaved
          ? FRAME_UNSAVED_CLOSE.mark
          : frame.paper
            ? FRAME_PAPER.closeMark
            : { token: "foreground", opacity: 1 },
        alwaysShown: frame.touchDialog,
      };
    case "window-maximize":
      return { shape: "maximize", inset: 2, color: inherit, alwaysShown: false };
    case "window-minimize":
      return { shape: "rule-bottom", inset: 0, color: inherit, alwaysShown: false };
    case "window-collapse":
      return {
        shape: frame.collapsed ? "rule-double" : "rule-middle",
        inset: 0,
        color: inherit,
        alwaysShown: false,
      };
    default:
      return null;
  }
}
import type { LayoutState, PaintState, ThemeColor, WidgetKind } from "./types.ts";
import { presenceTarget } from "./window-presence.ts";
import {
  windowFramePartPresentation,
  type ClientDecoration,
  type WindowFrameOptions,
} from "./window-frame-contract.ts";

export interface FrameChromeEnvironment {
  readonly options: Pick<WindowFrameOptions, "paper" | "dialog" | "sheet">;
  /** The accepted active state; undefined before the frame has one. */
  readonly active: boolean | undefined;
  readonly unsaved: boolean;
  readonly clientDecorated: ClientDecoration;
  /** Maximized. The frame keeps its edge and shadow: a maximized frame's
   *  geometry puts them just past the working area (maximizedRect in
   *  sdk/system/windows/internal/index.ts). */
  readonly maximized?: boolean;
  /** Collapsed to its titlebar. */
  readonly collapsed?: boolean;
  /** A dialog on a phone: its close mark always shows, larger. */
  readonly touchDialog?: boolean;
  /** On a phone, the rule between it and the window above it in a stacked
   *  group (null: none). */
  readonly separator?: "subtle" | "strong" | null;
}

/** The frame's own look under its state, the base its authored style
 *  resolves over: no chrome for a client-decorated
 *  guest but the shadow it leaves to the desktop, and the
 *  settled inactive opacity (a renderer whose fade owns the frame's opacity
 *  leaves that out). */
export function frameRootBase(frame: FrameChromeEnvironment): {
  layout: LayoutState;
  paint: PaintState;
} {
  const { alpha } = presenceTarget({
    visible: true,
    active: frame.active,
    dialog: !!frame.options.dialog,
  });
  const opacity = alpha < 1 ? { opacity: alpha } : {};
  if (frame.clientDecorated) {
    const { shadow } = FRAME_DEFAULTS.paint;
    return {
      layout: FRAME_DEFAULTS.layout,
      paint: { ...(frame.clientDecorated === "no-shadow" ? { shadow } : {}), ...opacity },
    };
  }
  if (frame.options.sheet) {
    const { shadow: _shadow, ...paint } = FRAME_DEFAULTS.paint;
    return {
      layout: FRAME_DEFAULTS.layout,
      paint: { ...paint, shadows: FRAME_SHEET_SHADOWS, ...opacity },
    };
  }
  return {
    layout: FRAME_DEFAULTS.layout,
    paint: { ...FRAME_DEFAULTS.paint, ...opacity },
  };
}

/** What the frame state sets over the window's authored look: a phone
 *  stack's separator rule above a window (the phone frame authors no edge). */
export function frameRootOverride(frame: FrameChromeEnvironment): PaintState {
  if (!frame.separator) return {};
  return {
    borderTop: { width: 1, pattern: "solid", color: FRAME_MOBILE_SEPARATOR[frame.separator] },
  };
}

/** Whether a widget kind is frame chrome whose look follows the frame state. */
export function isFrameChromeKind(kind: WidgetKind): boolean {
  return (
    kind === "window-titlebar" ||
    kind === "window-title" ||
    kind === "window-resize" ||
    kind === "window-collapse" ||
    kind === "window-close"
  );
}

/** A frame part's resolved style under the frame's state. `pressed`: the
 *  part is being pressed (the unsaved close button darkens). */
export function frameChromeStyle(
  kind: WidgetKind,
  resolved: { readonly layout: LayoutState; readonly paint: PaintState },
  frame: FrameChromeEnvironment,
  pressed: boolean,
): { layout: LayoutState; paint: PaintState } {
  let layout = resolved.layout;
  let paint = resolved.paint;
  if (kind === "window-titlebar" || kind === "window-resize" || kind === "window-collapse") {
    const projected = windowFramePartPresentation(
      frame.options,
      { active: frame.active ?? false },
      kind,
    );
    if (projected.hidden) layout = { ...layout, hidden: true };
    if (frame.clientDecorated && (kind === "window-titlebar" || kind === "window-resize"))
      layout = { ...layout, hidden: true };
    // A collapsed or maximized window cannot be resized from its grip.
    if (kind === "window-resize" && (frame.collapsed || frame.maximized))
      layout = { ...layout, hidden: true };
    if (projected.opacity !== undefined || projected.pointerEvents !== undefined)
      paint = {
        ...paint,
        ...(projected.opacity === undefined ? {} : { opacity: projected.opacity }),
        ...(projected.pointerEvents === undefined
          ? {}
          : { pointerEvents: projected.pointerEvents }),
      };
  }
  if (kind === "window-close" && frame.unsaved)
    paint = {
      ...paint,
      background: pressed ? FRAME_UNSAVED_CLOSE.pressedBackground : FRAME_UNSAVED_CLOSE.background,
    };
  if (
    frame.active === false &&
    !frame.options.dialog &&
    (kind === "window-titlebar" || kind === "window-title")
  )
    paint = { ...paint, ...FRAME_INACTIVE_PAINT };
  if (frame.active === true && frame.options.paper === true && kind === "window-titlebar")
    paint = { ...paint, ...FRAME_PAPER.activeTitlebar };
  return { layout, paint };
}
