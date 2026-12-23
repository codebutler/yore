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
import { appsLaunching } from "../../sdk/system/apps/internal/launching.ts";
import { glyphForApp } from "../../sdk/system/icons.ts";
import { isMobile } from "../../sdk/system/environment/internal/mobile.ts";
import { attachPreview } from "./task-preview.ts";
import { previewCaptureEnabled as canPreview } from "../../sdk/system/windows/internal/window-preview.ts";
import { isVertical, taskbarEdge } from "./edge.ts";
import type { TaskButtonsDependencies } from "./task-buttons-instance.ts";
export const taskButtonsDependencies = {
  desktopEnvironment,
  get appsById() {
    return APPS;
  },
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
  attachPreview,
  canPreview,
  isVertical,
  taskbarEdge,
  launching: appsLaunching,
  scheduleFrame: (callback) => desktopEnvironment().services.scheduler.frame(callback),
} satisfies Omit<
  TaskButtonsDependencies,
  | "viewport"
  | "onWindowResize"
  | "isQlPinned"
  | "pinToQuickLaunch"
  | "unpinFromQuickLaunch"
  | "findPinByTarget"
  | "toggleShowDesktop"
>;
