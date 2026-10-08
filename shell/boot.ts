import { installCursorTracker } from "../sdk/system/appearance/internal/cursor.ts";
import { installMetaTracker } from "./meta-tracker.ts";
import { init as initWindows } from "../sdk/system/windows/internal/index.ts";
import { createDesktopShell } from "./taskbar/index.ts";
import { initDesktop } from "./desktop/index.ts";
import { initDesktopContextMenu } from "./desktop/context-menu.ts";
import { initWindowShortcuts } from "./window-shortcuts.ts";
import { initVirtualDesktops } from "../sdk/system/desktops.ts";
import { initRunDialog } from "./run-dialog.ts";
import { providePickerBrowseView } from "../sdk/system/dialog/internal/file-picker-browse.ts";
import { runStartupItems } from "./startup.ts";
import { startAppProviders } from "../sdk/system/apps.ts";
import { initScreensaver } from "../sdk/system/screensaver/internal/policy.ts";
import { runSaver, isSaverActive, disposeScreensaverRunner } from "./screensaver-runner.ts";
import { pushHandler } from "../sdk/system/keyboard.ts";
import { providePainterWorkers } from "../sdk/gui/internal/painter-workers.ts";
import { spawnPainterWorker } from "../sdk/platform/drawing/painter-worker-host.ts";
import {
  provideEngineBusyNotice,
  provideGeckoServices,
} from "../sdk/gui/internal/engine-services.ts";
import { createGeckoController } from "../sdk/lib/gecko/controller.ts";
import { initClipboard } from "../sdk/system/clipboard/internal/clipboard.ts";
import {
  installScriptingBridges,
  _uninstallScriptingBridges,
} from "../sdk/system/scripting/internal/system-events.ts";
import { initNetwork } from "./tray/yorenet.ts";
import { seedSystemDefaults } from "./system-defaults.ts";
import { installAwareness } from "./awareness.ts";
import { readLocalStorage } from "../sdk/platform/storage.ts";
import { canPickHostDirectory } from "../sdk/platform/files.ts";
import { installDesktopHost } from "../sdk/platform/renderer/dom/compositor.ts";
import { reportBootPhase } from "./boot-session.ts";
import { installCyberFx } from "./cyber-fx/index.ts";
import {
  notifyDesktopHostLayoutChanged,
  prepareGridHighlightTitles,
} from "../sdk/platform/renderer/dom/desktop-bootstrap.ts";
import type * as VirtualNetwork from "../sdk/system/vnet.ts";
import type { UiEnvironment } from "../sdk/platform/ui-environment.ts";
import type { AppRuntime } from "../sdk/system/apps/internal/app-runtime.ts";
import type { AppVfs } from "../sdk/system/files/internal/vfs-instance.ts";
import type { DesktopWindowSystem } from "../sdk/system/windows/internal/desktop-window-system.ts";

/** One actual desktop feature sequence. Host bootstrap supplies the initialized
 * renderer, storage, and application/window owners; it never assembles features. */
export interface DesktopBootOptions {
  environment: UiEnvironment;
  runtime: AppRuntime;
  windows: DesktopWindowSystem;
  vfs: AppVfs;
}

export interface DesktopBoot {
  dispose(): Promise<void>;
}

