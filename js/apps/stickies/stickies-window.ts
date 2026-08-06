// stickies-window.ts — the genuinely DOM-touching residue of the old
// dom-host.js, now routed entirely through `sdk/platform/dom.ts`'s `El`
// handle and its module-level window/pointer/dark-scheme seams (#627 Phase
// 3) instead of raw DOM types, so this file itself is nodom-checked exactly
// like index.ts. What's covered here: reading/writing a window's inline
// style (geometry + the paper palette custom properties — the system
// paper-skin chrome in sdk/gui/window-surface.ts's `FRAME_CSS` reads them,
// see colors.ts), window-level events (pagehide, viewport width, the
// dark-scheme flip), and the per-window contextmenu/geom-changed/active-class
// wiring.
//
// index.ts stays DOM-free by passing yore-window handles as opaque `unknown`
// values; every function here forwards its handle straight to a named
// `sdk/platform/dom.ts` seam (`hostSetStyle`, `onHostContextMenu`, …) which
// owns the one cast internally (js/window-frame.ts's `readFramePxOf`/
// `writeFrameOf` — the one shared js/ module this file still calls with a real
// geometry payload — accept an opaque handle directly too), so no DOM type is
// ever named in this file.

import { getAllInstanceWindows } from "../../app-mount.ts";
import { on as busOn, emit as busEmit } from "../../bus.ts";
import { bringToFront, TOPIC_WINDOWS_CHANGED } from "../../window-manager/index.ts";
import { isMobile } from "../../mobile.ts";
import { readFramePxOf, writeFrameOf } from "../../window-frame.ts";
import {
  viewport,
  prefersDarkMode,
  onColorSchemeChange,
  onPageHide,
  type Dispose,
  hostGetData,
  hostSetData,
  hostRemoveData,
  hostSetStyle,
  hostAttr,
  hostRemoveAttr,
  hostHasAttr,
  hostRemove,
  hostHasClass,
  onHostContextMenu,
  onHostGeomChanged,
} from "../../../sdk/platform/dom.ts";
import { TITLEBAR_H, DEFAULT_W, DEFAULT_H } from "./store.ts";
import { paperPalette, PAPER_LINE } from "./colors.ts";

// The paper look rides the SYSTEM paper skin (sdk/gui/window-surface.ts's
// `FRAME_CSS`, `.yore-window[skin="paper"]`) — structural chrome only; all color comes from
// the inline custom properties applied here per window. Inline properties
// inherit into the shadow root, so view.ts's widgets (var(--sticky-paper)
// etc.) and the skin's scrollbar rules (var(--paper-thumb)) both see them.
// The dark flip is a live matchMedia listener (inline styles can't carry a
// media query) re-applying every open sticky's palette on scheme change —
// wired by `wireDarkModeSync`, called once from index.ts's lifecycle binding
// and disposed on quit (unlike the classic module-level listener this
// replaced, which ran for the page's whole lifetime regardless of whether
// Stickies was even open).

function applyPaperProps(win: unknown): void {
  const dark = prefersDarkMode();
  const pal = paperPalette(hostGetData(win, "color"), dark);
  hostSetStyle(win, "--c-accent", pal.accent);
  hostSetStyle(win, "--sticky-paper", pal.paper);
  hostSetStyle(win, "--sticky-ink", pal.ink);
  hostSetStyle(win, "--sticky-line-color", dark ? PAPER_LINE.dark : PAPER_LINE.light);
  hostSetStyle(win, "--paper-thumb", pal.thumb);
}

/** Re-applies every open sticky's paper palette whenever the OS/browser
 *  dark/light preference flips. Returns a disposer. */
export function wireDarkModeSync(): Dispose {
  return onColorSchemeChange(() => {
    for (const win of liveStickyWindows()) applyPaperProps(win);
  });
}

/** The current-scheme paper fill for a color id — the context menu's
 *  swatch chips (resolved at menu-open time; menus are transient). */
export function paperSwatch(colorId: string): string {
  return paperPalette(colorId, prefersDarkMode()).paper;
}

export interface Geom {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function liveStickyWindows(): unknown[] {
  return getAllInstanceWindows("stickies") as unknown[];
}

export function isWinVisible(winEl: unknown): boolean {
  return !hostHasClass(winEl, "minimized") && !hostGetData(winEl, "closed");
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
    const f = readFramePxOf(win);
    out.push({ x: f.left, y: f.top });
  }
  return out;
}

