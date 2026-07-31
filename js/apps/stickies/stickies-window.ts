// stickies-window.ts — the genuinely DOM-owning residue of the old
// dom-host.js. Everything that could be expressed through a seam (mounting,
// menus, VFS, tray, dialogs) now lives in index.ts, which stays on the
// no-DOM gate by treating every yore-window handle as an opaque value. What's
// left here is real DOM: reading/writing a window's inline style
// (geometry + the paper palette custom properties — the system paper-skin
// chrome in sdk/gui/window-surface.ts's `FRAME_CSS` reads them, see
// colors.ts), window-level
// events (pagehide, viewport width, the dark-scheme flip), and the
// per-window contextmenu/geom-changed/active-class wiring.
//
// DOM-typed driver: checked with the real `dom` lib by tsconfig.drivers.json
// (whose `files` list also exempts it from the no-DOM gate), zero `any`.
// index.ts stays DOM-free by passing yore-window handles as opaque `unknown`
// values; each seam here casts its handle ONCE at entry.

import { getAllInstanceWindows } from "../../app-mount.ts";
import { on as busOn, emit as busEmit } from "../../bus.ts";
import { bringToFront, TOPIC_WINDOWS_CHANGED } from "../../window-manager/index.ts";
import type { WindowEl } from "../../window-manager/window-el.ts";
import { isMobile } from "../../mobile.ts";
import { readFramePx, writeFrame } from "../../window-frame.ts";
import { TITLEBAR_H, DEFAULT_W, DEFAULT_H } from "./store.ts";
import { paperPalette, PAPER_LINE } from "./colors.ts";

// The paper look rides the SYSTEM paper skin (sdk/gui/window-surface.ts's
// `FRAME_CSS`, `.yore-window[skin="paper"]`) — structural chrome only; all color comes from
// the inline custom properties applied here per window. Inline properties
// inherit into the shadow root, so view.ts's widgets (var(--sticky-paper)
// etc.) and the skin's scrollbar rules (var(--paper-thumb)) both see them.
// The dark flip is a live matchMedia listener (inline styles can't carry a
// media query) re-applying every open sticky's palette on scheme change.
const darkMq: MediaQueryList | null = window.matchMedia
  ? window.matchMedia("(prefers-color-scheme: dark)")
  : null;
darkMq?.addEventListener("change", () => {
  for (const win of liveStickyWindows()) applyPaperProps(win);
});

function applyPaperProps(win: HTMLElement): void {
  const dark = !!darkMq?.matches;
  const pal = paperPalette(win.dataset.color, dark);
  win.style.setProperty("--c-accent", pal.accent);
  win.style.setProperty("--sticky-paper", pal.paper);
  win.style.setProperty("--sticky-ink", pal.ink);
  win.style.setProperty("--sticky-line-color", dark ? PAPER_LINE.dark : PAPER_LINE.light);
  win.style.setProperty("--paper-thumb", pal.thumb);
}

/** The current-scheme paper fill for a color id — the context menu's
 *  swatch chips (resolved at menu-open time; menus are transient). */
export function paperSwatch(colorId: string): string {
  return paperPalette(colorId, !!darkMq?.matches).paper;
}

export interface Geom {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function liveStickyWindows(): HTMLElement[] {
  return getAllInstanceWindows("stickies") as HTMLElement[];
}

export function isWinVisible(winEl: unknown): boolean {
  const win = winEl as WindowEl;
  return !win.classList.contains("minimized") && !win.dataset.closed;
}

export function viewportWidth(): number {
  return window.innerWidth;
}

export function isMobileViewport(): boolean {
  return isMobile();
}

// Reads the currently-open stickies' on-screen positions (for cascade
// placement of a freshly created one).
export function openStickyPositions(): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = [];
  for (const win of liveStickyWindows()) {
    const f = readFramePx(win);
    out.push({ x: f.left, y: f.top });
  }
  return out;
}

