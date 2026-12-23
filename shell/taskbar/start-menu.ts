// Browser services for the shared, owned Start menu.
import { desktopEnvironment } from "../../sdk/system/environment/internal/ui-environment.ts";
import {
  folder,
  list as vfsList,
  stat as vfsStat,
  mkAlias,
  isSharedPath,
} from "../../sdk/system/files.ts";
import { APPS, appContextItems } from "../../sdk/system/apps.ts";
import { glyphForEntry } from "../../sdk/system/icons.ts";
import { openEntry } from "../../sdk/system/files/internal/file-opener.ts";
import { lockScreen } from "../../sdk/system/screensaver.ts";
import { showLogOffDialog } from "../boot-session.ts";
import { computerActions } from "../../sdk/platform/session.ts";
import { TOPIC_META_TAP } from "../meta-tracker.ts";
import { isAppInputCaptured, onGlobalKeys } from "../../sdk/platform/input.ts";
import { emit as busEmit, on as busOn } from "../../sdk/system/bus.ts";
import { isMobile } from "../../sdk/system/environment/internal/mobile.ts";
import { getEdge } from "./edge.ts";
import { workingArea } from "../../sdk/system/windows/internal/index.ts";
import { getIdentity } from "../../sdk/system/neighbors/identity.ts";
import { openRunDialog } from "../run-dialog.ts";
import { isNarrowViewport } from "./responsive.ts";
import { notifyMenuItemHover } from "../../sdk/gui/internal/menu-engine.ts";
import { controlBounds } from "../../sdk/platform/display.ts";
import { onStartMenuCloseRequest } from "../../sdk/platform/shell-state.ts";
import type {
  StartMenuDependencies,
  StartMenuItem,
  createStartMenu,
} from "./start-menu-instance.ts";
export const TOPIC_START_MENU_OPENED = "yore.startmenu.opened";
let platformItems: (() => Promise<StartMenuItem[]>) | null = null;
/** Puts a platform's own programs and places at the top of the Start menu, in
 *  place of Yore's volumes; read each time it opens. Returns the release. */
export function provideStartMenuItems(items: () => Promise<StartMenuItem[]>): () => void {
  if (platformItems) throw new Error("The Start menu's items are already provided");
  platformItems = items;
  return () => {
    if (platformItems === items) platformItems = null;
  };
}
export const startMenuDependencies = {
  desktopEnvironment,
  get appsById() {
    return APPS;
  },
  vfsList,
  vfsStat,
  desktopFolder: () => folder("desktop"),
  mkAlias,
  isSharedPath,
  appContextItems,
  glyphForEntry,
  openEntry,
  lockScreen,
  showLogOffDialog,
  canShutDown: () => computerActions().includes("shutdown"),
  openRunDialog,
  onMetaTap: (callback) => busOn(TOPIC_META_TAP, callback),
  onOpened: () => {
    busEmit(TOPIC_START_MENU_OPENED);
  },
  isAppInputCaptured,
  onGlobalKeys,
  isMobile,
  getEdge,
  workingArea,
  getIdentity,
  isNarrowViewport,
  onItemHover: notifyMenuItemHover,
  controlBounds,
  scheduleFrame: (callback) => desktopEnvironment().services.scheduler.frame(callback),
  onStartMenuCloseRequest,
  platformItems: () => platformItems?.() ?? null,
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