// Places a freshly-mounted sticky window at its stored geometry, applying
// the mobile width clamp the classic app used.
export function placeStickyWindow(winEl: unknown, geom: Geom): void {
  let dispX = geom.x;
  if (isMobile()) {
    const m = 8;
    const vw = viewport().width;
    const dispW = Math.min(geom.w, vw - m * 2);
    dispX = Math.max(m, Math.min(vw - dispW - m, geom.x));
    writeFrameOf(winEl, { width: dispW });
  }
  writeFrameOf(winEl, {
    left: dispX,
    top: geom.y + TITLEBAR_H,
    height: geom.h - TITLEBAR_H,
  });
}

export function applyColor(winEl: unknown, color: string | undefined): void {
  if (color === undefined) hostRemoveData(winEl, "color");
  else hostSetData(winEl, "color", color);
  hostAttr(winEl, "skin", "paper");
  applyPaperProps(winEl);
}

export function isPinned(winEl: unknown): boolean {
  return hostHasAttr(winEl, "sticky");
}

export function applyPinned(winEl: unknown, pinned: boolean): void {
  if (pinned) {
    hostAttr(winEl, "sticky", "");
    hostAttr(winEl, "no-task-button", "");
  } else {
    hostRemoveAttr(winEl, "sticky");
    hostRemoveAttr(winEl, "no-task-button");
  }
  bringToFront(winEl);
  busEmit(TOPIC_WINDOWS_CHANGED);
}

// The window grows upward by TITLEBAR_H while active (× button + drag
// region visible) so the bottom edge + textarea contents stay pinned to
// their current screen position.
export function applyActiveOffset(winEl: unknown, isActive: boolean): void {
  const { top, height } = readFramePxOf(winEl);
  if (!Number.isFinite(top) || !(height > 0)) return;
  const delta = isActive ? -TITLEBAR_H : TITLEBAR_H;
  writeFrameOf(winEl, { top: top + delta, height: height - delta });
}

// The saved (VFS-record) geometry is the "resting" (inactive) rect; while
// active the window is visually offset upward by TITLEBAR_H, so this
// un-offsets before returning.
export function readGeom(winEl: unknown): Geom | null {
  const f = readFramePxOf(winEl);
  const visualX = f.left;
  const visualY = f.top;
  const visualW = f.width || DEFAULT_W;
  const visualH = f.height || DEFAULT_H;
  if (!Number.isFinite(visualX) || !Number.isFinite(visualY)) return null;
  const isActive = hostHasClass(winEl, "active");
  return {
    x: visualX,
    y: isActive ? visualY : visualY - TITLEBAR_H,
    w: visualW,
    h: isActive ? visualH : visualH + TITLEBAR_H,
  };
}

export function removeWindow(winEl: unknown): void {
  try {
    hostRemove(winEl);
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
  // `onHostContextMenu` is the platform vocabulary for a single
  // contextmenu-with-coordinates read (see atlas/chopper) — it delivers a
  // `PointerSample`, never a raw MouseEvent, with its own `preventDefault()`,
  // and registers exactly the one `contextmenu` listener the pre-port file
  // had (unlike `onPointerStream`, which also wires pointerdown/move/up/cancel).
  const unlistenContextMenu = onHostContextMenu(winEl, (p) => {
    if (!handlers.canOpenMenu()) return;
    p.preventDefault();
    handlers.onContextMenu(p.clientX, p.clientY);
  });

  const unlistenGeom = onHostGeomChanged(winEl, () => handlers.onGeomChange());

  let wasActive = hostHasClass(winEl, "active");
  const offWindowsChanged = busOn(TOPIC_WINDOWS_CHANGED, () => {
    const isActive = hostHasClass(winEl, "active");
    if (isActive === wasActive) return;
    wasActive = isActive;
    handlers.onActiveChange(isActive);
  });

  return () => {
    unlistenContextMenu();
    unlistenGeom();
    offWindowsChanged();
  };
}

export function bindPageHide(fn: () => void): Dispose {
  return onPageHide(fn);
}

export function bringWindowToFront(winEl: unknown): void {
  bringToFront(winEl);
}
