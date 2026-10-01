// Public application service. The desktop composition supplies its single runtime.
import type { AppRuntime } from "./apps/internal/app-runtime.ts";
import type { AppManifest } from "./apps/internal/app-registry-types.ts";
let runtime: AppRuntime | null = null;
export let APPS: Record<string, AppManifest> = Object.create(null);
/** Bind the one public desktop runtime. Release only after its application
 * cleanup has finished: tray/window teardown still calls this public service. */
export function bindAppRuntime(value: AppRuntime): () => void {
  if (runtime) throw new Error("Application runtime already bound");
  runtime = value;
  APPS = value.APPS;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (runtime !== value) return;
    runtime = null;
    APPS = Object.create(null);
  };
}
function currentRuntime(): AppRuntime {
  if (!runtime) throw new Error("Application runtime has not been composed");
  return runtime;
}
export {
  TOPIC_PROCESSES_CHANGED,
  TOPIC_SERVICES_CHANGED,
} from "./apps/internal/app-runtime-events.ts";

export type {
  AppFactoryContext,
  AppCreateSpec,
  AppInstance,
  AppManifest,
  AppModule,
  AppProcessScope,
  CreatableFile,
} from "./apps/internal/app-registry-types.ts";

export const registerDynamicApp: AppRuntime["registerDynamicApp"] = (...args) =>
  currentRuntime().registerDynamicApp(...args);
export const unregisterDynamicApp: AppRuntime["unregisterDynamicApp"] = (...args) =>
  currentRuntime().unregisterDynamicApp(...args);
export const captureProcessScope: AppRuntime["captureProcessScope"] = (...args) =>
  currentRuntime().captureProcessScope(...args);
export const getProc: AppRuntime["getProc"] = (...args) => currentRuntime().getProc(...args);
export const registerWindow: AppRuntime["registerWindow"] = (...args) =>
  currentRuntime().registerWindow(...args);
export const unregisterWindow: AppRuntime["unregisterWindow"] = (...args) =>
  currentRuntime().unregisterWindow(...args);
export const appWindows: AppRuntime["appWindows"] = (...args) =>
  currentRuntime().appWindows(...args);
export const isAppWindowVisible: AppRuntime["isAppWindowVisible"] = (...args) =>
  currentRuntime().isAppWindowVisible(...args);
export const registerTrayIcon: AppRuntime["registerTrayIcon"] = (...args) =>
  currentRuntime().registerTrayIcon(...args);
export const unregisterTrayIcon: AppRuntime["unregisterTrayIcon"] = (...args) =>
  currentRuntime().unregisterTrayIcon(...args);
export const quitApp: AppRuntime["quitApp"] = (...args) => currentRuntime().quitApp(...args);
export const maybeQuit: AppRuntime["maybeQuit"] = (...args) => currentRuntime().maybeQuit(...args);
export const killApp: AppRuntime["killApp"] = (...args) => currentRuntime().killApp(...args);
export const replaceAppModuleForDevelopment: AppRuntime["replaceAppModuleForDevelopment"] = (
  ...args
) => currentRuntime().replaceAppModuleForDevelopment(...args);
export const listRunningProcesses: AppRuntime["listRunningProcesses"] = (...args) =>
  currentRuntime().listRunningProcesses(...args);
export const registerService: AppRuntime["registerService"] = (...args) =>
  currentRuntime().registerService(...args);
export const listActiveServices: AppRuntime["listActiveServices"] = (...args) =>
  currentRuntime().listActiveServices(...args);
export const notifyServicesChanged: AppRuntime["notifyServicesChanged"] = (...args) =>
  currentRuntime().notifyServicesChanged(...args);
export const loadAppModule: AppRuntime["loadAppModule"] = (...args) =>
  currentRuntime().loadAppModule(...args);
export const openApp: AppRuntime["openApp"] = (...args) => currentRuntime().openApp(...args);
export const toggleAppVisibility: AppRuntime["toggleAppVisibility"] = (...args) =>
  currentRuntime().toggleAppVisibility(...args);
export const isAppActive: AppRuntime["isAppActive"] = (...args) =>
  currentRuntime().isAppActive(...args);
export const startApp: AppRuntime["startApp"] = (...args) => currentRuntime().startApp(...args);
export const stopApp: AppRuntime["stopApp"] = (...args) => currentRuntime().stopApp(...args);
export const currentVisualId: AppRuntime["currentVisualId"] = (...args) =>
  currentRuntime().currentVisualId(...args);
export const isGameActive: AppRuntime["isGameActive"] = (...args) =>
  currentRuntime().isGameActive(...args);
export const eligibleSaverIds: AppRuntime["eligibleSaverIds"] = (...args) =>
  currentRuntime().eligibleSaverIds(...args);
export const appsByKind: AppRuntime["appsByKind"] = (...args) =>
  currentRuntime().appsByKind(...args);
export const appsByCategory: AppRuntime["appsByCategory"] = (...args) =>
  currentRuntime().appsByCategory(...args);
export const appPackages: AppRuntime["appPackages"] = (...args) =>
  currentRuntime().appPackages(...args);
export const ownerOfPackage: AppRuntime["ownerOfPackage"] = (...args) =>
  currentRuntime().ownerOfPackage(...args);
export const appPath: AppRuntime["appPath"] = (...args) => currentRuntime().appPath(...args);
export const creatableFiles: AppRuntime["creatableFiles"] = (...args) =>
  currentRuntime().creatableFiles(...args);
export const iconForType: AppRuntime["iconForType"] = (...args) =>
  currentRuntime().iconForType(...args);

type AppProvider = () => Promise<unknown> | void;
const providers: AppProvider[] = [];
export function registerAppProvider(provider: AppProvider): () => void {
  providers.push(provider);
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    const index = providers.indexOf(provider);
    if (index !== -1) providers.splice(index, 1);
  };
}
export async function startAppProviders(): Promise<void> {
  for (const provider of providers.splice(0)) await provider();
}
export function appContextItems(id: string | null | undefined) {
  return id ? (APPS[id]?.contextItems?.() ?? []) : [];
}
