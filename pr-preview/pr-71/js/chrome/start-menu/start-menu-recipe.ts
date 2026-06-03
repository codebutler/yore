// Start menu emotion recipes — ported verbatim from css/cb-start-menu.css.
// Pure StyleObject data. No JSX, no DOM. .ts (not .tsx).
import type { StyleObject } from "pc-ui";
import { SCANLINE } from "../chrome-recipe.ts";

export { SCANLINE };

// ── Taskbar height constant ───────────────────────────────────────────────────
// Mirrors TASKBAR_H from taskbar-recipe.ts (28px). Avoids a cross-chrome import.
export const TASKBAR_H = 28;

// ── Z-index ───────────────────────────────────────────────────────────────────
// The Start menu emerges from BEHIND the taskbar (v1 cb-start-menu.css:
// z-index:var(--z-modal)) so the bar occludes the slide-up in-flight animation.
export const START_MENU_Z = "var(--z-modal)";

// ── Close animation duration ──────────────────────────────────────────────────
export const CLOSE_MS = 190;

// ── Full-viewport backdrop layer ──────────────────────────────────────────────
// Position:fixed, inset:0, transparent by default. Becomes a click-catcher when
// the menu is open (pointerEvents:auto). The panel is a child of this layer.
export const LAYER_STYLE: StyleObject = {
  position: "fixed",
  inset: "0",
  zIndex: START_MENU_Z,
  pointerEvents: "none",
};

// Active-backdrop style (applied when open — captures click-outside).
export const BACKDROP_OPEN_STYLE: StyleObject = {
  ...LAYER_STYLE,
  pointerEvents: "auto",
};

// ── Panel (outer menu box) ────────────────────────────────────────────────────
// v1 .cb-start-menu: flex-row, translates Y from 100%→0 on open.
export const PANEL_STYLE: StyleObject = {
  position: "absolute",
  left: "0",
  display: "flex",
  flexDirection: "row",
  minWidth: "224px",
  maxWidth: "304px",
  maxHeight: "70vh",
  background: "var(--bg-window)",
  border: "1px solid rgb(var(--c-accent) / 0.6)",
  boxShadow: "2px 2px 0 rgb(var(--c-accent) / 0.2)",
  fontFamily: '"VT323", monospace',
  fontSize: "15px",
  letterSpacing: "0.03em",
  color: "rgb(var(--c-fg) / 0.9)",
  pointerEvents: "auto",
  transform: "translateY(100%)",
  transition: "transform 180ms ease-out",
  '&[data-state="open"]': { transform: "translateY(0)" },
  '&[data-state="closing"]': { transform: "translateY(100%)" },
};

// ── Sidebar ───────────────────────────────────────────────────────────────────
// v1 .cb-start-sidebar: 24px fixed strip, border-right, hostname rotated -90deg.
export const SIDEBAR_STYLE: StyleObject = {
  flex: "0 0 24px",
  alignSelf: "stretch",
  background: "var(--bg-window)",
  borderRight: "1px solid rgb(var(--c-accent) / 0.35)",
  position: "relative",
  overflow: "hidden",
};

// v1 .cb-start-sidebar-text: rotated label, reading bottom-to-top.
export const SIDEBAR_TEXT_STYLE: StyleObject = {
  position: "absolute",
  left: "50%",
  bottom: "12px",
  transformOrigin: "left bottom",
  transform: "translateX(0.6em) rotate(-90deg)",
  whiteSpace: "nowrap",
  fontFamily: '"VT323", monospace',
  fontSize: "18px",
  letterSpacing: "0.18em",
  color: "rgb(var(--c-accent) / 0.9)",
};

// ── List (scrolling items column) ─────────────────────────────────────────────
// v1 .cb-start-list: flex 1, overflow-y auto, scanline background.
export const LIST_STYLE: StyleObject = {
  flex: "1 1 auto",
  minWidth: "0",
  display: "flex",
  flexDirection: "column",
  overflowY: "auto",
  backgroundImage: SCANLINE(0.03),
};

// ── Item row ──────────────────────────────────────────────────────────────────
// v1 .cb-start-item: flex, gap, padding, pointer, hover bg.
export const ITEM_STYLE: StyleObject = {
  display: "flex",
  alignItems: "center",
  gap: "10px",
  padding: "4px 12px",
  cursor: "var(--cursor-pointer)",
  lineHeight: "16px",
  color: "rgb(var(--c-fg) / 0.85)",
  userSelect: "none",
  "&:hover": { background: "rgb(var(--c-accent) / 0.1)" },
};

// ── Item label ────────────────────────────────────────────────────────────────
export const ITEM_LABEL_STYLE: StyleObject = {
  flex: "1 1 auto",
  whiteSpace: "nowrap",
  overflow: "hidden",
  textOverflow: "ellipsis",
  color: "rgb(var(--c-fg) / 0.85)",
};

