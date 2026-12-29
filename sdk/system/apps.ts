// Public application service. The desktop composition supplies its single runtime.
import type { AppRuntime } from "./apps/internal/app-runtime.ts";
import type { AppManifest } from "./apps/internal/app-registry-types.ts";
let runtime: AppRuntime | null = null;
export let APPS: Record<string, AppManifest> = Object.create(null) as Record<string, AppManifest>;
/** Bind the one public desktop runtime. Release only after its application
 * cleanup has finished: tray/window teardown still calls this public service. */
export function bindAppRuntime(value: AppRuntime): () => void {
  if (runtime) throw new Error("Application runtime already bound");
  runtime = value;
  const runtimeApps = (value as { APPS?: Record<string, AppManifest> }).APPS;
  APPS = runtimeApps ?? (Object.create(null) as Record<string, AppManifest>);
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (runtime !== value) return;
    runtime = null;
    APPS = Object.create(null) as Record<string, AppManifest>;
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
  AppCredit,
  AppFactoryContext,
  AppCreateSpec,
  AppInstance,
  AppManifest,
  AppModule,
  AppPackageSpec,
  AppProcessScope,
  CreatableFile,
} from "./apps/internal/app-registry-types.ts";

export const registerDynamicApp: AppRuntime["registerDynamicApp"] = (...args) => {
  currentRuntime().registerDynamicApp(...args);
};
export const registerProvidedApp: AppRuntime["registerProvidedApp"] = (...args) => {
  currentRuntime().registerProvidedApp(...args);
};
export const unregisterProvidedApp: AppRuntime["unregisterProvidedApp"] = (...args) => {
  currentRuntime().unregisterProvidedApp(...args);
};
export const unregisterDynamicApp: AppRuntime["unregisterDynamicApp"] = (...args) => {
  currentRuntime().unregisterDynamicApp(...args);
};
export const captureProcessScope: AppRuntime["captureProcessScope"] = (...args) =>
  currentRuntime().captureProcessScope(...args);
export const getProc: AppRuntime["getProc"] = (...args) => currentRuntime().getProc(...args);
export const registerWindow: AppRuntime["registerWindow"] = (...args) => {
  currentRuntime().registerWindow(...args);
};
export const unregisterWindow: AppRuntime["unregisterWindow"] = (...args) => {
  currentRuntime().unregisterWindow(...args);
};
/**
 * The app's open windows (none when it is not running).
 *
 * @example
 * ```ts
 * import { appWindows } from "../../sdk/system/apps.ts";
 * for (const w of appWindows("text")) console.log(w.getTitle());
 * ```
 */
export const appWindows: AppRuntime["appWindows"] = (...args) =>
  currentRuntime().appWindows(...args);
export const isAppWindowVisible: AppRuntime["isAppWindowVisible"] = (...args) =>
  currentRuntime().isAppWindowVisible(...args);
export const registerTrayIcon: AppRuntime["registerTrayIcon"] = (...args) => {
  currentRuntime().registerTrayIcon(...args);
};
export const unregisterTrayIcon: AppRuntime["unregisterTrayIcon"] = (...args) => {
  currentRuntime().unregisterTrayIcon(...args);
};
/**
 * Quits the app as its Quit menu would: each window may ask to save first,
 * and cancelling one keeps the app running. Resolves once the app is gone
 * (or the user cancelled).
 *
 * @example
 * ```ts
 * import { quitApp } from "../../sdk/system/apps.ts";
 * await quitApp("calc");
 * ```
 */
export const quitApp: AppRuntime["quitApp"] = (...args) => currentRuntime().quitApp(...args);
export const maybeQuit: AppRuntime["maybeQuit"] = (...args) => {
  currentRuntime().maybeQuit(...args);
};
export const killApp: AppRuntime["killApp"] = (...args) => {
  currentRuntime().killApp(...args);
};
/** Ends an app whose source is leaving with the desktop: no prompts, but its
 *  onQuit is awaited before its windows go (a document's last save lands). */
export const retireApp: AppRuntime["retireApp"] = (...args) => currentRuntime().retireApp(...args);
export const replaceAppModuleForDevelopment: AppRuntime["replaceAppModuleForDevelopment"] = (
  ...args
) => currentRuntime().replaceAppModuleForDevelopment(...args);
export const listRunningProcesses: AppRuntime["listRunningProcesses"] = (...args) =>
  currentRuntime().listRunningProcesses(...args);
export const registerService: AppRuntime["registerService"] = (...args) => {
  currentRuntime().registerService(...args);
};
export const serviceUsesPackage: AppRuntime["serviceUsesPackage"] = (...args) =>
  currentRuntime().serviceUsesPackage(...args);
export const serviceRuns: AppRuntime["serviceRuns"] = (...args) =>
  currentRuntime().serviceRuns(...args);
export const stopServiceRuns: AppRuntime["stopServiceRuns"] = (...args) =>
  currentRuntime().stopServiceRuns(...args);
