// A Wrench package's runtime: the full desktop runtime (../yoreos.ts), with
// the package's own app provider (its `.wap` from the package's resources).
// Only a Wrench package's generated package.ts imports this module
// (scripts/native/scriptc/standalone/build-app.ts), so a native app's graph
// carries neither the desktop nor Wren.
import { bindSeam } from "../seams.ts";
import { createDesktopRuntime } from "../yoreos.ts";
import { registerPackagedApps } from "./apps.ts";
import { composeDesktopHostServices } from "../../desktop-host-service-composition.ts";
import { startAppProviders } from "../../../sdk/system/apps.ts";
import {
  bindFileSystem,
  type FileSystemHost,
} from "../../../sdk/system/files/internal/files-binding.ts";
import type { AppPackage } from "../../../scripts/native/scriptc/standalone/package.ts";
import { unavailable } from "../unavailable.ts";
import bindMacosLinkOpener from "./services/link-opener.ts";
import type { PackagedRuntime, PackagedSessionOptions } from "./session.ts";

/** A Wrench package: the full desktop runtime, with the package's own app
 *  provider (its `.wap` from the package's resources). */
export async function startWrenchRuntime(
  pkg: AppPackage,
  files: FileSystemHost,
  readAsset: (path: string) => Promise<ArrayBuffer>,
  options: PackagedSessionOptions,
): Promise<PackagedRuntime> {
  // The desktop runtime takes the files bound by its host.
  const unbindFiles = bindSeam("bindFileSystem", () => bindFileSystem(files));
  let desktop: Awaited<ReturnType<typeof createDesktopRuntime>>;
  try {
    desktop = await createDesktopRuntime({
      ...options,
      services: composeDesktopHostServices({ engine: () => null, webContent: () => null }),
      vfs: files,
      bundledWaps: pkg.bundledWaps,
      appProviders: () => registerPackagedApps(pkg, readAsset),
      backgroundServices: [],
      bootServices: [],
      missingApp: (id) => unavailable(id, "macos-app"),
    });
  } catch (error) {
    unbindFiles();
    throw error;
  }
  let stopProviders: (() => void | Promise<void>) | null = null;
  try {
    stopProviders = await startAppProviders();
  } catch (error) {
    try {
      await desktop.dispose();
    } finally {
      unbindFiles();
    }
    throw error;
  }
  // The desktop's link opener sends a web address to Surf, which a package
  // has none of: a link opens as a native app's does (the Mac's browser).
  const releaseLinks = await bindMacosLinkOpener({
    environment: options.environment,
    platform: options.platform,
    clipboard: null,
    provide: () => unavailable("Filling a host service", "macos-app"),
  });
  const signal = desktop.runtime.getProc(pkg.initialApp).signal;
  const stop = stopProviders;
  return {
    windows: desktop.windows,
    signal,
    async open() {
      await desktop.runtime.openApp(pkg.initialApp);
    },
    async requestQuit() {
      await desktop.runtime.quitApp(pkg.initialApp);
      return signal.aborted;
    },
    async dispose() {
      try {
        await releaseLinks();
        await stop();
      } finally {
        try {
          await desktop.dispose();
        } finally {
          unbindFiles();
        }
      }
    },
  };
}
