// Browser services for the shared taskbar composition.
import { desktopEnvironment } from "../../sdk/system/environment/internal/ui-environment.ts";
import { isMobile } from "../../sdk/system/environment/internal/mobile.ts";
import { createDesktopBuzz } from "../../sdk/system/desktops.ts";
import { applyEdge, edgeForPoint, getEdge, initEdge, isVertical, taskbarEdge } from "./edge.ts";
import { clockDependencies } from "./clock.ts";
import { initTaskbarContextMenu } from "./context-menu.ts";
import { quickLaunchDependencies, bindQuickLaunch } from "./quick-launch.ts";
import { showDesktopDependencies } from "./show-desktop.ts";
import { startMenuDependencies, bindStartMenu } from "./start-menu.ts";
import { taskButtonsDependencies } from "./task-buttons.ts";
import { trayDependencies } from "./tray.ts";
import { initVolume } from "./volume.ts";
import { installDomStyles } from "../../sdk/platform/renderer/dom-styles.ts";
import { hostsEnabled, setHostedTaskbarDock } from "../../sdk/platform/compositor.ts";
import { createDesktopSession } from "../desktop-session.ts";
import { desktopUi } from "../bootstrap-ui.ts";
import { vfs } from "../../sdk/system/files/internal/browser-files.ts";
installDomStyles();
export function createBrowserDesktopSession() {
  const session = createDesktopSession({
    environment: desktopEnvironment(),
    runtime: desktopUi.apps,
    windows: desktopUi.windows,
    vfs,
    services: {
      startMenu: startMenuDependencies,
      quickLaunch: quickLaunchDependencies,
      taskButtons: taskButtonsDependencies,
      tray: trayDependencies,
      clock: clockDependencies(),
      showDesktop: showDesktopDependencies,
      desktopSurface: () => null,
      windowIntentsHandledByHost: true,
      taskbar: {
        desktopEnvironment,
        isMobile,
        taskbarEdge,
        isVertical,
        hostsEnabled,
        setHostedTaskbarDock,
        createDesktopBuzz,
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
    dispose() {
      unbind();
      unbindMenu();
      session.dispose();
    },
  };
}
