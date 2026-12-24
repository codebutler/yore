import { bindPortableLinkBase } from "../../sdk/platform/portable-link-base.ts";
import type { DesktopPresentation } from "./desktop-presentation.ts";
export { PLAIN_DESKTOP_PRESENTATION, type DesktopPresentation } from "./desktop-presentation.ts";
import { bindFilePanelHost, type FilePanelHost } from "../../sdk/platform/file-panels.ts";
import { bindSeam } from "./seams.ts";
import { shellViewport } from "../../sdk/platform/viewport.ts";
import { installWindowStack } from "../../sdk/platform/window-stack.ts";
import {
  frontmostAt,
  stackedWindow,
} from "../../sdk/system/windows/internal/window-stack-query.ts";
import { bindWindowMounts } from "../../sdk/system/windows/mount.ts";
import { attachHostServices } from "../../sdk/gui/internal/host-services.ts";
import type { UiHostServices } from "../../sdk/gui/internal/host-services.ts";
import type { DesktopBackgroundServices } from "../desktop/index.ts";
import type { DesktopBootServices } from "../boot-services.ts";
import type { BundledWap } from "../../sdk/system/apps/internal/app-volumes.ts";
import { bindAppRuntime } from "../../sdk/system/apps.ts";
// The desktop entry point chooses its renderer before launching any UI.
// Library imports cannot install or replace the desktop's environment.
import { registerDesktopAppProviders } from "../app-providers.ts";
import {
  TOPIC_PROCESSES_CHANGED,
  TOPIC_SERVICES_CHANGED,
} from "../../sdk/system/apps/internal/app-runtime-events.ts";
import { createDesktopWindowMounts } from "../../sdk/system/windows/internal/browser-window-mounts.ts";
import { emit as busEmit, on as busOn } from "../../sdk/system/bus.ts";
import { alertDialog } from "../../sdk/system/dialog.ts";
import { createDesktopAppRuntime } from "../../sdk/system/apps/internal/desktop-runtime-composition.ts";
import { reportLaunchFailure } from "../../sdk/system/apps/internal/launch-alert.ts";
import { createDesktopUiDisposer } from "../desktop-ui-disposal.ts";
import { installDesktopEnvironment } from "../../sdk/system/environment/internal/ui-environment.ts";
import { loadGeom, saveGeom } from "../../sdk/system/windows/internal/window-geom-store.ts";
import {
  closeWindow,
  hideWindowGroup,
  SHOW_HIDE_MS,
  showWindowGroup,
  TOPIC_BEFORE_CLOSE,
} from "../../sdk/system/windows.ts";
import {
  TOPIC_WINDOW_CLOSED,
  type WindowClosedSettlement,
} from "../../sdk/system/windows/internal/window-close-events.ts";
import {
  createDesktopWindowSystem,
  bindDesktopWindowSystem,
} from "../../sdk/system/windows/internal/desktop-window-binding.ts";
import type { UiEnvironment } from "../../sdk/platform/ui-environment.ts";
import type { AppVfs } from "../../sdk/system/files/internal/vfs-instance.ts";
import {
  environmentRootHost,
  type DesktopRootHost,
} from "../../sdk/system/windows/internal/semantic-window-mounts.ts";
import type { AppUrlIntentResult } from "../../sdk/system/apps/internal/app-registry-types.ts";
import { activateSaver } from "../../sdk/system/screensaver.ts";
import { setShortcutPlatform } from "../../sdk/gui/shortcuts.ts";
import { installLinkOpener } from "../link-opener.ts";
import { installCrashScreen, type FaultHost } from "../bsod.ts";
import { bindShareKeeping } from "../../sdk/system/sync/internal/keeping.ts";
import { setMainTellHandler } from "../../sdk/system/scripting/internal/tell-transport.ts";

/** What only the host knows. The desktop's boot policy is the same on every
 * host; these are its inputs. */
export interface DesktopHostPlatform {
  /** Shortcut hints spell keys for this keyboard ("⇧⌘Z" on a Mac). */
  readonly isApple: boolean;
  /** Browser chrome can take window/tab keys before a page receives keydown. */
  readonly browserTab?: boolean;
  /** A standalone OS presentation can delegate HTTP links to the system browser. */
  readonly openHttp?: (url: string) => Promise<AppUrlIntentResult>;
  /** Web deployment opened by a portable link copied from this desktop. */
  readonly portableLinkBase: string;
  /** Where Open, Save and Choose Folder come from (the Yore picker on YoreOS). */
  readonly filePanels: FilePanelHost;
  /** Uncaught faults the crash screen reports, and how it starts over. */
  readonly faults: FaultHost;
  /** The internal URL the desktop was opened with (an invite link), taken
   * once after the desktop is revealed; null when there is none. */
  launchLink(): string | null;
  /** The renderer's own steps while the desktop starts. */
  readonly desktop: DesktopPresentation;
}

