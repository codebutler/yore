// Transitional browser compatibility names bound immutably to the single
// concrete composition. Pure runtimes import app-runtime.ts or
// desktop-runtime-composition.ts and never pass through this adapter.
import { browserAppRuntime } from "../../shell/bootstrap-ui.ts";
export { TOPIC_PROCESSES_CHANGED, TOPIC_SERVICES_CHANGED } from "./apps/internal/app-runtime-events.ts";

export type {
  AppFactoryContext,
  AppCreateSpec,
  AppInstance,
  AppManifest,
  AppModule,
  AppProcessScope,
  CreatableFile,
} from "./apps/internal/app-registry-types.ts";

export { browserAppRuntime };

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
