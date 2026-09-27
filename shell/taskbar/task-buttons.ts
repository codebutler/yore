// Browser services for the shared task buttons.
import { desktopEnvironment } from "../../sdk/system/environment/internal/ui-environment.ts";
import { on as busOn } from "../../sdk/system/bus.ts";
import {
  listSemanticWindows,
  TOPIC_WINDOWS_CHANGED,
} from "../../sdk/system/windows/internal/index.ts";
import { isDesktopSwitching } from "../../sdk/system/desktops.ts";
import {
  closeWindow,
  minimizeWindow,
  restoreWindow,
  toggleMaximize,
} from "../../sdk/system/windows.ts";
import { APPS, appPath } from "../../sdk/system/apps.ts";
import { glyphForApp } from "../../sdk/system/icons.ts";
import { isMobile } from "../../sdk/system/environment/internal/mobile.ts";
import {
  isPinned as isQlPinned,
  pinToQuickLaunch,
  unpinFromQuickLaunch,
  findPinByTarget,
} from "./quick-launch.ts";
import { attachPreview } from "./task-preview.ts";
import { previewCaptureEnabled as canPreview } from "../../sdk/system/windows/internal/window-preview.ts";
import { isVertical, taskbarEdge } from "./edge.ts";
import { toggleShowDesktop } from "./show-desktop.ts";
import { viewport } from "../../sdk/platform/viewport.ts";
import { onWindowResize } from "../../sdk/platform/display.ts";
import { scheduleFrame } from "../../sdk/platform/scheduling.ts";
import { createTaskButtons as createInstance } from "./task-buttons-instance.ts";
export function createTaskButtons() {
  return createInstance({
    desktopEnvironment,
    appsById: APPS,
    listSemanticWindows,
    onWindowsChanged: (callback) => busOn(TOPIC_WINDOWS_CHANGED, callback),
    isDesktopSwitching,
    closeWindow,
    minimizeWindow,
    restoreWindow,
    toggleMaximize,
    appPath,
    glyphForApp,
    isMobile,
    isQlPinned,
    pinToQuickLaunch,
    unpinFromQuickLaunch,
    findPinByTarget,
    attachPreview,
    canPreview,
    isVertical,
    taskbarEdge,
    toggleShowDesktop,
    viewport,
    onWindowResize,
    scheduleFrame,
  });
}
