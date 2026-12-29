// Browser services for the shared, owned Quick Launch implementation.
import { desktopEnvironment } from "../../sdk/system/environment/internal/ui-environment.ts";
import {
  appDataFolder,
  list,
  stat,
  patch,
  remove,
  resolveAlias,
  mkAlias,
  watch,
} from "../../sdk/system/files.ts";
import { APPS, loadAppModule, openApp } from "../../sdk/system/apps.ts";
import { reportLaunchFailure } from "../../sdk/system/apps/internal/launch-alert.ts";
import { openEntry } from "../../sdk/system/files/internal/file-opener.ts";
import { glyphForEntry, glyphForApp } from "../../sdk/system/icons.ts";
import { isMobile } from "../../sdk/system/environment/internal/mobile.ts";
import { isVertical, taskbarEdge } from "./edge.ts";
import { isNarrowViewport, onNarrowViewportChange } from "./responsive.ts";
import type {
  createQuickLaunchInstance,
  QuickLaunchDependencies,
} from "./quick-launch-instance.ts";
export type { LauncherRecord } from "./quick-launch-instance.ts";
export const quickLaunchDependencies: QuickLaunchDependencies = {
  desktopEnvironment,
  vfs: { list, stat, patch, remove, resolveAlias, mkAlias, watch, appDataFolder },
  get appsById() {
    return APPS;
  },
  loadAppModule,
  openApp,
  openEntry,
  glyphForEntry,
  glyphForApp,
  isMobile,
  isVertical,
  taskbarEdge,
  isNarrowViewport,
  onNarrowViewportChange,
  onError: (action, error) => {
    console.error(`[quick-launch] ${action} failed:`, error);
  },
  reportLaunchFailure,
};
type QuickLaunch = ReturnType<typeof createQuickLaunchInstance>;
let current: QuickLaunch | null = null;
export function bindQuickLaunch(instance: QuickLaunch) {
  if (current) throw new Error("Quick Launch already bound");
  current = instance;
  return () => {
    if (current === instance) current = null;
  };
}
/** Whether there is a taskbar to pin to. */
export const hasQuickLaunch = () => current !== null;
function quickLaunch(): QuickLaunch {
  if (!current) throw new Error("Desktop session has not started");
  return current;
}
export const isPinned: QuickLaunch["isPinned"] = (...args) => quickLaunch().isPinned(...args);
export const pinToQuickLaunch: QuickLaunch["pinToQuickLaunch"] = (...args) =>
  quickLaunch().pinToQuickLaunch(...args);
export const unpinFromQuickLaunch: QuickLaunch["unpinFromQuickLaunch"] = (...args) =>
  quickLaunch().unpinFromQuickLaunch(...args);
export const findPinByTarget: QuickLaunch["findPinByTarget"] = (...args) =>
  quickLaunch().findPinByTarget(...args);
