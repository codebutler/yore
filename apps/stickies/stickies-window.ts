// stickies-window.ts — the genuinely DOM-touching residue of the old
// dom-host.js, now routed entirely through semantic window handles and focused
// platform seams (#627 Phase 3) instead of raw DOM types, so this file itself is nodom-checked exactly
// like index.ts. What's covered here: reading/writing a window's inline
// style (geometry + the paper palette custom properties — the system
// paper-skin chrome in sdk/gui/window-surface.ts's `FRAME_CSS` reads them,
// see colors.ts), window-level events (pagehide, viewport width, the
// dark-scheme flip), and the per-window contextmenu/geom-changed/active-class
// wiring.
//
// index.ts stays DOM-free by passing typed semantic windows; every function
// here uses the same semantic `Window` object and works through its methods —
// frame state, paper appearance, geometry, pin state, context-menu input,
// settled geometry, and lifecycle. No native frame identity crosses into the
// app layer.

import { getAllInstanceWindows } from "../../sdk/system/windows/mount.ts";
import { emit as busEmit } from "../../sdk/system/bus.ts";
import { TOPIC_WINDOWS_CHANGED } from "../../sdk/system/windows/state.ts";
import { isMobile } from "../../sdk/system/environment.ts";
import { viewport } from "../../sdk/system/environment/host.ts";
import { windowWorkArea } from "../../sdk/system/windows.ts";
import { prefersDarkMode, onColorSchemeChange } from "../../sdk/system/environment/host.ts";
import type { Dispose } from "../../sdk/system/lifecycle.ts";
import { Color, type Window } from "../../sdk/gui/toolkit.ts";
import { TITLEBAR_H, DEFAULT_W, DEFAULT_H } from "./store.ts";
import { paperPalette, PAPER_LINE } from "./colors.ts";

// The paper look rides the shared structural paper frame. One typed retained
// appearance carries the selected color and concrete palette per Window; the
// DOM renderer realizes its inherited custom properties, while Skia consumes
// the retained accent without mutating the host theme palette. The dark flip
// is a live matchMedia listener re-applying every open sticky's appearance —
// wired by `wireDarkModeSync`, called once from index.ts's lifecycle binding
// and disposed on quit (unlike the classic module-level listener this
// replaced, which ran for the page's whole lifetime regardless of whether
// Stickies was even open).

function applyPaperProps(win: Window): void {
  const dark = prefersDarkMode();
  const pal = paperPalette(win.paperColorId() ?? undefined, dark);
  win.setPaperAppearance({
    colorId: win.paperColorId() ?? null,
    palette: {
      accent: pal.accent,
      paper: pal.paper,
      ink: pal.ink,
      lineColor: dark ? PAPER_LINE.dark : PAPER_LINE.light,
      thumb: pal.thumb,
    },
  });
}

/** Re-applies every open sticky's paper palette whenever the OS/browser
 *  dark/light preference flips, then calls `onFlip` for each (the curled
 *  corner is painted, not inherited). Returns a disposer. */
export function wireDarkModeSync(onFlip: (win: Window) => void): Dispose {
  return onColorSchemeChange(() => {
    for (const win of liveStickyWindows()) {
      applyPaperProps(win);
      onFlip(win);
    }
  });
}

/** The current-scheme paper fill for a color id — the context menu's
 *  swatch chips (resolved at menu-open time; menus are transient). */
export function paperSwatch(colorId: string): Color {
  const [red, green, blue] = paperPalette(colorId, prefersDarkMode()).paper.rgb;
  return Color.rgb(red, green, blue);
}

/** The current-scheme paper, ruled-line and ink colours for a color id, as
 *  RGB (the fresh sheet a peel shows under the corner). The line is the
 *  translucent rule already mixed over the paper. */
export function sheetLook(colorId: string | undefined): {
  paper: readonly [number, number, number];
  line: readonly [number, number, number];
  ink: readonly [number, number, number];
} {
  const dark = prefersDarkMode();
  const palette = paperPalette(colorId, dark);
  const paper = palette.paper.rgb;
  const rule = dark ? PAPER_LINE.dark : PAPER_LINE.light;
  const mix = (i: 0 | 1 | 2) =>
    Math.round(paper[i] * (1 - rule.opacity) + rule.rgb[i] * rule.opacity);
  return { paper, line: [mix(0), mix(1), mix(2)], ink: palette.ink.rgb };
}

export interface Geom {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const MOBILE_CARD_TOP_GAP = 8;
export const MOBILE_CARD_SIDE_GAP = 12;
export const MOBILE_CARD_HEIGHT = 224;
export const MOBILE_ICON_INSET = 240;

export function liveStickyWindows(): Window[] {
  return getAllInstanceWindows("stickies");
}

export function isWinVisible(winEl: Window): boolean {
  return !winEl.isMinimized() && !winEl.isClosed();
}

export function viewportWidth(): number {
  return viewport().width;
}

export function isMobileViewport(): boolean {
  return isMobile();
}

// Reads the currently-open stickies' on-screen positions (for cascade
// placement of a freshly created one).
export function openStickyPositions(): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = [];
  for (const win of liveStickyWindows()) {
    const f = win.frame();
    out.push({ x: f.left, y: f.top });
  }
  return out;
}

