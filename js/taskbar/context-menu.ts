// Right-click menu for the taskbar. Minimal — Win95-ish: Show Desktop
// (minimize every window) + Lock Screen (kick off the screensaver).
//
// Built on sdk/gui/menu.ts's openContextMenu, loaded on demand.

import { listWindows } from "../window-manager/index.ts";
import { minimizeWindow } from "../window-actions.ts";
import { lockScreen } from "../screensaver-orchestrator.ts";
import { openApp } from "../app-registry.ts";

function showDesktop() {
  for (const win of listWindows() as HTMLElement[]) {
    if (!win.classList.contains("minimized") && !win.dataset.closed) {
      minimizeWindow(win);
    }
  }
}

function openAt(x: number, y: number) {
  import("../../sdk/gui/menu.ts").then(({ openMenu }) => {
    openMenu({
      x,
      y,
      // The taskbar lives at the bottom, so this menu almost always flips
      // upward. Keep its bottom edge 4px ABOVE the cursor so the cursor
      // lands in empty space below the menu, not directly on the bottom
      // row (Lock) — items fire on pointerdown, so without this gap the
      // next tap immediately locks the screen (the original bug).
      cursorGap: 4,
      items: [
        { label: "Show Desktop", action: showDesktop },
        { label: "Internals", action: () => openApp("internals") },
        { label: "Lock", action: () => lockScreen() },
      ],
    });
  });
}

export function initTaskbarContextMenu() {
  const bar = document.querySelector<HTMLElement>("yore-taskbar");
  if (!bar) return;
  bar.addEventListener("contextmenu", (e) => {
    const tgt = e.target instanceof Element ? e.target : null;
    // Don't intercept right-click on tray icons (they have their own
    // onContextMenu hook).
    if (tgt?.closest("yore-tray-icon")) return;
    e.preventDefault();
    openAt(e.clientX, e.clientY);
  });
}
