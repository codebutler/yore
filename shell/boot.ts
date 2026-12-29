import { installCursorTracker } from "../sdk/system/appearance/internal/cursor.ts";
import { installMetaTracker } from "./meta-tracker.ts";
import { init as initWindows } from "../sdk/system/windows/internal/index.ts";
import { createDesktopShell } from "./taskbar/index.ts";
import { initDesktop, type DesktopBackgroundServices } from "./desktop/index.ts";
import { initDesktopContextMenu } from "./desktop/context-menu.ts";
import { initWindowShortcuts } from "./window-shortcuts.ts";
import { initWindowSwitcher } from "./window-switcher.ts";
import { initVirtualDesktops } from "../sdk/system/desktops.ts";
import { initRunDialog } from "./run-dialog.ts";
import { providePickerBrowseView } from "../sdk/system/dialog/internal/file-picker-browse.ts";
import { provideOpenWithChooser } from "../sdk/system/files/internal/open-with-chooser.ts";
import { runStartupItems } from "./startup.ts";
import { startAppProviders } from "../sdk/system/apps.ts";
import { initScreensaver } from "../sdk/system/screensaver/internal/policy.ts";
import { runSaver, isSaverActive, disposeScreensaverRunner } from "./screensaver-runner.ts";
import { pushHandler } from "../sdk/system/keyboard.ts";
import { providePainterWorkers } from "../sdk/gui/internal/painter-workers.ts";
import { spawnPainterWorker } from "../sdk/platform/drawing/painter-worker-host.ts";
import { initClipboard } from "../sdk/system/clipboard/internal/clipboard.ts";
import {
  installScriptingBridges,
  _uninstallScriptingBridges,
} from "../sdk/system/scripting/internal/system-events.ts";
import { seedSystemDefaults, type HomeSeedScope } from "./system-defaults.ts";
import { canPickHostDirectory } from "../sdk/platform/files.ts";
import type { UiEnvironment } from "../sdk/platform/ui-environment.ts";
import type { AppRuntime } from "../sdk/system/apps/internal/app-runtime.ts";
import type { AppVfs } from "../sdk/system/files/internal/vfs-instance.ts";
import type { DesktopWindowSystem } from "../sdk/system/windows/internal/desktop-window-system.ts";
import type { DesktopHostPlatform } from "./platforms/yoreos.ts";
import type { DesktopBootService, DesktopBootServices } from "./boot-services.ts";

// Promise rejection handlers forward the logger's opaque completion; keep
// runtime console member lookup, receiver and promise adoption unchanged.
declare const console: Omit<typeof globalThis.console, "error"> & {
  error(...args: unknown[]): unknown;
};

/** One actual desktop feature sequence. Host bootstrap supplies the initialized
 * renderer, storage, and application/window owners; it never assembles features. */
export interface DesktopBootOptions {
  readonly bootServices?: DesktopBootServices;
  readonly backgroundServices?: DesktopBackgroundServices;
  environment: UiEnvironment;
  runtime: AppRuntime;
  windows: DesktopWindowSystem;
  vfs: AppVfs;
  platform: Pick<DesktopHostPlatform, "desktop">;
}

export interface DesktopBoot {
  dispose(this: void): Promise<void>;
}