export const listActiveServices: AppRuntime["listActiveServices"] = (...args) =>
  currentRuntime().listActiveServices(...args);
export const notifyServicesChanged: AppRuntime["notifyServicesChanged"] = (...args) => {
  currentRuntime().notifyServicesChanged(...args);
};
/**
 * The app's running instance, created (but not shown) if it is not running
 * yet. It is how one app hands off to another: call a method the other app
 * publishes on its instance, never import its modules.
 *
 * @example
 * ```ts
 * import { loadAppModule } from "../../sdk/system/apps.ts";
 * const help = await loadAppModule("help");
 * help.show?.({ topic: "ref:system/files" });
 * ```
 */
export const loadAppModule: AppRuntime["loadAppModule"] = (...args) =>
  currentRuntime().loadAppModule(...args);
/**
 * Opens the app: shows its window, launching it first if it is not running,
 * or starts a wallpaper, screensaver or game. It never hides what is already
 * showing.
 *
 * @example
 * ```ts
 * import { openApp } from "../../sdk/system/apps.ts";
 * await openApp("calc");
 * ```
 */
export const openApp: AppRuntime["openApp"] = (...args) => currentRuntime().openApp(...args);
export const toggleAppVisibility: AppRuntime["toggleAppVisibility"] = (...args) =>
  currentRuntime().toggleAppVisibility(...args);
export const isAppActive: AppRuntime["isAppActive"] = (...args) =>
  currentRuntime().isAppActive(...args);
export const startApp: AppRuntime["startApp"] = (...args) => currentRuntime().startApp(...args);
/** Starts a visual directly. For the screen saver runner alone, which ends it on a key or a click. */
export const startVisual: AppRuntime["startVisual"] = (...args) =>
  currentRuntime().startVisual(...args);
export const stopApp: AppRuntime["stopApp"] = (...args) => {
  currentRuntime().stopApp(...args);
};
export const currentVisualId: AppRuntime["currentVisualId"] = (...args) =>
  currentRuntime().currentVisualId(...args);
export const eligibleSaverIds: AppRuntime["eligibleSaverIds"] = (...args) =>
  currentRuntime().eligibleSaverIds(...args);
export const appsByKind: AppRuntime["appsByKind"] = (...args) =>
  currentRuntime().appsByKind(...args);
export const appsByCategory: AppRuntime["appsByCategory"] = (...args) =>
  currentRuntime().appsByCategory(...args);
export { appFolder } from "./apps/internal/app-categories.ts";
export const appPackages: AppRuntime["appPackages"] = (...args) =>
  currentRuntime().appPackages(...args);
export const ownerOfPackage: AppRuntime["ownerOfPackage"] = (...args) =>
  currentRuntime().ownerOfPackage(...args);
export const appPath: AppRuntime["appPath"] = (...args) => currentRuntime().appPath(...args);
export const creatableFiles: AppRuntime["creatableFiles"] = (...args) =>
  currentRuntime().creatableFiles(...args);
export const iconForType: AppRuntime["iconForType"] = (...args) =>
  currentRuntime().iconForType(...args);

export interface AppProvider {
  readonly id: string;
  /** Populate the filesystem before any provider registers app records. */
  prepare?(): Promise<void> | void;
  /** Read the prepared filesystem, register apps, and watch for changes. */
  start?():
    | Promise<(() => void | Promise<void>) | undefined>
    | Promise<void>
    | (() => void | Promise<void>)
    | undefined;
}
const providers: AppProvider[] = [];
let providerSessionActive = false;
export function registerAppProvider(provider: AppProvider): () => void {
  if (providers.some((entry) => entry.id === provider.id))
    throw new Error(`App provider ${provider.id} is already registered.`);
  providers.push(provider);
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    const index = providers.indexOf(provider);
    if (index !== -1) providers.splice(index, 1);
  };
}
export async function startAppProviders(): Promise<() => Promise<void>> {
  if (providerSessionActive) throw new Error("App providers are already running.");
  providerSessionActive = true;
  const stops: Array<() => void | Promise<void>> = [];
  const starting = [...providers];
  let stopping: Promise<void> | null = null;
  const stopAll = () => {
    if (stopping) return stopping;
    stopping = (async () => {
      const failures: unknown[] = [];
      for (const stop of stops.splice(0).reverse()) {
        try {
          await stop();
        } catch (error) {
          failures.push(error);
        }
      }
      providerSessionActive = false;
      if (failures.length) throw new AggregateError(failures, "App provider cleanup failed");
    })();
    return stopping;
  };
  try {
    for (const provider of starting) await provider.prepare?.();
    for (const provider of starting) {
      const stop = await provider.start?.();
      if (stop) stops.push(stop);
    }
  } catch (error) {
    try {
      await stopAll();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "App provider startup failed");
    }
    throw error;
  }
  return stopAll;
}
export function appContextItems(id: string | null | undefined) {
  return id ? (APPS[id]?.contextItems?.() ?? []) : [];
}
