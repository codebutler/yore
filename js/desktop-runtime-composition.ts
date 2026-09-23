import type { AppRuntimeOptions } from "./app-runtime.ts";
import { createAppRuntime } from "./app-runtime.ts";
import { createAppWindowContext, type AppWindowContextDependencies } from "./app-window-context.ts";

export interface DesktopAppRuntimeOptions extends Omit<AppRuntimeOptions, "createFactoryContext"> {
  readonly appWindows: AppWindowContextDependencies;
}

/** Construct one application runtime after its concrete environment, mount
 * owner, and semantic window policy already exist. */
export function createDesktopAppRuntime(options: DesktopAppRuntimeOptions) {
  return createAppRuntime({
    catalog: options.catalog,
    events: options.events,
    scheduling: options.scheduling,
    windows: options.windows,
    loadDevelopmentHost: options.loadDevelopmentHost,
    createFactoryContext: (scope) =>
      Object.freeze({
        appId: scope.appId,
        windows: createAppWindowContext(scope, options.appWindows),
      }),
  });
}