// Places a freshly-mounted sticky window at its stored geometry, applying
// the mobile width clamp the classic app used.
export function placeStickyWindow(winEl: unknown, geom: Geom): void {
  const win = winEl as WindowEl;
  let dispX = geom.x;
  if (isMobile()) {
    const m = 8;
    const dispW = Math.min(geom.w, window.innerWidth - m * 2);
    dispX = Math.max(m, Math.min(window.innerWidth - dispW - m, geom.x));
    writeFrame(win, { width: dispW });
  }
  writeFrame(win, {
    left: dispX,
    top: geom.y + TITLEBAR_H,
    height: geom.h - TITLEBAR_H,
  });
}

export function applyColor(winEl: unknown, color: string | undefined): void {
  const win = winEl as WindowEl;
  if (color) win.dataset.color = color;
  else delete win.dataset.color;
  win.setAttribute("skin", "paper");
  applyPaperProps(win);
}

export function isPinned(winEl: unknown): boolean {
  return !!(winEl as HTMLElement).hasAttribute("sticky");
}

export function applyPinned(winEl: unknown, pinned: boolean): void {
  const win = winEl as WindowEl;
  if (pinned) {
    win.setAttribute("sticky", "");
    win.setAttribute("no-task-button", "");
  } else {
    win.removeAttribute("sticky");
    win.removeAttribute("no-task-button");
  }
  bringToFront(win);
  busEmit(TOPIC_WINDOWS_CHANGED);
}

// The window grows upward by TITLEBAR_H while active (× button + drag
// region visible) so the bottom edge + textarea contents stay pinned to
// their current screen position.
export function applyActiveOffset(winEl: unknown, isActive: boolean): void {
  const win = winEl as WindowEl;
  const { top, height } = readFramePx(win);
  if (!Number.isFinite(top) || !(height > 0)) return;
  const delta = isActive ? -TITLEBAR_H : TITLEBAR_H;
  writeFrame(win, { top: top + delta, height: height - delta });
}

// The saved (VFS-record) geometry is the "resting" (inactive) rect; while
// active the window is visually offset upward by TITLEBAR_H, so this
// un-offsets before returning.
export function readGeom(winEl: unknown): Geom | null {
  const win = winEl as WindowEl;
  const f = readFramePx(win);
  const visualX = f.left;
  const visualY = f.top;
  const visualW = f.width || DEFAULT_W;
  const visualH = f.height || DEFAULT_H;
  if (!Number.isFinite(visualX) || !Number.isFinite(visualY)) return null;
  const isActive = win.classList.contains("active");
  return {
    x: visualX,
    y: isActive ? visualY : visualY - TITLEBAR_H,
    w: visualW,
    h: isActive ? visualH : visualH + TITLEBAR_H,
  };
}

export function removeWindow(winEl: unknown): void {
  try {
    (winEl as HTMLElement).remove();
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
// MutationObserver: geometry changes now come from yore-window's own
// `yore-window-geom-changed` event (fired at the end of a drag/resize —
// js/components/yore-window.js), and the active-class flip is detected by
// diffing on the shared TOPIC_WINDOWS_CHANGED bus topic (fired on every
// focus/minimize/etc. change) instead of a per-window MutationObserver.
// Returns an unwire function.
export function wireStickyWindowEvents(winEl: unknown, handlers: StickyWindowHandlers): () => void {
  const win = winEl as WindowEl;
  const onContextMenu = (e: MouseEvent) => {
    if (!handlers.canOpenMenu()) return;
    e.preventDefault();
    handlers.onContextMenu(e.clientX, e.clientY);
  };
  win.addEventListener("contextmenu", onContextMenu);

  const onGeomChanged = () => handlers.onGeomChange();
  win.addEventListener("yore-window-geom-changed", onGeomChanged);

  let wasActive = win.classList.contains("active");
  const offWindowsChanged = busOn(TOPIC_WINDOWS_CHANGED, () => {
    const isActive = win.classList.contains("active");
    if (isActive === wasActive) return;
    wasActive = isActive;
    handlers.onActiveChange(isActive);
  });

  return () => {
    win.removeEventListener("contextmenu", onContextMenu);
    win.removeEventListener("yore-window-geom-changed", onGeomChanged);
    offWindowsChanged();
  };
}

export function bindPageHide(fn: () => void): () => void {
  window.addEventListener("pagehide", fn);
  return () => window.removeEventListener("pagehide", fn);
}

export function bringWindowToFront(winEl: unknown): void {
  bringToFront(winEl as WindowEl);
}
