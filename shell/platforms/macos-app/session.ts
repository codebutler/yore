// The package chooses the initial app. Process ownership and window
// registration belong to the same runtime used by the desktop; the apps come
// from the package itself (./apps.ts), and the files are the Mac's own.
import { createDesktopRuntime, type DesktopRuntimeOptions } from "../yoreos.ts";
import { bindSeam } from "../seams.ts";
import { startAppProviders } from "../../../sdk/system/apps.ts";
import {
  bindFileSystem,
  type FileSystemHost,
} from "../../../sdk/system/files/internal/files-binding.ts";
import type { AppPackage } from "../../../scripts/native/scriptc/standalone/package.ts";
import { registerPackagedApps } from "./apps.ts";
import { bindLifecycleHost } from "../../../sdk/platform/lifecycle.ts";
import { unavailable } from "../unavailable.ts";

export async function startPackagedSession(
  pkg: AppPackage,
  files: FileSystemHost,
  readAsset: (path: string) => Promise<ArrayBuffer>,
  options: Omit<
    DesktopRuntimeOptions,
    "vfs" | "backgroundServices" | "bootServices" | "bundledWaps" | "appProviders"
  >,
) {
  const cleanup: Array<() => Promise<void> | void> = [];
  let stopping: Promise<void> | undefined;
  function dispose() {
    return (stopping ??= (async () => {
      const errors: unknown[] = [];
      for (const release of cleanup.splice(0).reverse()) {
        try {
          await release();
        } catch (error) {
          errors.push(error);
        }
      }
      if (errors.length) throw new AggregateError(errors, "Packaged session cleanup failed");
    })());
  }
  try {
    cleanup.push(bindSeam("bindFileSystem", () => bindFileSystem(files)));
    // The app's lifecycle: leaving (quit, a restart) is the window host's
    // suspend; the window's visibility is not reported yet.
    cleanup.push(
      bindSeam("bindLifecycleHost", () =>
        bindLifecycleHost({
          onUnhandledRejection(callback) {
            process.on("unhandledRejection", callback);
            return () => {
              process.off("unhandledRejection", callback);
            };
          },
          onPageHide: options.onSuspend,
          isPageHidden: () => unavailable("Window visibility", "macos-app"),
          onVisibilityChange: () => unavailable("Window visibility", "macos-app"),
        }),
      ),
    );
    const desktop = await createDesktopRuntime({
      ...options,
      vfs: files,
      bundledWaps: pkg.bundledWaps,
      appProviders: () => registerPackagedApps(pkg, readAsset),
      backgroundServices: [],
      bootServices: [],
    });
    cleanup.push(desktop.dispose);
    cleanup.push(await startAppProviders());
    const signal = desktop.runtime.getProc(pkg.initialApp).signal;
    return {
      windows: desktop.windows,
      signal,
      /** Opens the initial app as it opens by itself (a document app's
       *  Draft): what a launch with nothing to open shows. */
      async openApp() {
        await desktop.runtime.openApp(pkg.initialApp);
      },
      /** Whether the initial app has a window. */
      hasWindow: () => desktop.runtime.appWindows(pkg.initialApp).length > 0,
      async requestQuit() {
        await desktop.runtime.quitApp(pkg.initialApp);
        return signal.aborted;
      },
      dispose,
    };
  } catch (error) {
    try {
      await dispose();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "Packaged session startup failed");
    }
    throw error;
  }
}
