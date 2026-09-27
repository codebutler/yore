import { bindWindowMounts } from "../sdk/system/windows/mount.ts";
import { setWindowPresenter } from "../sdk/gui/internal/window-presenter.ts";
import { bindAppRuntime, registerAppProvider } from "../sdk/system/apps.ts";
// The desktop entry point chooses its renderer before launching any UI.
// Library imports cannot install or replace the desktop's environment.
import { bootstrapDomUi } from "../sdk/platform/renderer/dom-bootstrap.ts";
import { scheduleFrame } from "../sdk/platform/scheduling.ts";
import { windowAt } from "../sdk/platform/window.ts";
import { desktopRoot } from "../sdk/platform/window.ts";
import { APP_TABLE as STATIC_APPS } from "./app-table.ts";
import {
  TOPIC_PROCESSES_CHANGED,
  TOPIC_SERVICES_CHANGED,
} from "../sdk/system/apps/internal/app-runtime-events.ts";
import { createBrowserWindowMounts } from "../sdk/system/windows/internal/browser-window-mounts.ts";
import { emit as busEmit, on as busOn } from "../sdk/system/bus.ts";
import { createDesktopAppRuntime } from "../sdk/system/apps/internal/desktop-runtime-composition.ts";
import { createDesktopUiDisposer } from "./desktop-ui-disposal.ts";
import { installDesktopEnvironment } from "../sdk/system/environment/internal/ui-environment.ts";
import { loadGeom, saveGeom } from "../sdk/system/windows/internal/window-geom-store.ts";
import {
  closeWindow,
  hideWindowGroup,
  SHOW_HIDE_MS,
  showWindowGroup,
  TOPIC_BEFORE_CLOSE,
} from "../sdk/system/windows.ts";
import {
  TOPIC_WINDOW_CLOSED,
  type WindowClosedSettlement,
} from "../sdk/system/windows/internal/window-close-events.ts";
import {
  desktopWindows,
  disposeBrowserDesktopWindows,
} from "../sdk/system/windows/internal/browser-desktop-window-system.ts";
import {
  semanticWindowForHandle,
  semanticWindowHandle,
} from "../sdk/system/windows/internal/semantic-window.ts";
import type { AppUrlIntentResult } from "../sdk/system/apps/internal/app-registry-types.ts";
import { vfs } from "../sdk/system/files/internal/browser-files.ts";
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
  vfs: vfs,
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
      import("../sdk/system/windows/toolkit-app.ts"),
      import("../sdk/system/documents.ts"),
      import("../sdk/system/files.ts"),
      import("../sdk/system/windows/internal/index.ts"),
      import("../sdk/system/windows.ts"),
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
const unbindAppRuntime = bindAppRuntime(browserAppRuntime);
bindWindowMounts(windowMounts);
setWindowPresenter({
  present(win, { owner, title, bodySize }) {
    const app = owner?.app() ?? "system";
    void windowMounts
      .mountExistingWindow(
        win,
        {
          app,
          title: win.name(),
          label: title,
          ...(bodySize
            ? { contentWidth: bodySize.width, contentHeight: bodySize.height }
            : { width: 600, height: 420 }),
        },
        browserAppRuntime.captureProcessScope(app),
      )
      .then(
        () => win.title(win.getTitle()),
        (error: unknown) =>
          console.warn("[mountWindow] a window built in code failed to show:", error),
      );
  },
});
registerAppProvider(() =>
  import("../sdk/wren/droplets.ts").then(({ restoreDroplets }) => restoreDroplets()),
);
let disposeShell = () => {};
const disposeDesktopUi = createDesktopUiDisposer({
  disposeShell: () => disposeShell(),
  disposeApplications: browserAppRuntime.dispose,
  unbindApplications: unbindAppRuntime,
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
  ownShell(dispose: () => void) {
    disposeShell = dispose;
  },
};