export interface DesktopRuntimeOptions {
  readonly bootServices: DesktopBootServices;
  readonly backgroundServices: DesktopBackgroundServices;
  readonly services: UiHostServices;
  readonly bundledWaps: readonly BundledWap[];
  /** Binds the engines of the apps this desktop runs itself (`bindWebEngines`,
   *  engines/all.ts); the returned function lets them go. A desktop that runs
   *  none of those apps binds none, and carries none. */
  readonly bindEngines: () => () => void;
  /** Registers where the apps come from; the returned function removes them.
   *  The desktop's providers (installed files, droplets) when none is given. */
  readonly appProviders?: () => () => void;
  /** The desktop's UI environment. The runtime attaches `services` unless
   *  the host already attached its own set. */
  readonly environment: UiEnvironment;
  readonly vfs: AppVfs;
  readonly scrollY?: () => number;
  readonly onSuspend: (callback: () => void) => () => void;
  readonly root?: DesktopRootHost;
  readonly platform: DesktopHostPlatform;
  /** What asking for an app that is not registered throws ("Unknown app"
   *  when absent; a standalone Wrench app names the app it cannot reach). */
  readonly missingApp?: (id: string) => never;
}

/** The original application/window construction, shared by every desktop host.
 * Storage, identity, VFS and rendering capabilities are bound by the host first.
 * This owner releases its bindings after applications finish shutting down;
 * it does not dispose host-owned storage or the rendering environment. */
