// stickies-window.ts — the genuinely DOM-owning residue of the old
// dom-host.js. Everything that could be expressed through a seam (mounting,
// menus, VFS, tray, dialogs) now lives in index.ts, which stays on the
// no-DOM gate by treating every cb-window handle as an opaque value. What's
// left here is real DOM: reading/writing a cb-window's inline style
// (geometry + the paper palette custom properties — the system paper-skin
// chrome in css/cb-window.css reads them, see colors.ts), window-level
// events (pagehide, viewport width, the dark-scheme flip), and the
// per-window contextmenu/geom-changed/active-class wiring.
//
// Note the no-DOM app gate (tsconfig.nodom.json via check-app-nodom.mjs)
// still type-checks this file: it's reached transitively from index.ts, so
// the file not being named in the "files" list does not exempt it (see
// atlas's map-canvas.ts / surf's frame-nav.ts for the established
// precedent). This file survives that gate the same way those do — by never
// spelling a DOM lib type/global by name (`document`, `window`,
// `CSSStyleSheet`, `MouseEvent`, `Element`, …). Every DOM value is reached
// through `globalThis as any` or an already-`any`-typed cb-window handle, so
// the file degrades to `any`-typed plumbing under the no-dom lib and
// resolves to real DOM behavior under the root tsconfig.json (which has the
// "dom" lib) — both configs type-check it clean.

import { getAllInstanceWindows } from "../../app-mount.js";
import { on as busOn, emit as busEmit } from "../../bus.js";
import { bringToFront, TOPIC_WINDOWS_CHANGED } from "../../window-manager/index.js";
import { isMobile } from "../../mobile.js";
import { TITLEBAR_H, DEFAULT_W, DEFAULT_H } from "./store.ts";
import { paperPalette, PAPER_LINE } from "./colors.ts";

// Never spell `window`/`document` as bare globals (they don't exist under
// the no-DOM lib) — reach them off `globalThis` cast to `any` instead.
const g: any = globalThis;

// The paper look rides the SYSTEM paper skin (css/cb-window.css,
// `cb-window[skin="paper"]`) — structural chrome only; all color comes from
// the inline custom properties applied here per window. Inline properties
// inherit into the shadow root, so view.ts's widgets (var(--sticky-paper)
// etc.) and the skin's scrollbar rules (var(--paper-thumb)) both see them.
// The dark flip is a live matchMedia listener (inline styles can't carry a
// media query) re-applying every open sticky's palette on scheme change.
const darkMq: any = g.matchMedia ? g.matchMedia("(prefers-color-scheme: dark)") : null;
darkMq?.addEventListener?.("change", () => {
  for (const win of liveStickyWindows()) applyPaperProps(win);
});

function applyPaperProps(win: any): void {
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

export function liveStickyWindows(): any[] {
  return getAllInstanceWindows("stickies");
}

export function isWinVisible(win: any): boolean {
  return !win.classList.contains("minimized") && !win.dataset.closed;
}

export function viewportWidth(): number {
  return g.innerWidth;
}

export function isMobileViewport(): boolean {
  return isMobile();
}

// Reads the currently-open stickies' on-screen positions (for cascade
// placement of a freshly created one).
export function openStickyPositions(): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = [];
  for (const win of liveStickyWindows()) {
    const l = parseFloat(win.style.left);
    const t = parseFloat(win.style.top);
    if (!Number.isNaN(l) && !Number.isNaN(t)) out.push({ x: l, y: t });
  }
  return out;
}

// Places a freshly-mounted sticky window at its stored geometry, applying
// the mobile width clamp the classic app used.
export function placeStickyWindow(win: any, geom: Geom): void {
  let dispX = geom.x;
  if (isMobile()) {
    const m = 8;
    const dispW = Math.min(geom.w, g.innerWidth - m * 2);
    dispX = Math.max(m, Math.min(g.innerWidth - dispW - m, geom.x));
    win.style.width = dispW + "px";
  }
  win.style.left = dispX + "px";
  win.style.top = geom.y + TITLEBAR_H + "px";
  win.style.height = geom.h - TITLEBAR_H + "px";
}

export function applyColor(win: any, color: string | undefined): void {
  if (color) win.dataset.color = color;
  else delete win.dataset.color;
  win.setAttribute("skin", "paper");
  applyPaperProps(win);
}

export function isPinned(win: any): boolean {
  return !!win.hasAttribute("sticky");
}

export function applyPinned(win: any, pinned: boolean): void {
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
export function applyActiveOffset(win: any, isActive: boolean): void {
  const top = parseFloat(win.style.top);
  const h = parseFloat(win.style.height);
  if (Number.isNaN(top) || Number.isNaN(h)) return;
  const delta = isActive ? -TITLEBAR_H : TITLEBAR_H;
  win.style.top = top + delta + "px";
  win.style.height = h - delta + "px";
}

// The saved (VFS-record) geometry is the "resting" (inactive) rect; while
// active the window is visually offset upward by TITLEBAR_H, so this
// un-offsets before returning.
export function readGeom(win: any): Geom | null {
  const visualX = parseFloat(win.style.left);
  const visualY = parseFloat(win.style.top);
  const visualW = parseFloat(win.style.width) || win.offsetWidth || DEFAULT_W;
  const visualH = parseFloat(win.style.height) || win.offsetHeight || DEFAULT_H;
  if (Number.isNaN(visualX) || Number.isNaN(visualY)) return null;
  const isActive = win.classList.contains("active");
  return {
    x: visualX,
    y: isActive ? visualY : visualY - TITLEBAR_H,
    w: visualW,
    h: isActive ? visualH : visualH + TITLEBAR_H,
  };
}

export function removeWindow(win: any): void {
  try {
    win.remove();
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
// MutationObserver: geometry changes now come from cb-window's own
// `cb-window-geom-changed` event (fired at the end of a drag/resize —
// js/components/cb-window.js), and the active-class flip is detected by
// diffing on the shared TOPIC_WINDOWS_CHANGED bus topic (fired on every
// focus/minimize/etc. change) instead of a per-window MutationObserver.
// Returns an unwire function.
export function wireStickyWindowEvents(win: any, handlers: StickyWindowHandlers): () => void {
  const onContextMenu = (e: any) => {
    if (!handlers.canOpenMenu()) return;
    e.preventDefault();
    handlers.onContextMenu(e.clientX, e.clientY);
  };
  win.addEventListener("contextmenu", onContextMenu);

  const onGeomChanged = () => handlers.onGeomChange();
  win.addEventListener("cb-window-geom-changed", onGeomChanged);

  let wasActive = win.classList.contains("active");
  const offWindowsChanged = busOn(TOPIC_WINDOWS_CHANGED, () => {
    const isActive = win.classList.contains("active");
    if (isActive === wasActive) return;
    wasActive = isActive;
    handlers.onActiveChange(isActive);
  });

  return () => {
    win.removeEventListener("contextmenu", onContextMenu);
    win.removeEventListener("cb-window-geom-changed", onGeomChanged);
    offWindowsChanged();
  };
}

export function bindPageHide(fn: () => void): () => void {
  g.addEventListener("pagehide", fn);
  return () => g.removeEventListener("pagehide", fn);
}

export function bringWindowToFront(win: any): void {
  bringToFront(win);
}
