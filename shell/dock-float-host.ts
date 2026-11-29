// A DockLayout's Float (D2) on the desktop's window system:
// sdk/system/windows/toolkit-app.ts's `floatDockPanel`, loaded with the first
// float. It can float while the window system is up. The YoreOS desktop
// (desktop-host-service-composition.ts) and a standalone app that reaches
// DockLayout (platforms/macos-app/services/dock-float.ts) both use it.

import type { DockFloatHost } from "../sdk/gui/internal/host-services.ts";
import type { Window } from "../sdk/gui/toolkit.ts";
import { hasDesktopWindowSystem } from "../sdk/system/windows/internal/desktop-window-binding.ts";
import { requireDesktop } from "./core-host-services.ts";

/** A float host over the window system bound when it is called. */
export function dockFloatHost(): DockFloatHost {
  let floats: Pick<DockFloatHost, "open" | "close"> | null = null;
  return {
    available: () => hasDesktopWindowSystem(),
    async open(request) {
      requireDesktop();
      floats ??= (await import("../sdk/system/windows/toolkit-app.ts")).floatDockPanel;
      return floats.open(request);
    },
    close(win: Window) {
      // Only a float this host opened is closed, so the module is loaded.
      floats?.close(win);
    },
  };
}
