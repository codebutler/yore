import type { Dispose } from "../../../gui/widget-kernel.ts";
import type { Window } from "../../../gui/toolkit.ts";
import type { AppProcessScope, AppWindowContext } from "./app-registry-types.ts";
import type { DesktopWindowSystem } from "../../windows/internal/desktop-window-system.ts";
import type { WindowManifest } from "../../windows/internal/window-mount-contract.ts";

export interface DesktopWindowMountProvider {
  mountWindow(manifest: WindowManifest, processScope: AppProcessScope | null): Promise<Window>;
}

export interface AppWindowContextDependencies {
  readonly mounts: DesktopWindowMountProvider;
  readonly windowSystem: DesktopWindowSystem;
  readonly show: (appWindow: Window) => void;
  readonly hide: (appWindow: Window) => void;
  readonly close: (appWindow: Window) => Promise<boolean>;
  readonly onBeforeClose: (appWindow: Window, callback: () => void) => Dispose;
}

/** Bind the finite desktop-window surface to one exact process generation. */
export function createAppWindowContext(
  processScope: AppProcessScope,
  dependencies: AppWindowContextDependencies,
): AppWindowContext {
  const assertWindow = (appWindow: Window): void => {
    if (!processScope.ownsWindow(appWindow))
      throw new Error(`Window is not owned by the current ${processScope.appId} process`);
  };
  return Object.freeze({
    mount: (manifest: WindowManifest) => {
      if (manifest.app !== processScope.appId)
        return Promise.reject(
          new Error(`Window app ${manifest.app} does not match ${processScope.appId}`),
        );
      if (!processScope.current())
        return Promise.reject(new Error(`Application process is stale: ${processScope.appId}`));
      return dependencies.mounts.mountWindow(manifest, processScope);
    },
    windows: () => processScope.windows(),
    frontmost: () => {
      if (!processScope.current()) return null;
      const appWindow = dependencies.windowSystem.frontmost(processScope.appId);
      // DesktopWindowSystem.frontmost supplies the visibility policy; the
      // process scope contributes only exact generation/acquisition ownership.
      return appWindow && processScope.ownsWindow(appWindow) ? appWindow : null;
    },
    show: (appWindow: Window) => {
      assertWindow(appWindow);
      dependencies.show(appWindow);
    },
    hide: (appWindow: Window) => {
      assertWindow(appWindow);
      dependencies.hide(appWindow);
    },
    close: (appWindow: Window) => {
      assertWindow(appWindow);
      return dependencies.close(appWindow);
    },
    onBeforeClose: (appWindow: Window, callback: () => void) => {
      assertWindow(appWindow);
      const dispose = dependencies.onBeforeClose(appWindow, callback);
      try {
        const releaseOwnership = processScope.own(dispose);
        return () => {
          dispose();
          releaseOwnership();
        };
      } catch (error) {
        dispose();
        throw error;
      }
    },
  });
}
