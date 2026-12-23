// Show Desktop button — float visible windows toward their nearest edge and
// restore them to the exact authored frame on the next click.

import {
  Box,
  Icon,
  accentColor as accent,
  foregroundColor as fg,
  Style,
} from "../../sdk/gui/toolkit.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import { hiddenWithOwner } from "../../sdk/system/windows/internal/owned-windows.ts";
import { taskbarButton } from "./keyboard-button.ts";

import type { Window } from "../../sdk/gui/toolkit.ts";

const FLOAT_MS = 300;
const PEEK = 28;

function isDesktopWidget(win: Window) {
  return win.app() === "stickies";
}

function isVisible(win: Window) {
  const state = windowSystem(win).frameState();
  return !state.minimized && !state.closed && !hiddenWithOwner(win) && !isDesktopWidget(win);
}

export function createShowDesktop({
  workingArea,
  listSemanticWindows,
  isMobile,
  minimizeWindow,
  restoreWindow,
}: {
  workingArea: () => { left: number; top: number; right: number; bottom: number };
  listSemanticWindows: () => Window[];
  isMobile?: () => boolean;
  minimizeWindow?: (win: Window) => unknown;
  restoreWindow?: (win: Window) => unknown;
}) {
  let snapshot: { win: Window; left: number; top: number }[] | null = null;
  let mobileMinimized: Window[] | null = null;
  // The semantic pointer route is owned by the window for its whole lifetime.
  // Keeping one inert handler per window avoids a native listener and means
  // disarming is just clearing the controller state.
  const guarded = new WeakSet<Window>();

  const moveWindow = (win: Window, left: number, top: number) => {
    void win.moveTo(left, top, FLOAT_MS);
  };

  const disarmRestoreGuards = () => {
    // Handlers are semantic widget handlers and die with their Window. They
    // stay installed but are inert whenever there is no active snapshot.
  };

  const restoreSnapshot = (immediate = false) => {
    disarmRestoreGuards();
    const list = snapshot;
    snapshot = null;
    if (!list) return;
    for (const { win, left, top } of list) {
      if (win.lifecycle !== "mounted") continue;
      if (!immediate) {
        moveWindow(win, left, top);
        continue;
      }
      win.setGeometry({ left, top });
    }
  };

  const armRestoreGuard = (win: Window) => {
    if (guarded.has(win)) return;
    guarded.add(win);
    windowSystem(win).onFramePointerEvent((event) => {
      if (event.phase !== "down" || !snapshot) return;
      restoreSnapshot();
      return { type: "consume" };
    }, "capture");
  };

  const floatToEdges = () => {
    const visible = listSemanticWindows().filter(isVisible);
    if (visible.length === 0) return;
    const wa = workingArea();
    snapshot = [];
    for (const win of visible) {
      const pos = win.frame();
      snapshot.push({ win, left: pos.left, top: pos.top });
      const dLeft = pos.left - wa.left;
      const dRight = wa.right - (pos.left + pos.width);
      const dTop = pos.top - wa.top;
      const dBottom = wa.bottom - (pos.top + pos.height);
      const nearest = Math.min(dLeft, dRight, dTop, dBottom);
      let left = pos.left;
      let top = pos.top;
      const cssW = pos.width;
      const cssH = pos.height;
      if (nearest === dLeft) left = wa.left - cssW + PEEK;
      else if (nearest === dRight) left = wa.right - PEEK;
      else if (nearest === dTop) top = wa.top - cssH + PEEK;
      else top = wa.bottom - PEEK;
      moveWindow(win, left, top);
      armRestoreGuard(win);
    }
  };

  const toggleMobile = () => {
    const visible = listSemanticWindows().filter(isVisible);
    if (visible.length > 0) {
      mobileMinimized = visible;
      for (const win of visible) {
        minimizeWindow?.(win);
      }
      return;
    }
    const toRestore = mobileMinimized;
    mobileMinimized = null;
    if (!toRestore) return;
    for (const win of toRestore) {
      if (win.lifecycle !== "mounted") continue;
      const state = windowSystem(win).frameState();
      if (state.minimized && !state.closed) restoreWindow?.(win);
    }
  };

  const toggle = () => {
    if (isMobile?.()) {
      toggleMobile();
      return;
    }
    if (snapshot) restoreSnapshot();
    else floatToEdges();
  };

  const button = taskbarButton(
    new Box()
      .inlineFlex()
      .flexNone()
      .items("center")
      .justify("center")
      .padX(8)
      .borderLeft(accent(0.35))
      .foreground(fg(0.85))
      .cursor("pointer")
      .hover(new Style().background(accent(0.08)))
      .active(new Style().background(accent(0.18)))
      .ariaLabel("Show desktop")
      .tooltip("Show desktop")
      .child(new Icon("show-desktop").w(16).h(16))
      .onClick(toggle),
    toggle,
  );

  button.own(() => {
    restoreSnapshot(true);
  });
  return { button, toggle };
}