// Desktop notes keep their saved geometry. On phones the active note uses
// the reserved desktop card area; saved desktop geometry stays untouched.
export function placeStickyWindow(winEl: Window, geom: Geom): void {
  if (isMobile()) {
    const area = windowWorkArea();
    winEl.setGeometry({
      left: area.left + MOBILE_CARD_SIDE_GAP,
      top: area.top + MOBILE_CARD_TOP_GAP,
      width: Math.max(0, area.width - MOBILE_CARD_SIDE_GAP * 2),
      height: Math.max(80, Math.min(MOBILE_CARD_HEIGHT, area.height - 160)),
    });
    return;
  }
  winEl.setGeometry({
    left: geom.x,
    top: geom.y + TITLEBAR_H,
    height: geom.h - TITLEBAR_H,
  });
}

export function applyColor(winEl: Window, color: string | undefined): void {
  const dark = prefersDarkMode();
  const pal = paperPalette(color, dark);
  winEl.setPaperAppearance({
    colorId: color ?? null,
    palette: { ...pal, lineColor: dark ? PAPER_LINE.dark : PAPER_LINE.light },
  });
}

export function isPinned(winEl: Window): boolean {
  return winEl.isPinned();
}

export function applyPinned(winEl: Window, pinned: boolean): void {
  winEl.setPinned(pinned);
  winEl.activate();
  busEmit(TOPIC_WINDOWS_CHANGED);
}

// The window grows upward by TITLEBAR_H while active (× button + drag
// region visible) so the bottom edge + textarea contents stay pinned to
// their current screen position.
export function applyActiveOffset(winEl: Window, isActive: boolean): void {
  if (isMobile()) return;
  const { top, height } = winEl.frame();
  if (!Number.isFinite(top) || !(height > 0)) return;
  const delta = isActive ? -TITLEBAR_H : TITLEBAR_H;
  winEl.setGeometry({ top: top + delta, height: height - delta });
}

// The saved (VFS-record) geometry is the "resting" (inactive) rect; while
// active the window is visually offset upward by TITLEBAR_H, so this
// un-offsets before returning.
export function readGeom(winEl: Window): Geom | null {
  const f = winEl.frame();
  const visualX = f.left;
  const visualY = f.top;
  const visualW = f.width || DEFAULT_W;
  const visualH = f.height || DEFAULT_H;
  if (!Number.isFinite(visualX) || !Number.isFinite(visualY)) return null;
  const isActive = winEl.isActive();
  return {
    x: visualX,
    y: isActive ? visualY : visualY - TITLEBAR_H,
    w: visualW,
    h: isActive ? visualH : visualH + TITLEBAR_H,
  };
}

export function removeWindow(winEl: Window): void {
  try {
    if (winEl.lifecycle === "mounted") winEl.dispose();
    else winEl.detach();
  } catch {
    /* ignore */
  }
}

export interface StickyWindowHandlers {
  /** Return false to leave the native context menu alone (dom-host.js's
   *  original behavior for a read-only sticky). */
  canOpenMenu(): boolean;
  onContextMenu(x: number, y: number): void;
  onGeomChange(): void;
  onActiveChange(isActive: boolean): void;
}

// Wires the per-window DOM listeners dom-host.js used to drive via
// MutationObserver: geometry changes come from the platform window handle's
// `onGeometryChange` (announced by the frame at the end of a drag/resize —
// sdk/gui/window-surface.ts), and the active flip from the window's own
// `onActiveChange` instead of a per-window MutationObserver.
// Returns an unwire function.
export function wireStickyWindowEvents(winEl: Window, handlers: StickyWindowHandlers): () => void {
  // The window's frame right-click: where it landed, and `preventDefault()`
  // to keep the desktop's own menu away. The window's events last as long as
  // the window; unwiring stops hearing them.
  let wired = true;
  winEl.onContextMenu((p) => {
    if (!wired || !handlers.canOpenMenu()) return;
    p.preventDefault();
    handlers.onContextMenu(p.x, p.y);
  });

  winEl.onGeometryChange(() => {
    if (wired) handlers.onGeomChange();
  });

  // The window's own active flip. TOPIC_WINDOWS_CHANGED is emitted when the
  // window LIST changes (a window registered or went), not on activation:
  // diffing on it caught the flip only when another registration happened to
  // follow, which it did under the DOM renderer and never under Skia — there
  // the sticky stayed at its resting rect, 14px short (TITLEBAR_H).
  winEl.onActiveChange((isActive) => {
    if (wired) handlers.onActiveChange(isActive);
  });

  return () => {
    wired = false;
  };
}

export function bringWindowToFront(winEl: Window): void {
  winEl.activate();
}
