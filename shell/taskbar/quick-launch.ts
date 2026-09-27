// Browser services for the shared, owned Quick Launch implementation.
import { desktopEnvironment } from "../../sdk/system/environment/internal/ui-environment.ts";
import { list, stat, patch, remove, resolveAlias, mkAlias, watch } from "../../sdk/system/files.ts";
import { APPS, loadAppModule, openApp } from "../../sdk/system/apps.ts";
import { openEntry } from "../../sdk/system/files/internal/file-opener.ts";
import { glyphForEntry, glyphForApp } from "../../sdk/system/icons.ts";
import { isMobile } from "../../sdk/system/environment/internal/mobile.ts";
import { isVertical, taskbarEdge } from "./edge.ts";
import { mediaConditionMatches, onMediaConditionChange } from "../../sdk/platform/preferences.ts";
import { createQuickLaunchInstance } from "./quick-launch-instance.ts";
export type { LauncherRecord } from "./quick-launch-instance.ts";
const quickLaunch = createQuickLaunchInstance({
  desktopEnvironment,
  vfs: { list, stat, patch, remove, resolveAlias, mkAlias, watch },
  appsById: APPS,
  loadAppModule,
  openApp,
  openEntry,
  glyphForEntry,
  glyphForApp,
  isMobile,
  isVertical,
  taskbarEdge,
  mediaConditionMatches,
  onMediaConditionChange,
  onError: (action, error) => console.error(`[quick-launch] ${action} failed:`, error),
});
export const {
  isPinned,
  pinToQuickLaunch,
  unpinFromQuickLaunch,
  findPinByTarget,
  createQuickLaunch,
} = quickLaunch;