export async function createDesktopRuntime(options: DesktopRuntimeOptions) {
  // Before anything mounts into the environment (a late attach throws). A
  // host that attached its own services (a test's sandbox) keeps them; the
  // set outlives a failed construction, so a retry finds it attached.
  if (!options.environment.hasHostServices)
    attachHostServices(options.environment, options.services);
  const cleanup: Array<() => void | Promise<void>> = [];
  // Runtime/window owners are unshifted ahead of these process-wide services.
  // Finish already accepted imports while the host's VFS binding is still live.
  cleanup.push(
    (await import("../file-manager/external-drop.ts")).beginExternalDropImports(),
    (await import("../../sdk/system/files/internal/file-transfer.ts")).beginFileExports(),
    (await import("../../sdk/system/speech/internal/lifetime.ts")).beginSpeechSession(),
    (await import("../../sdk/platform/media.ts")).beginAudioMediaSession(),
    (await import("../../sdk/system/files/internal/magic.ts")).beginMagicSnifferSession(),
  );
  const rollback = async () => {
    const errors: unknown[] = [];
    for (const stop of cleanup.splice(0)) {
      try {
        await stop();
      } catch (error) {
        errors.push(error);
      }
    }
    try {
      await options.environment.retirement.settled();
    } catch (error) {
      errors.push(error);
    }
    if (errors.length) throw new AggregateError(errors, "Desktop runtime cleanup failed");
  };
  try {
    const uninstall = installDesktopEnvironment(options.environment);
    cleanup.push(uninstall);
    // The crash screen draws through the environment just installed.
    cleanup.unshift(installCrashScreen(options.platform.faults));
    setShortcutPlatform(options.platform.isApple ? "mac" : "other", options.platform.browserTab);
    cleanup.unshift(() => {
      setShortcutPlatform("other");
    });
    // A clicked link in styled text opens through the URL registry.
    cleanup.unshift(
      bindSeam("bindPortableLinkBase", () =>
        bindPortableLinkBase(options.platform.portableLinkBase),
      ),
    );
    // Open, Save and Choose Folder ask the platform's file panels.
    cleanup.unshift(
      bindSeam("bindFilePanelHost", () => bindFilePanelHost(options.platform.filePanels)),
    );
    // Shared folders are followed in the background, whichever app joined them.
    cleanup.unshift(bindSeam("bindShareKeeping", () => bindShareKeeping({ keeps: true })));
    cleanup.unshift(installLinkOpener());
    cleanup.unshift(options.bindEngines());
    const releaseViewport = shellViewport.install({
      read: () => options.environment.services.geometry.read(),
      subscribe: (listener) => options.environment.services.geometry.subscribe(listener),
      scrollY: options.scrollY ?? (() => 0),
    });
    cleanup.unshift(releaseViewport);
    const desktopWindows = createDesktopWindowSystem(options.environment.services.scheduler);
    cleanup.unshift(() => {
      desktopWindows.dispose();
    });
    const unbindWindows = bindSeam("bindDesktopWindowSystem", () =>
      bindDesktopWindowSystem(desktopWindows),
    );
    cleanup.splice(1, 0, unbindWindows);
    // Cross-window drags (DocumentLayout's tabs and DockLayout's panels) ask
    // which window is under the pointer; the answer is the window system's
    // own stacking.
    const releaseWindowStack = installWindowStack((x, y, exclude) =>
      frontmostAt(desktopWindows.windows().map(stackedWindow), x, y, exclude),
    );
    cleanup.unshift(releaseWindowStack);
    const windowMounts = createDesktopWindowMounts({
      environment: options.environment,
      windowSystem: desktopWindows,
      geometry: { load: loadGeom, save: saveGeom },
      root: options.root ?? environmentRootHost(options.environment),
    });
    cleanup.unshift(windowMounts.dispose);
    const runtime = createDesktopAppRuntime({
      catalog: {},
      ...(options.missingApp ? { missingApp: options.missingApp } : {}),
      vfs: options.vfs,
      events: {
        processesChanged: () => {
          busEmit(TOPIC_PROCESSES_CHANGED);
        },
        servicesChanged: () => {
          busEmit(TOPIC_SERVICES_CHANGED);
        },
        onWindowClosed: (handler) => busOn<WindowClosedSettlement>(TOPIC_WINDOW_CLOSED, handler),
        appDied: ({ label }, error) =>
          void alertDialog(`${label} quit unexpectedly.\n\n${error.message}`, {
            title: `${label} Quit`,
          }),
        // A launch that fails says so, whichever launcher dropped it.
        launchFailed: reportLaunchFailure,
        playSaver: activateSaver,
      },
      scheduling: {
        setTimeout: (callback, milliseconds) => globalThis.setTimeout(callback, milliseconds),
        clearTimeout: (timer) => {
          globalThis.clearTimeout(timer);
        },
        setInterval: (callback, milliseconds) => globalThis.setInterval(callback, milliseconds),
        clearInterval: (timer) => {
          globalThis.clearInterval(timer);
        },
        scheduleFrame: (callback) => options.environment.services.scheduler.frame(callback),
      },
      windows: {
        showHideMilliseconds: SHOW_HIDE_MS,
        close: closeWindow,
      },
      appContext: {
        assets: options.environment.services.assets,
        openHttp:
          options.platform.openHttp ??
          (async (url: string): Promise<AppUrlIntentResult> => {
            await runtime.openApp("surf", { url });
            return Object.freeze({ disposition: "opened", target: "in-process-content" });
          }),
        onSuspend: options.onSuspend,
      },
      appWindows: {
        mounts: windowMounts,
        windowSystem: desktopWindows,
        show: showWindowGroup,
        hide: hideWindowGroup,
        close: closeWindow,
        onBeforeClose: (appWindow, callback) => {
          let active = true;
          const off = busOn(TOPIC_BEFORE_CLOSE, (closing: unknown) => {
            if (!active || closing !== appWindow) return;
            active = false;
            off();
            callback();
          });
          return () => {
            if (!active) return;
            active = false;
            off();
          };
        },
      },
      loadDevelopmentHost: async () => {
        const [guiApp, documentWindow, vfs, windowManager, windowActions] = await Promise.all([
          import("../../sdk/system/windows/toolkit-app.ts"),
          import("../../sdk/system/documents.ts"),
          import("../../sdk/system/files.ts"),
          import("../../sdk/system/windows/internal/index.ts"),
          import("../../sdk/system/windows.ts"),
        ]);
        return {
          isInstanceWindow: guiApp.isInstanceWindow,
          currentPath: documentWindow.currentPath,
          stat: vfs.stat,
          activeWindow: windowManager.activeSemanticWindow,
          minimizeWindow: windowActions.minimizeWindow,
          showWindowGroup: windowActions.showWindowGroup,
          releaseInstanceWindow: guiApp.releaseInstanceWindowForDevelopment,
          instanceWindowRebuilt: guiApp.instanceWindowRebuilt,
        };
      },
    });
    cleanup.unshift(runtime.dispose);
    const unbindAppRuntime = bindSeam("bindAppRuntime", () => bindAppRuntime(runtime));
    cleanup.splice(1, 0, unbindAppRuntime);
    const unbindMounts = bindSeam("bindWindowMounts", () => bindWindowMounts(windowMounts));
    cleanup.splice(2, 0, unbindMounts);
    cleanup.splice(
      2,
      0,
      options.appProviders?.() ?? registerDesktopAppProviders(options.bundledWaps),
    );
    cleanup.splice(
      2,
      0,
      setMainTellHandler(async (id, verb, args, opts) => {
        const { tell } = await import("../../sdk/system/scripting/apps.ts");
        return await tell(id, verb, args ?? undefined, opts);
      }),
    );

    const shellStops: Array<() => void | Promise<void>> = [];
    const disposeShell = async () => {
      const failures: unknown[] = [];
      for (const stop of shellStops.splice(0).reverse()) {
        try {
          await stop();
        } catch (error) {
          failures.push(error);
        }
      }
      if (failures.length === 1) throw failures[0];
      if (failures.length) throw new AggregateError(failures, "Desktop shell cleanup failed");
    };
    let terminal = false;
    const disposeOwners = createDesktopUiDisposer({
      disposeShell: () => disposeShell(),
      disposeApplications: rollback,
      disposeWindowMounts: () => {},
      disposeWindowSystem: () => {},
      uninstallEnvironment: () => {},
      disposeHost: () => {},
    });
    return {
      bootServices: options.bootServices,
      backgroundServices: options.backgroundServices,
      environment: options.environment,
      platform: options.platform,
      vfs: options.vfs,
      runtime,
      windows: desktopWindows,
      windowMounts,
      dispose(this: void) {
        terminal = true;
        return disposeOwners();
      },
      ownShell(stop: () => void | Promise<void>) {
        if (terminal) return stop();
        shellStops.push(stop);
      },
    };
  } catch (error) {
    try {
      await rollback();
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        "Desktop runtime construction and rollback failed",
      );
    }
    throw error;
  }
}
