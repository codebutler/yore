// Right-click menu for the taskbar. Minimal — Win95-ish: Show Desktop
// (minimize every window) + Lock Screen (kick off the screensaver).
//
// Built on sdk/gui/menu.ts's openContextMenu, loaded on demand.

import { listWindows } from "../window-manager/index.ts";
import { minimizeWindow } from "../window-actions.ts";
import { lockScreen } from "../screensaver-orchestrator.ts";
import { openApp } from "../app-registry.ts";
import { isWindowClosed } from "../window-manager/window-el.ts";

interface ContextMenuTarget {
  onRightClick(handler: (event: { readonly x: number; readonly y: number }) => void): unknown;
}

function showDesktop() {
  for (const win of listWindows()) {
    if (!win.classList.contains("minimized") && !isWindowClosed(win)) {
      minimizeWindow(win);
    }
  }
}

function openAt(x: number, y: number) {
  import("../../sdk/gui/menu.ts").then(({ openMenu }) => {
    openMenu({
      x,
      y,
      // Leave a gap between the cursor and whichever side of the menu the
      // placement engine chooses, so the opening gesture cannot land on Lock.
      cursorGap: 4,
      items: [
        { label: "Show Desktop", action: showDesktop },
        { label: "Internals", action: () => openApp("internals") },
        { label: "Lock", action: () => lockScreen() },
      ],
    });
  });
}

export function initTaskbarContextMenu(bar: ContextMenuTarget): void {
  bar.onRightClick((event) => openAt(event.x, event.y));
}
