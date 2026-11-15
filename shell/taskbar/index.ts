// Original full taskbar composition, shared by desktop startup.
import { desktopEnvironment } from "../../sdk/system/environment/internal/ui-environment.ts";
import { isMobile } from "../../sdk/system/environment/internal/mobile.ts";
import { createDesktopPager } from "../../sdk/system/desktops.ts";
import { applyEdge, edgeForPoint, getEdge, initEdge, isVertical, taskbarEdge } from "./edge.ts";
import { clockDependencies } from "./clock.ts";
import { initTaskbarContextMenu } from "./context-menu.ts";
import { quickLaunchDependencies, bindQuickLaunch } from "./quick-launch.ts";
import { showDesktopDependencies } from "./show-desktop.ts";
import { startMenuDependencies, bindStartMenu } from "./start-menu.ts";
import { taskButtonsDependencies } from "./task-buttons.ts";
import { trayDependencies } from "./tray.ts";
import { initVolume } from "./volume.ts";
import { taskbarPlacement } from "../../sdk/platform/taskbar-placement.ts";
import { createDesktopSession, type DesktopSessionOptions } from "../desktop-session.ts";
export function createDesktopShell(options: Omit<DesktopSessionOptions, "services">) {
  const session = createDesktopSession({
    ...options,
    services: {
      startMenu: startMenuDependencies,
      quickLaunch: quickLaunchDependencies,
      taskButtons: taskButtonsDependencies,
      tray: trayDependencies,
      clock: clockDependencies(),
      showDesktop: showDesktopDependencies,
      taskbar: {
        desktopEnvironment,
        isMobile,
        taskbarEdge,
        isVertical,
        taskbarOwnsFrame: () => taskbarPlacement().ownsFrame(),
        placeTaskbar: (edge, thickness) => {
          taskbarPlacement().place(edge, thickness);
        },
        createDesktopPager,
        initEdge,
        initTaskbarContextMenu,
        initVolume,
        edgeForPoint,
        getEdge,
        applyEdge,
      },
    },
  });
  const unbind = bindQuickLaunch(session.quickLaunch);
  const unbindMenu = bindStartMenu(session.menu);
  return {
    ...session,
    dispose(this: void) {
      unbind();
      unbindMenu();
      session.dispose();
    },
  };
}
