// Renderer-neutral floating-layer geometry and z-band vocabulary.
//
// Retained widgets of kind `popover` are portaled to the document boundary
// by the renderer and stamped `yore-popup`. That class is load-bearing: the
// window manager, desktop, drag/drop, Start menu, and crosshair guards treat
// it as system floater chrome. The standalone menu engine keeps its historic
// `yore-context-menu` host class; new retained floaters should use the
// `popover` kind instead of inventing another host class.
//
// Stacking is entirely z-band based: windowBase < alwaysOnTop < dockGuide <
// modal < taskbar < dialog < menu, numbered by the one desktop table in
// sdk/platform/z-bands.ts. There is no native <dialog> top layer. Escape is
// independently arbitrated by sdk/system/keyboard.ts's LIFO broker, so a transient
// floater opened from a dialog consumes the first Escape and the dialog gets
// the next one.

import { flagLog } from "../../platform/perf-debug.ts";
import { desktopWorkArea, type DesktopRect } from "../../platform/desktop-area.ts";
import { primaryScreen, screenOf, screens } from "../../platform/screens.ts";
import type { FloatingArea, UiEnvironment } from "../../platform/ui-environment.ts";
import type { WidgetNode } from "../widget-kernel.ts";
import { Z_LAYERS } from "../../platform/z-bands.ts";

/** The bands a toolkit floating layer may sit in. */
export type ZBand =
  | "desktop"
  | "sticky"
  | "windowBase"
  | "alwaysOnTop"
  | "dockGuide"
  | "modal"
  | "taskbar"
  | "dialog"
  | "menu";

/** The toolkit's view of the desktop z table — numbers come from
 *  `Z_LAYERS`, never from here. */
export const Z_BANDS: Readonly<Record<ZBand, number>> = Object.freeze({
  desktop: Z_LAYERS.desktop,
  sticky: Z_LAYERS.sticky,
  windowBase: Z_LAYERS.windowBase,
  alwaysOnTop: Z_LAYERS.alwaysOnTop,
  dockGuide: Z_LAYERS.dockGuide,
  modal: Z_LAYERS.modal,
  taskbar: Z_LAYERS.taskbar,
  dialog: Z_LAYERS.dialog,
  menu: Z_LAYERS.menu,
});

export const EDGE_MARGIN = 8;

/** Viewport widths narrower than this use in-place submenu drill-down rather
 *  than side-by-side flyouts that would overlap the parent menu. */
export const NARROW_MENU_WIDTH = 480;

/** Whether a menu in this viewport should navigate submenus in-place inside a
 *  single card instead of opening overlapping side flyouts. */
export function usesDrillDownSubmenu(viewportWidth: number, touchOrMobile: boolean): boolean {
  return touchOrMobile || viewportWidth < NARROW_MENU_WIDTH;
}

/** Maximum menu card width that still leaves `margin` on both viewport edges. */
export function clampMenuMaxWidth(viewportWidth: number, margin = EDGE_MARGIN): number {
  return Math.max(120, viewportWidth - 2 * margin);
}

/** How far a floating layer (a popover, a menu) slides out of its anchor as
 *  it opens and back as it closes, and for how long. */
export const SLIDE_PX = 8;
export const SLIDE_MS = 120;

/** Where a floating layer placed at `placed` slides in from: toward the
 *  anchor it opened out of. Below it, from above (it drops down); above it,
 *  from below (it rises); beside it, from that side; overlapping it (a
 *  centred dialog), nowhere — it only fades. Read from where it landed, so a
 *  flipped layer slides the way it went. A point anchor is a zero-size box. */
export function slideFrom(
  anchor: Bounds,
  placed: Bounds,
  distance = SLIDE_PX,
): { readonly x: number; readonly y: number } {
  const from =
    placed.top >= anchor.bottom - 1
      ? { x: 0, y: -distance }
      : placed.bottom <= anchor.top + 1
        ? { x: 0, y: distance }
        : placed.left >= anchor.right - 1
          ? { x: -distance, y: 0 }
          : placed.right <= anchor.left + 1
            ? { x: distance, y: 0 }
            : { x: 0, y: 0 };
  // localStorage["yore.gui.floatingLayerDebug"] = "1" traces each chosen
  // direction for popovers, menus, and listboxes ([gui-floating-layer]).
  flagLog("yore.gui.floatingLayerDebug", "gui-floating-layer", { anchor, placed, from });
  return from;
}

/** A box on the screen by its edges, in desktop pixels: where a menu or
 *  popover hangs from, where the caret is.
 *  @wren-name ScreenBounds */
