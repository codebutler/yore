// Browser compatibility adapter for the explicitly owned application runtime.
// Importing app-runtime.ts is pure. Importing this legacy module intentionally
// creates the browser generation's one runtime and binds the historical named
// exports to it while callers migrate to an explicit composition root.
import { scheduleFrame } from "../sdk/platform/scheduling.ts";
import { APPS as STATIC_APPS } from "./app-catalog.ts";
import { createAppRuntime } from "./app-runtime.ts";
import { emit as busEmit, on as busOn } from "./bus.ts";
import { closeWindow, SHOW_HIDE_MS, TOPIC_WINDOW_CLOSED } from "./window-actions.ts";
import { semanticWindowForHandle } from "./window-manager/semantic-window.ts";
import type { WindowClosedSettlement } from "./window-close-events.ts";

export type {
  AppFactoryContext,
  AppCreateSpec,
  AppInstance,
  AppManifest,
  AppModule,
  AppProcessScope,
  CreatableFile,
} from "./app-registry-types.ts";

export const TOPIC_PROCESSES_CHANGED = "yore.processes.changed";
export const TOPIC_SERVICES_CHANGED = "yore.services.changed";

export const browserAppRuntime = createAppRuntime({
  catalog: STATIC_APPS,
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
  // This compatibility composition currently provides only the real immutable
  // process identity. The reviewed browser host cut will extend the same
  // context with bound window/persistence services; it must not use an ambient
  // environment lookup or a placeholder service meanwhile.
  createFactoryContext: (scope) => Object.freeze({ appId: scope.appId }),
  // Kept lazy because gui-app.ts imports this compatibility module. Loading
  // these modules while constructing the adapter would reintroduce the cycle
  // A2 is extracting from the runtime core.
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

export const {
  APPS,
  registerDynamicApp,
  unregisterDynamicApp,
  captureProcessScope,
  getProc,
  registerWindow,
  unregisterWindow,
  appWindows,
  isAppWindowVisible,
  registerTrayIcon,
  unregisterTrayIcon,
  quitApp,
  maybeQuit,
  killApp,
  replaceAppModuleForDevelopment,
  listRunningProcesses,
  registerService,
  listActiveServices,
  notifyServicesChanged,
  loadAppModule,
  openApp,
  toggleAppVisibility,
  isAppActive,
  startApp,
  stopApp,
  currentVisualId,
  isGameActive,
  eligibleSaverIds,
  appsByKind,
  appsByCategory,
  appPackages,
  ownerOfPackage,
  appPath,
  creatableFiles,
  iconForType,
} = browserAppRuntime;
