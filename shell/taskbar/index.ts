// Browser services for the shared taskbar composition.
import { desktopEnvironment } from "../../sdk/system/environment/internal/ui-environment.ts";
import { isMobile } from "../../sdk/system/environment/internal/mobile.ts";
import { createDesktopBuzz } from "../../sdk/system/desktops.ts";
import { applyEdge, edgeForPoint, getEdge, initEdge, isVertical, taskbarEdge } from "./edge.ts";
import { createClock } from "./clock.ts";
import { initTaskbarContextMenu } from "./context-menu.ts";
import { createQuickLaunch } from "./quick-launch.ts";
import { createShowDesktop } from "./show-desktop.ts";
import {
  closeStartMenu,
  initStartMenu,
  positionQuickLaunchRoot,
  startMenuOpen,
  toggleStartMenu,
} from "./start-menu.ts";
import { createTaskButtons } from "./task-buttons.ts";
import { createTray } from "./tray.ts";
import { initVolume } from "./volume.ts";
import { installDomStyles } from "../../sdk/platform/renderer/dom-styles.ts";
import { hostsEnabled, setHostedTaskbarDock } from "../../sdk/platform/compositor.ts";
import { createTaskbar } from "./composition.ts";
installDomStyles();
export function initTaskbar() {
  return createTaskbar({
    desktopEnvironment,
    isMobile,
    taskbarEdge,
    isVertical,
    hostsEnabled,
    setHostedTaskbarDock,
    closeStartMenu,
    initStartMenu,
    positionQuickLaunchRoot,
    startMenuOpen,
    toggleStartMenu,
    createQuickLaunch,
    createTaskButtons,
    createTray,
    createClock,
    createDesktopBuzz,
    createShowDesktop,
    initEdge,
    initTaskbarContextMenu,
    initVolume,
    edgeForPoint,
    getEdge,
    applyEdge,
  });
}