export interface Bounds {
  /** The left edge, in client pixels. */
  readonly left: number;
  /** The top edge, in client pixels. */
  readonly top: number;
  /** The right edge, in client pixels. */
  readonly right: number;
  /** The bottom edge, in client pixels. */
  readonly bottom: number;
}

export type Placement =
  | "bottom-start"
  | "bottom-end"
  | "top-start"
  | "right-start"
  | "left-start"
  | "center";

export interface Viewport {
  readonly width: number;
  readonly height: number;
  /** `FloatingArea.most`. */
  readonly most?: { readonly width: number; readonly height: number };
}

/** The largest a floating layer in `viewport` may be. */
export const largestIn = ({ width, height, most }: Viewport, margin = EDGE_MARGIN) => ({
  width: Math.max(0, Math.min(width, most?.width ?? width) - 2 * margin),
  height: Math.max(0, Math.min(height, most?.height ?? height) - 2 * margin),
});

/** Flip and clamp a floating layer around an anchor while preserving an
 *  `EDGE_MARGIN` viewport gutter. Pure value geometry; no renderer access. */
export function computePlacement(
  anchor: Bounds,
  popW: number,
  popH: number,
  placement: Placement,
  viewport: Viewport,
  margin = EDGE_MARGIN,
): { left: number; top: number } {
  let left: number;
  let top: number;

  switch (placement) {
    case "center":
      left = (viewport.width - popW) / 2;
      top = (viewport.height - popH) / 2;
      break;
    case "right-start":
      left = anchor.right;
      top = anchor.top;
      if (left + popW > viewport.width - margin && anchor.left - popW >= margin) {
        left = anchor.left - popW;
      }
      break;
    case "left-start":
      left = anchor.left - popW;
      top = anchor.top;
      if (left < margin && anchor.right + popW <= viewport.width - margin) {
        left = anchor.right;
      }
      break;
    case "top-start":
      left = anchor.left;
      top = anchor.top - popH;
      if (top < margin && anchor.bottom + popH <= viewport.height - margin) {
        top = anchor.bottom;
      }
      break;
    case "bottom-end":
    case "bottom-start":
    default:
      left = placement === "bottom-end" ? anchor.right - popW : anchor.left;
      top = anchor.bottom;
      if (top + popH > viewport.height - margin && anchor.top - popH >= margin) {
        top = anchor.top - popH;
      }
      break;
  }

  if (popW <= viewport.width - 2 * margin) {
    left = Math.min(Math.max(left, margin), viewport.width - popW - margin);
  } else {
    left = margin;
  }
  if (popH <= viewport.height - 2 * margin) {
    top = Math.min(Math.max(top, margin), viewport.height - popH - margin);
  } else {
    top = margin;
  }

  return { left, top };
}

/** The least room (px) a capped floating layer is squeezed into beside its
 *  anchor: a few rows. With less on both sides it covers the anchor. */
export const MIN_FLOATING_ROOM = 96;

/** Where a floating layer goes, and how tall it may be there. */
export interface FloatingFit {
  readonly left: number;
  readonly top: number;
  /** The height it is capped at (its rows scroll), or null when it fits whole. */
  readonly maxHeight: number | null;
  /** Which side of the anchor it landed on. */
  readonly side: "below" | "above" | "right" | "left" | "center";
}

/**
 * Places a floating layer (a menu, a drop-down, a submenu, a popover) of
 * natural size `popW`×`popH` around `anchor`, inside `viewport` less a
 * `margin` gutter, and says how tall it may be.
 *
 * Above/below placements open on the preferred side when the layer fits
 * there, else on the other side when it fits there, else on the side with
 * more room, capped to that room: it never covers its anchor and never
 * leaves the viewport, and a long list scrolls instead. Beside placements
 * (a submenu, `right-start`/`left-start`) flip sideways as `computePlacement`
 * does, line up with the anchor's top, shift up to stay on screen and are
 * capped at the viewport's height. A point anchor is a zero-size box.
 *
 * Pure value geometry: every renderer realizes the result the same way
 * (`maxH` + `scrollY` on the layer's frame).
 */