export async function startDesktop(options: DesktopBootOptions): Promise<DesktopBoot> {
  const stops: Array<() => void | Promise<void>> = [];
  let active = true;
  let virtualNetwork: typeof VirtualNetwork | null = null;
  let networkRestore: Promise<void> = Promise.resolve();
  let hostRemount: Promise<void> = Promise.resolve();
  let disposal: Promise<void> | null = null;
  const own = (stop: () => void | Promise<void>) => {
    stops.push(stop);
  };
  const dispose = (): Promise<void> => {
    if (disposal) return disposal;
    active = false;
    // Cancel pending publication synchronously when the module is already here.
    // A desktop that booted with TCP/IP off may have enabled it later in Settings;
    // load it on teardown in that case without changing the lazy boot policy.
    const networkShutdown = virtualNetwork
      ? virtualNetwork.disable({ persist: false })
      : import("../sdk/system/vnet.ts").then((vnet) => vnet.disable({ persist: false }));
    const failures: unknown[] = [];
    const networkStopped = networkShutdown.catch((error: unknown) => {
      failures.push(error);
    });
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
      await networkRestore;
      await networkStopped;
      if (failures.length) throw new AggregateError(failures, "Desktop startup cleanup failed");
    });
    return disposal;
  };
  try {
    own(installMetaTracker());
    own(installCursorTracker());
    // VFS is already open; the first phase report starts the readout's clock.
    reportBootPhase("vfs");

    // Canvas.painterWorker(url): a TypeScript app's drawing worker.
    providePainterWorkers(spawnPainterWorker);
    own(() => providePainterWorkers(null));
    // A Gecko EngineSurface's disc, network and prompts (a program supplies
    // none of them). Each loads the first time a surface asks.
    provideGeckoServices(createGeckoController);
    own(() => provideGeckoServices(null));
    // An EngineSurface that cannot start because another classic-glue engine
    // holds the emscripten slot: a centred alert, gone with the surface.
    provideEngineBusyNotice(({ engine, holder, signal }) => {
      void import("../sdk/system/dialog.ts").then(({ alertDialog }) =>
        alertDialog(`Only one game engine can run at a time. Quit ${holder} first.`, {
          title: `Can't start ${engine}`,
          parent: null,
          signal,
        }),
      );
    });
    own(() => provideEngineBusyNotice(null));
    // The file picker (a system dialog) shows the file manager's browse view,
    // which is shell chrome; hand it over here instead of the picker importing
    // it. Loaded the first time a picker opens.
    own(
      providePickerBrowseView(() =>
        import("./file-manager/file-browse-view.ts").then((m) => m.createPickerBrowseView),
      ),
    );

    // Seed the first-boot defaults (desktop icons + Quick Launch pins) — app-owned
    // content (e.g. the Notes scratch welcome body) is seeded lazily by the owner.
    reportBootPhase("defaults");
    await seedSystemDefaults(options.environment.services.assets);

    // Register the shared layered surface styles before taskbar and desktop
    // startup can create body-mounted toolkit surfaces. The renderer owns this
    // contract; app-styles remains lazy until the first isolated surface needs it.

    // Taskbar must mount before eager apps so Egg can register its tray
    // icon during boot.
    reportBootPhase("taskbar");
    const desktopSession = createDesktopShell(options);
    own(desktopSession.dispose);
    own(installCyberFx());

    // Permanent html-in-canvas hosts (desktop + nested window canvases + the
    // taskbar) when the flag is on and the browser supports nesting. The bar
    // is lifted into the screen host so cube faces capture it with the
    // desktop. No-op otherwise — plain-DOM desktop; effects fall back to
    // FLIP/fade/instant/tooltip (no reparent-capture middle path).
    reportBootPhase("hosts");
    installDesktopHost();

    // Network service: registers its own (always-present) tray icon so the
    // dial-up status is visible from boot. Must run after initTaskbar() so
    // the tray container exists.
    reportBootPhase("network");
    own(initNetwork());

    // Virtual network (vnet): enabled by default, unless the user explicitly
    // turned it off in the TCP/IP control panel. Gate on the persisted flag here
    // so a boot where the user turned it off doesn't pull in the tcpip stack at
    // all. (Key mirrors ENABLED_KEY in sdk/system/vnet.js.) Fire-and-forget.
    if (readLocalStorage("yore.vnet.enabled") !== "0") {
      networkRestore = import("../sdk/system/vnet.ts")
        .then((vnet) => {
          virtualNetwork = vnet;
          if (active) return vnet.restore();
        })
        .catch((error) => console.error("[desktop] virtual network restore failed:", error));
    }

    // Host-folder mounts (File System Access API): re-mount every
    // remembered directory handle so the volumes reappear at the computer
    // root. Permission is NOT requested here (no user gesture at boot) —
    // the first double-click into a volume re-authorizes. Chromium-only;
    // the feature gate keeps the module out of other browsers' boot.
    if (canPickHostDirectory()) {
      hostRemount = import("../sdk/system/files/internal/host-mount.ts")
        .then((m) => {
          if (active) return m.remountRemembered();
        })
        .catch((error) => console.error("[desktop] remembered host mounts failed:", error));
    }

    // Tray icons are now registered by each app the first time it boots
    // (Amp on first show, Buzz on first show, Egg eagerly). The
    // tray icon IS the "this app is running" indicator — no pre-registering
    // from the system.

    // Start the app providers — Wren droplets and made apps
    // (/Home/Library/Scripts/Droplets/) — BEFORE the Startup folder runs, so
    // a Startup alias to a droplet resolves like any other app.
    await startAppProviders();

    // Boot-time autostart: open every entry in /Home/Library/Startup via
    // the standard file-opener. Empty on a fresh install. Replaces the
    // per-app `eager: true` boot hook — apps no longer self-register at
    // boot; whatever the user drops in Startup gets launched.
    // Skipped when welcomeSuppressed() (`?welcome=0` / webdriver) — agents
    // must pass that unless they are explicitly testing the welcome chrome.
    reportBootPhase("startup");
    await runStartupItems();

    // Now that every startup item has had a chance to register its tray
    // icon, drop the bootstrapping flag so subsequent add/remove animates.
    // Doing this before the await above was racing the async launches —
    // late registrations slid in.
    desktopSession.finishBootstrap();

    // Auto-set window title from inner card-title text for any grid-highlight
    // element that doesn't already have one.
    prepareGridHighlightTitles();

    reportBootPhase("desktop");
    own(initWindows());
    own(await initDesktop());
    // Desktop icons may change yore-desktop's box — refresh absolute pins.
    notifyDesktopHostLayoutChanged();
    own(initDesktopContextMenu());
    own(initWindowShortcuts());
    own(initVirtualDesktops());
    own(initRunDialog());
    own(
      initScreensaver({
        run: (id, options) =>
          void runSaver(id, { keyboard: pushHandler, ...options }).catch((error) => {
            console.error("[screensaver] takeover failed", error);
          }),
        isActive: isSaverActive,
        dispose: disposeScreensaverRunner,
      }),
    );
    own(initClipboard());
    installScriptingBridges();
    own(_uninstallScriptingBridges);
    own(installAwareness());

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