export async function startDesktop(
  options: DesktopBootOptions,
  progress: (label: string, fraction: number) => void = () => {},
  homeSeedScope?: HomeSeedScope,
  startupItems: (onItem: (name: string) => void) => Promise<void> = runStartupItems,
): Promise<DesktopBoot> {
  const stops: Array<() => void | Promise<void>> = [];
  let active = true;
  const services: DesktopBootService[] = [];
  let hostRemount: Promise<void> = Promise.resolve();
  let disposal: Promise<void> | null = null;
  const own = (stop: () => void | Promise<void>) => {
    stops.push(stop);
  };
  const dispose = (): Promise<void> => {
    if (disposal) return disposal;
    active = false;
    const failures: unknown[] = [];
    const servicesStopped: Promise<void>[] = [];
    disposal = Promise.resolve().then(async () => {
      for (const stop of stops.splice(0).reverse()) {
        try {
          await stop();
        } catch (error) {
          failures.push(error);
        }
      }
      // The filesystem binding stays owned until started remount work settles.
      await hostRemount;
      await Promise.all(servicesStopped);
      if (failures.length) throw new AggregateError(failures, "Desktop startup cleanup failed");
    });
    for (const service of services) {
      try {
        const stopped = service.beginShutdown?.();
        if (stopped !== undefined)
          servicesStopped.push(
            stopped.catch((error: unknown) => {
              failures.push(error);
            }),
          );
      } catch (error) {
        failures.push(error);
      }
    }
    return disposal;
  };
  try {
    for (const createService of options.bootServices ?? []) services.push(createService());
    own(installMetaTracker());
    own(installCursorTracker());

    providePainterWorkers(spawnPainterWorker);
    own(() => {
      providePainterWorkers(null);
    });
    // The file picker (a system dialog) shows the file manager's browse view,
    // which is shell chrome; hand it over here instead of the picker importing
    // it. Loaded the first time a picker opens.
    own(
      providePickerBrowseView(() =>
        import("./file-manager/file-browse-view.ts").then((m) => m.createPickerBrowseView),
      ),
    );
    // Opening a file nothing claims asks with the file manager's Open With
    // dialog: shell chrome too, handed to the file opener the same way.
    own(
      provideOpenWithChooser(() =>
        import("./file-manager/open-with-dialog.ts").then((m) => m.openWithDialog),
      ),
    );

    // Providers populate app files, then register from those files before
    // defaults create shortcuts and the desktop begins listing apps.
    progress("Discovering applications…", 0.35);
    const stopProviders = await startAppProviders();
    own(stopProviders);

    // Seed the first-boot defaults (desktop icons + Quick Launch pins) — app-owned
    // content (e.g. the Notes scratch welcome body) is seeded lazily by the owner.
    progress("Preparing your files and settings…", 0.5);
    await seedSystemDefaults(options.environment.services.assets, homeSeedScope);

    // Register the shared layered surface styles before taskbar and desktop
    // startup can create body-mounted toolkit surfaces. The renderer owns this
    // contract; app-styles remains lazy until the first isolated surface needs it.

    // Taskbar must mount before eager apps can register their tray
    // icon during boot.
    progress("Building the desktop…", 0.55);
    const desktopSession = createDesktopShell(options);
    own(desktopSession.dispose);

    // The renderer's turn with the mounted shell (the DOM renderer installs
    // its html-in-canvas hosts here when the flag is on).
    options.platform.desktop.shellMounted();

    for (const service of services) service.afterShellMounted?.(own);

    // Host-folder mounts (File System Access API): re-mount every
    // remembered directory handle so the volumes reappear at the computer
    // root. Permission is NOT requested here (no user gesture at boot) —
    // the first double-click into a volume re-authorizes. Chromium-only;
    // the feature gate keeps the module out of other browsers' boot.
    if (canPickHostDirectory()) {
      hostRemount = import("../sdk/system/files/internal/host-mount.ts")
        .then((m) => {
          if (active) return m.remountRemembered();
          return undefined;
        })
        .catch((error: unknown) => {
          console.error("[desktop] remembered host mounts failed:", error);
        });
    }

    // Tray icons are now registered by each app the first time it boots
    // (Amp and Buzz on first show). The tray icon IS the "this app is running"
    // indicator — no pre-registering
    // from the system.

    own(initWindows());
    own(await initDesktop(options.backgroundServices ?? []));
    // Desktop icons may change the desktop's box (the DOM hosts re-pin).
    options.platform.desktop.desktopLaidOut();
    own(initDesktopContextMenu());
    own(initWindowShortcuts());
    own(initWindowSwitcher(options.platform.desktop.ownsAltTab));
    own(initVirtualDesktops());
    own(initRunDialog());
    own(
      initScreensaver({
        run: (id, options) =>
          void runSaver(id, { keyboard: pushHandler, ...options }).catch((error: unknown) => {
            console.error("[screensaver] takeover failed", error);
          }),
        isActive: isSaverActive,
        dispose: disposeScreensaverRunner,
      }),
    );
    own(initClipboard());
    installScriptingBridges();
    own(_uninstallScriptingBridges);
    for (const service of services) service.beforeStartupItems?.(own);

    // Startup applications can now rely on a complete desktop and services.
    progress("Preparing Quick Launch…", 0.75);
    await desktopSession.quickLaunch.ready();
    progress("Opening startup items…", 0.85);
    await startupItems((name) => {
      progress(`Opening ${name}…`, 0.85);
    });
    desktopSession.finishBootstrap();
    progress("Finishing the desktop…", 0.95);

    return { dispose };
  } catch (error) {
    try {
      await dispose();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "Desktop startup and rollback failed");
    }
    throw error;
  }
}