export function fitFloating(
  anchor: Bounds,
  popW: number,
  popH: number,
  placement: Placement,
  viewport: Viewport,
  margin = EDGE_MARGIN,
): FloatingFit {
  const usable = largestIn(viewport, margin).height;
  const fitWidth = (preferred: number): number =>
    popW <= viewport.width - 2 * margin
      ? Math.min(Math.max(preferred, margin), viewport.width - popW - margin)
      : margin;

  if (placement === "center") {
    const h = Math.min(popH, usable);
    return {
      left: fitWidth((viewport.width - popW) / 2),
      top: Math.max(margin, (viewport.height - h) / 2),
      maxHeight: popH > usable ? usable : null,
      side: "center",
    };
  }

  if (placement === "right-start" || placement === "left-start") {
    let left = placement === "right-start" ? anchor.right : anchor.left - popW;
    if (placement === "right-start") {
      if (left + popW > viewport.width - margin && anchor.left - popW >= margin)
        left = anchor.left - popW;
    } else if (left < margin && anchor.right + popW <= viewport.width - margin) {
      left = anchor.right;
    }
    left = fitWidth(left);
    const h = Math.min(popH, usable);
    const top = Math.min(Math.max(anchor.top, margin), viewport.height - margin - h);
    return {
      left,
      top: Math.max(margin, top),
      maxHeight: popH > usable ? usable : null,
      side: left >= anchor.right - 1 ? "right" : "left",
    };
  }

  // Above or below.
  const below = Math.min(usable, Math.max(0, viewport.height - margin - anchor.bottom));
  const above = Math.min(usable, Math.max(0, anchor.top - margin));
  const preferBelow = placement !== "top-start";
  const first = preferBelow ? below : above;
  const second = preferBelow ? above : below;
  let onBelow: boolean;
  if (popH <= first) onBelow = preferBelow;
  else if (popH <= second) onBelow = !preferBelow;
  else onBelow = second > first ? !preferBelow : preferBelow;
  const room = onBelow ? below : above;
  const left = fitWidth(placement === "bottom-end" ? anchor.right - popW : anchor.left);
  if (popH > room && room < MIN_FLOATING_ROOM) {
    // Neither side has room for a few rows (a tall anchor, a short pane):
    // it lies over its anchor instead, on screen, capped at the viewport.
    const h = Math.min(popH, usable);
    const at = onBelow ? anchor.bottom : anchor.top - h;
    return {
      left,
      top: Math.max(margin, Math.min(at, viewport.height - margin - h)),
      maxHeight: popH > usable ? usable : null,
      side: onBelow ? "below" : "above",
    };
  }
  const h = Math.min(popH, room);
  // An anchor partly off the viewport still leaves the layer on it.
  const top = Math.max(
    margin,
    Math.min(onBelow ? anchor.bottom : anchor.top - h, viewport.height - margin - h),
  );

  return {
    left,
    top,
    maxHeight: popH > room ? room : null,
    side: onBelow ? "below" : "above",
  };
}

/** The box of `bounds`, as the desktop's areas take it. */
export function boundsRect(bounds: Bounds): DesktopRect {
  const { left, top, right, bottom } = bounds;
  return { left, top, width: right - left, height: bottom - top };
}

/** Where the floating root `root` may lie, in its own coordinates: the
 *  host's area for it (`geometry.floatingArea`), else the viewport at
 *  (0, 0). Placement works inside it, so a host whose roots do not start at
 *  the viewport's corner keeps them on its screen. On a desktop of several
 *  screens it is the one the anchor is on, and the taskbar's part of it is
 *  left free (`besideTaskbar`). */
export function floatingArea(
  root: WidgetNode,
  environment: UiEnvironment,
  anchor?: Bounds | null,
): FloatingArea {
  const { geometry } = environment.services;
  const hosted = geometry.floatingArea?.(root);
  if (hosted) return hosted;
  const at = anchor ? boundsRect(anchor) : undefined;
  return besideTaskbar(screenAt(at, geometry.read()), desktopWorkArea(at), at);
}

function screenAt(at: DesktopRect | undefined, viewport: Viewport): DesktopRect {
  const all = screens();
  if (all.length > 1) return at ? screenOf(at, all) : primaryScreen();
  return { left: 0, top: 0, width: viewport.width, height: viewport.height };
}

/** The part of `screen` a floating layer opened at `at` may use: what the
 *  taskbar leaves of it (`work`), or all of it for what is opened from the
 *  taskbar itself, whose menus lie over it. */
export function besideTaskbar(
  screen: DesktopRect,
  work: DesktopRect | null,
  at?: DesktopRect,
): DesktopRect {
  if (!work) return screen;
  // A point counts as the pixel it is in.
  const within = (from: number, length: number, start: number, size: number) =>
    from < start + size && from + Math.max(1, length) > start;
  if (
    at &&
    !(
      within(at.left, at.width, work.left, work.width) &&
      within(at.top, at.height, work.top, work.height)
    )
  )
    return screen;
  const left = Math.max(screen.left, work.left);
  const top = Math.max(screen.top, work.top);
  const width = Math.min(screen.left + screen.width, work.left + work.width) - left;
  const height = Math.min(screen.top + screen.height, work.top + work.height) - top;
  return width > 0 && height > 0 ? { left, top, width, height } : screen;
}
