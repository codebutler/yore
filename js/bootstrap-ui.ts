// The desktop entry point chooses its renderer before launching any UI.
// Library imports cannot install or replace the desktop's environment.
import { bootstrapDomUi } from "../sdk/platform/renderer/dom-bootstrap.ts";
import { scheduleFrame } from "../sdk/platform/scheduling.ts";
import { windowAt } from "../sdk/platform/window.ts";
import { desktopRoot } from "../sdk/platform/window.ts";
import { APPS as STATIC_APPS } from "./app-catalog.ts";
import { TOPIC_PROCESSES_CHANGED, TOPIC_SERVICES_CHANGED } from "./app-runtime-events.ts";
import { createBrowserWindowMounts } from "./browser-window-mounts.ts";
import { emit as busEmit, on as busOn } from "./bus.ts";
import { createDesktopAppRuntime } from "./desktop-runtime-composition.ts";
import { createDesktopUiDisposer } from "./desktop-ui-disposal.ts";
import { installDesktopEnvironment } from "./ui-environment.ts";
import { loadGeom, saveGeom } from "./window-geom-store.ts";
import {
  closeWindow,
  hideWindowGroup,
  SHOW_HIDE_MS,
  showWindowGroup,
  TOPIC_BEFORE_CLOSE,
} from "./window-actions.ts";
import { TOPIC_WINDOW_CLOSED, type WindowClosedSettlement } from "./window-close-events.ts";
import {
  desktopWindows,
  disposeBrowserDesktopWindows,
} from "./window-manager/browser-desktop-window-system.ts";
import { semanticWindowForHandle, semanticWindowHandle } from "./window-manager/semantic-window.ts";
import type { AppUrlIntentResult } from "./app-registry-types.ts";
import { appVfs } from "./vfs/index.ts";
import { onPageHide } from "../sdk/platform/lifecycle.ts";

async function openBrowserHttp(url: string): Promise<AppUrlIntentResult> {
  await browserAppRuntime.openApp("surf", { url });
  return Object.freeze({ disposition: "opened", target: "in-process-content" });
}

const host = bootstrapDomUi();
const uninstall = installDesktopEnvironment(host.environment);
const windowMounts = createBrowserWindowMounts({
  environment: host.environment,
  windowSystem: desktopWindows,
  geometry: { load: loadGeom, save: saveGeom },
  desktopRoot,
  loadCanvasKit: host.loadCanvasKit,
});
export const browserAppRuntime = createDesktopAppRuntime({
  catalog: STATIC_APPS,
  vfs: appVfs,
  events: {
    processesChanged: () => busEmit(TOPIC_PROCESSES_CHANGED),
    servicesChanged: () => busEmit(TOPIC_SERVICES_CHANGED),
    onWindowClosed: (handler) => busOn<WindowClosedSettlement>(TOPIC_WINDOW_CLOSED, handler),
  },
  scheduling: {
    setTimeout: (callback, milliseconds) => globalThis.setTimeout(callback, milliseconds),
    clearTimeout: (timer) => globalThis.clearTimeout(timer),
    setInterval: (callback, milliseconds) => globalThis.setInterval(callback, milliseconds),
    clearInterval: (timer) => globalThis.clearInterval(timer),
    scheduleFrame,
  },
  windows: {
    showHideMilliseconds: SHOW_HIDE_MS,
    close: closeWindow,
  },
  appContext: {
    assets: host.environment.services.assets,
    openHttp: openBrowserHttp,
    onSuspend: onPageHide,
  },
  appWindows: {
    mounts: windowMounts,
    windowSystem: desktopWindows,
    show: showWindowGroup,
    hide: hideWindowGroup,
    close: closeWindow,
    onBeforeClose: (appWindow, callback) => {
      const target = semanticWindowHandle(appWindow);
      if (!target) throw new Error("Window is not mounted in the browser host");
      let active = true;
      const off = busOn(TOPIC_BEFORE_CLOSE, (closing: unknown) => {
        if (!active || windowAt(closing) !== target) return;
        active = false;
        off();
        callback();
      });
      return () => {
        if (!active) return;
        active = false;
        off();
      };
    },
  },
  loadDevelopmentHost: async () => {
    const [guiApp, documentWindow, vfs, windowManager, windowActions] = await Promise.all([
      import("./gui-app.ts"),
      import("./document-window.ts"),
      import("./vfs/index.ts"),
      import("./window-manager/index.ts"),
      import("./window-actions.ts"),
    ]);
    return {
      isInstanceWindow: guiApp.isInstanceWindow,
      currentPath: documentWindow.currentPath,
      stat: vfs.stat,
      activeWindow: () => {
        const handle = windowManager.activeWindow();
        return handle ? semanticWindowForHandle(handle) : null;
      },
      minimizeWindow: windowActions.minimizeWindow,
      showWindowGroup: windowActions.showWindowGroup,
      releaseInstanceWindow: guiApp.releaseInstanceWindowForDevelopment,
      instanceWindowRebuilt: guiApp.instanceWindowRebuilt,
    };
  },
});
const disposeDesktopUi = createDesktopUiDisposer({
  disposeApplications: browserAppRuntime.dispose,
  disposeWindowMounts: windowMounts.dispose,
  disposeWindowSystem: disposeBrowserDesktopWindows,
  uninstallEnvironment: uninstall,
  disposeHost: host.dispose,
});
export const desktopUi = {
  environment: host.environment,
  apps: browserAppRuntime,
  windows: desktopWindows,
  windowMounts,
  dispose: disposeDesktopUi,
};