// ── Arrow glyph (▸) for folder rows ──────────────────────────────────────────
export const ITEM_ARROW_STYLE: StyleObject = {
  flex: "0 0 auto",
  color: "rgb(var(--c-fg) / 0.55)",
  fontSize: "11px",
};

// ── Separator ─────────────────────────────────────────────────────────────────
export const SEPARATOR_STYLE: StyleObject = {
  height: "1px",
  background: "rgb(var(--c-accent) / 0.35)",
  margin: "2px 0",
};

// ── Empty row (italic dim "(empty)") ─────────────────────────────────────────
export const EMPTY_ITEM_STYLE: StyleObject = {
  ...ITEM_STYLE,
  cursor: "var(--cursor-default)",
  opacity: 0.5,
  fontStyle: "italic",
  "&:hover": {},
};

// ── Disabled folder row ───────────────────────────────────────────────────────
// v1: dim + no hover + no cursor-pointer.
export const DISABLED_ITEM_STYLE: StyleObject = {
  ...ITEM_STYLE,
  cursor: "var(--cursor-default)",
  opacity: 0.4,
  "&:hover": {},
};

// ── Highlighted row (hover + keyboard nav) ───────────────────────────────────
// v1 .cb-start-item:hover, .cb-start-item.is-highlighted (cb-start-menu.css:94):
// a flat accent tint at 0.10, no outline — the SAME visual for pointer hover and
// keyboard highlight (v1's stronger 0.32 + outline treatment is the CONTEXT menu's
// .is-highlighted, cb-menu.css:104, NOT the Start menu's). Applied imperatively
// so hover and arrow-key nav share one signal and one tint.
// Typed as a precise record so callers can pass each property to
// BoxController.setStyle (which requires string) without casts.
export interface HighlightStyle {
  background: string;
  outline: string;
  outlineOffset: string;
}

export const HIGHLIGHT_STYLE: HighlightStyle = {
  background: "rgb(var(--c-accent) / 0.1)",
  outline: "none",
  outlineOffset: "0",
};

// ── Submenu (flyout panel) ────────────────────────────────────────────────────
// v1 .cb-start-submenu: positioned flyout, slide-in from left.
export const SUBMENU_STYLE: StyleObject = {
  position: "fixed",
  display: "flex",
  flexDirection: "column",
  minWidth: "180px",
  maxWidth: "240px",
  maxHeight: "70vh",
  overflowY: "auto",
  background: "var(--bg-window)",
  border: "1px solid rgb(var(--c-accent) / 0.6)",
  boxShadow: "2px 2px 0 rgb(var(--c-accent) / 0.2)",
  fontFamily: '"VT323", monospace',
  fontSize: "15px",
  letterSpacing: "0.03em",
  color: "rgb(var(--c-fg) / 0.9)",
  backgroundImage: SCANLINE(0.03),
  zIndex: START_MENU_Z,
  transformOrigin: "left top",
  transform: "translateX(-8px)",
  opacity: 0,
  transition: "transform 120ms ease-out, opacity 120ms ease-out",
  pointerEvents: "none",
  '&[data-state="open"]': {
    transform: "translateX(0)",
    opacity: 1,
    pointerEvents: "auto",
  },
  '&[data-state="closing"]': {
    transform: "translateX(-6px)",
    opacity: 0,
    pointerEvents: "none",
  },
};

// ── Row rect ──────────────────────────────────────────────────────────────────
// Plain-number bounding box of a menu row, projected from BoxController.
// getBoundingClientRect host-side (no DOMRect crosses the seam). Used to anchor
// a flyout against its parent category row.
export interface RowRect {
  left: number;
  right: number;
  top: number;
  width: number;
  height: number;
}

// ── Flyout position helper ────────────────────────────────────────────────────
// Pure computation: given the parent row rect + flyout dimensions + viewport,
// returns {left, top} in CSS pixels so the flyout stays on screen.
// No DOM reads — all inputs are plain numbers.
export interface FlyoutRect {
  rowLeft: number;
  rowRight: number;
  rowTop: number;
  flyoutW: number;
  flyoutH: number;
  vpW: number;
  vpH: number;
  taskbarH: number;
}

export interface FlyoutPos {
  left: number;
  top: number;
}

export function computeFlyoutPos(r: FlyoutRect): FlyoutPos {
  // Default: right of the row.
  let left = r.rowRight;
  // Flip left if it would overflow the right viewport edge.
  if (left + r.flyoutW > r.vpW - 8) {
    left = Math.max(8, r.rowLeft - r.flyoutW);
  }
  // Clamp top to working area (above taskbar).
  let top = r.rowTop;
  const maxTop = r.vpH - r.taskbarH - r.flyoutH - 8;
  if (top > maxTop) top = Math.max(8, maxTop);
  return { left, top };
}
