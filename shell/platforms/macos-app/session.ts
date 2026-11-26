// The package chooses the initial app, and the files are the Mac's own. A
// native app's package boots only its own composition (./runtime.ts): the
// window system, its one app and the bindings it needs. A Wrench package
// keeps the full desktop runtime (../yoreos.ts), which its `.wap` runtime
// needs; that path is imported only when such a package starts, so a native
// app never carries it. A native app's optional bindings (the clipboard, the
// link opener, …) are the build's choice from its import graph, handed in
// by the emitted main.ts (scripts/native/scriptc/standalone/service-bindings.ts).
import type { DesktopHostPlatform } from "../yoreos.ts";
import { bindSeam } from "../seams.ts";
import { appWindows } from "../../../sdk/system/apps.ts";
import {
  bindFileSystem,
  type FileSystemHost,
} from "../../../sdk/system/files/internal/files-binding.ts";
import type { AppPackage } from "../../../scripts/native/scriptc/standalone/package.ts";
import { bindLifecycleHost } from "../../../sdk/platform/lifecycle.ts";
import { bindPortableLinkBase } from "../../../sdk/platform/portable-link-base.ts";
import type { UiEnvironment } from "../../../sdk/platform/ui-environment.ts";
import type { ClipboardHost } from "../../../sdk/platform/clipboard.ts";
import {
  environmentRootHost,
  type DesktopRootHost,
} from "../../../sdk/system/windows/internal/semantic-window-mounts.ts";
import { unavailable } from "../unavailable.ts";
import { createSingleAppRuntime, type SingleAppBinding } from "./runtime.ts";

export interface PackagedSessionOptions {
  readonly environment: UiEnvironment;
  /** Where windows are realized; the environment itself when absent. */
  readonly root?: DesktopRootHost;
  readonly platform: DesktopHostPlatform;
  /** Hears the app leaving (a quit, a restart). */
  readonly onSuspend: (callback: () => void) => () => void;
  /** The optional seams the app's code reaches (the build's choice); a
   *  Wrench package's full runtime binds its own. */
  readonly bindings: readonly SingleAppBinding[];
  /** The OS clipboard, for the clipboard binding (absent: none). */
  readonly clipboard?: ClipboardHost | null;
}

/** What the session's runtime gives it, whichever composition it is. */
interface PackagedRuntime {
  readonly windows: Awaited<ReturnType<typeof createSingleAppRuntime>>["windows"];
  readonly signal: AbortSignal;
  open(): Promise<void>;
  requestQuit(): Promise<boolean>;
  dispose(): Promise<void>;
}

/** The seams every packaged native app is given: Copy Link's web address. */
function packagedBindings(platform: DesktopHostPlatform): SingleAppBinding[] {
  return [
    () => bindSeam("bindPortableLinkBase", () => bindPortableLinkBase(platform.portableLinkBase)),
  ];
}

/** A Wrench package: the full desktop runtime, with the package's own app
 *  provider (its `.wap` from the package's resources). */
async function startWrenchRuntime(
  pkg: AppPackage,
  files: FileSystemHost,
  readAsset: (path: string) => Promise<ArrayBuffer>,
  options: PackagedSessionOptions,
): Promise<PackagedRuntime> {
  const [
    { createDesktopRuntime },
    { registerPackagedApps },
    { composeDesktopHostServices },
    apps,
    { default: bindMacosLinkOpener },
  ] = await Promise.all([
    import("../yoreos.ts"),
    import("./apps.ts"),
    import("../../desktop-host-service-composition.ts"),
    import("../../../sdk/system/apps.ts"),
    import("./services/link-opener.ts"),
  ]);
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
    stopProviders = await apps.startAppProviders();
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

export async function startPackagedSession(
  pkg: AppPackage,
  files: FileSystemHost,
  readAsset: (path: string) => Promise<ArrayBuffer>,
  options: PackagedSessionOptions,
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
    const manifest = pkg.catalog[pkg.initialApp];
    let runtime: PackagedRuntime;
    if (pkg.bundledWaps.length) runtime = await startWrenchRuntime(pkg, files, readAsset, options);
    else {
      if (!manifest) throw new Error(`The package has no app “${pkg.initialApp}”`);
      runtime = await createSingleAppRuntime({
        app: { id: pkg.initialApp, manifest },
        environment: options.environment,
        root: options.root ?? environmentRootHost(options.environment),
        files,
        platform: options.platform,
        clipboard: options.clipboard ?? null,
        bindings: [...packagedBindings(options.platform), ...options.bindings],
      });
    }
    cleanup.push(() => runtime.dispose());
    return {
      windows: runtime.windows,
      signal: runtime.signal,
      /** Opens the initial app as it opens by itself (a document app's
       *  Draft): what a launch with nothing to open shows. */
      openApp: () => runtime.open(),
      /** Whether the initial app has a window. */
      hasWindow: () => appWindows(pkg.initialApp).length > 0,
      requestQuit: () => runtime.requestQuit(),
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
