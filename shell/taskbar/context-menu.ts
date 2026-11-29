import { desktopEnvironment } from "../../sdk/system/environment/internal/ui-environment.ts";
// Right-click menu for the taskbar. Minimal — Win95-ish: Show Desktop
// (minimize every window) + Lock Screen (kick off the screensaver).
//
// Built on sdk/gui/menu.ts's openContextMenu, loaded on demand.

import { Menu } from "../../sdk/gui/toolkit.ts";
import { listSemanticWindows } from "../../sdk/system/windows/internal/index.ts";
import { minimizeWindow } from "../../sdk/system/windows.ts";
import { lockScreen } from "../../sdk/system/screensaver.ts";
import { openApp } from "../../sdk/system/apps.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";

interface ContextMenuTarget {
  onRightClick(handler: (event: { readonly x: number; readonly y: number }) => void): void;
}

function showDesktop() {
  for (const win of listSemanticWindows()) {
    const state = windowSystem(win).frameState();
    if (!state.minimized && !state.closed) minimizeWindow(win);
  }
}

function openAt(x: number, y: number) {
  const environment = desktopEnvironment();
  environment.retirement.own(
    import("../../sdk/gui/menu.ts").then(({ openMenu }) => {
      openMenu(
        {
          menu: new Menu().replaceItems([
            new Menu("Show Desktop").onClick(showDesktop),
            new Menu("Internals").onClick(() => openApp("internals")),
            new Menu("Lock").onClick(() => {
              lockScreen();
            }),
          ]),
          x,
          y,
          // Leave a gap between the cursor and whichever side of the menu the
          // placement engine chooses, so the opening gesture cannot land on Lock.
          cursorGap: 4,
        },
        environment,
      );
    }),
  );
}

export function initTaskbarContextMenu(bar: ContextMenuTarget): void {
  bar.onRightClick((event) => {
    openAt(event.x, event.y);
  });
}
