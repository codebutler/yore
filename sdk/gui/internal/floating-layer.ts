// Renderer-neutral floating-layer geometry and z-band vocabulary.
//
// Retained widgets of kind `popover` are portaled to the document boundary
// by the renderer and stamped `yore-popup`. That class is load-bearing: the
// window manager, desktop, drag/drop, Start menu, and crosshair guards treat
// it as system floater chrome. The standalone menu engine keeps its historic
// `yore-context-menu` host class; new retained floaters should use the
// `popover` kind instead of inventing another host class.
//
// Stacking is entirely z-band based: windowBase < alwaysOnTop < modal <
// taskbar < dialog < menu. There is no native <dialog> top layer. Escape is
// independently arbitrated by sdk/system/keyboard.ts's LIFO broker, so a transient
// floater opened from a dialog consumes the first Escape and the dialog gets
// the next one.

export type ZBand =
  | "desktop"
  | "sticky"
  | "windowBase"
  | "alwaysOnTop"
  | "modal"
  | "taskbar"
  | "dialog"
  | "menu";

export const Z_BANDS: Record<ZBand, number> = {
  desktop: 10,
  sticky: 50,
  windowBase: 100,
  alwaysOnTop: 700,
  modal: 800,
  taskbar: 1000,
  // Above the boot curtain; below menus opened from a modal dialog.
  dialog: 100500,
  // Above every dialog host; shared by menus and standalone listboxes.
  menu: 110000,
};

export const EDGE_MARGIN = 8;

export interface Bounds {
  readonly left: number;
  readonly top: number;
  readonly right: number;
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
}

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
