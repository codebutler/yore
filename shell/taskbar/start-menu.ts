// Browser services for the shared, owned Start menu.
import { desktopEnvironment } from "../../sdk/system/environment/internal/ui-environment.ts";
import { list as vfsList, stat as vfsStat, mkAlias, isSharedPath } from "../../sdk/system/files.ts";
import { APPS, appContextItems } from "../../sdk/system/apps.ts";
import { glyphForEntry } from "../../sdk/system/icons.ts";
import { openEntry } from "../../sdk/system/files/internal/file-opener.ts";
import { lockScreen } from "../../sdk/system/screensaver.ts";
import { showLogOffDialog } from "../boot-session.ts";
import { TOPIC_META_TAP } from "../meta-tracker.ts";
import { isAppInputCaptured, onGlobalKeys } from "../../sdk/platform/input.ts";
import { emit as busEmit, on as busOn } from "../../sdk/system/bus.ts";
import { isMobile } from "../../sdk/system/environment/internal/mobile.ts";
import { getEdge } from "./edge.ts";
import { workingArea } from "../../sdk/system/windows/internal/index.ts";
import { getIdentity } from "../../sdk/system/neighbors/identity.ts";
import { openRunDialog } from "../run-dialog.ts";
import { prefersReducedMotion } from "../../sdk/platform/preferences.ts";
import { isNarrowViewport } from "./responsive.ts";
import { fxEnabled } from "../../sdk/system/appearance/internal/window-effects.ts";
import { controlBounds } from "../../sdk/platform/display.ts";
import { scheduleFrame } from "../../sdk/platform/scheduling.ts";
import { onStartMenuCloseRequest } from "../../sdk/platform/shell-state.ts";
import type { StartMenuDependencies, createStartMenu } from "./start-menu-instance.ts";
export const TOPIC_START_MENU_OPENED = "yore.startmenu.opened";
export const startMenuDependencies = {
  desktopEnvironment,
  get appsById() {
    return APPS;
  },
  vfsList,
  vfsStat,
  mkAlias,
  isSharedPath,
  appContextItems,
  glyphForEntry,
  openEntry,
  lockScreen,
  showLogOffDialog,
  openRunDialog,
  onMetaTap: (callback) => busOn(TOPIC_META_TAP, callback),
  onOpened: () => busEmit(TOPIC_START_MENU_OPENED),
  isAppInputCaptured,
  onGlobalKeys,
  isMobile,
  getEdge,
  workingArea,
  getIdentity,
  isNarrowViewport,
  prefersReducedMotion,
  menuBlink: () => fxEnabled("menuBlink"),
  controlBounds,
  scheduleFrame,
  onStartMenuCloseRequest,
} satisfies Omit<
  StartMenuDependencies,
  "isQlPinned" | "pinToQuickLaunch" | "unpinFromQuickLaunch" | "findPinByTarget"
>;

// Existing browser callers address the menu owned by the current session.
let current: ReturnType<typeof createStartMenu> | null = null;
export function bindStartMenu(menu: ReturnType<typeof createStartMenu>) {
  if (current) throw new Error("Start menu already bound");
  current = menu;
  return () => {
    if (current === menu) current = null;
  };
}
export function closeStartMenu() {
  current?.closeStartMenu();
}
