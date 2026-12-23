// A standalone app's composition: its one app, the window system on the
// macOS root host, its files, and the optional bindings its code needs —
// nothing else. The YoreOS desktop (../yoreos.ts) composes every app
// provider and the desktop's sessions (speech, media, outside drops, file
// export, the magic sniffer); none of them is reached from here. A service
// left unbound throws its own "not bound" error, and asking for any other
// app throws "<id> is not available in a standalone app".
//
// The optional bindings are chosen by the build from the app's import graph
// (scripts/native/scriptc/standalone/service-bindings.ts): each is given
// the host (`SingleAppHost`) and binds one seam or fills one host service.
// The host services a binding may fill (outside drops, floating dock
// panels, the cards of letters, a web engine) are attached here as delegates over slots, because a UI
// environment takes its host services once, before any binding runs. One
// no binding filled, an engine no binding gave (the macOS app has none) and
// PDF documents without the PDF binding's engine fail with "… is not available
// in a standalone app".

import { bindSeam } from "../seams.ts";
import { unavailable, type StandalonePlatform } from "../unavailable.ts";
import type { DesktopRuntimeOptions } from "../yoreos.ts";
import { bindFilePanelHost } from "../../../sdk/platform/file-panels.ts";
import { onPageHide } from "../../../sdk/platform/lifecycle.ts";
import { pdfEngine, pdfEngineBound, type PdfEngine } from "../../../sdk/platform/pdf.ts";
import type { UiEnvironment } from "../../../sdk/platform/ui-environment.ts";
import { shellViewport } from "../../../sdk/platform/viewport.ts";
import { installWindowStack } from "../../../sdk/platform/window-stack.ts";
import type { ClipboardHost } from "../../../sdk/platform/clipboard.ts";
import type { NativeAudioOutput } from "../../../sdk/platform/native/audio/output.ts";
import type { NativePdfDrawing } from "../../../sdk/platform/native/pdf-export.ts";
import type { MadePictures } from "../../../sdk/platform/native/pixels/made-pictures.ts";
import {
  attachHostServices,
  type DockFloatHost,
  type ExternalFileHost,
  type PreviewHost,
  type SessionHost,
} from "../../../sdk/gui/internal/host-services.ts";
import { setShortcutPlatform } from "../../../sdk/gui/shortcuts.ts";
import { providePictureThread } from "../../../sdk/gui/internal/picture-thread.ts";
import { providePainterWorkers } from "../../../sdk/gui/internal/painter-workers.ts";
import { spawnPainterWorker } from "../../../sdk/platform/drawing/painter-worker-host.ts";
import { pictureReplayThread } from "../../../sdk/platform/drawing/picture-replay.ts";
import { bindAppRuntime, startAppProviders, type AppManifest } from "../../../sdk/system/apps.ts";
import {
  TOPIC_PROCESSES_CHANGED,
  TOPIC_SERVICES_CHANGED,
} from "../../../sdk/system/apps/internal/app-runtime-events.ts";
import { createDesktopAppRuntime } from "../../../sdk/system/apps/internal/desktop-runtime-composition.ts";
import { reportLaunchFailure } from "../../../sdk/system/apps/internal/launch-alert.ts";
import { emit as busEmit, on as busOn } from "../../../sdk/system/bus.ts";
import { alertDialog } from "../../../sdk/system/dialog.ts";
import { installDesktopEnvironment } from "../../../sdk/system/environment/internal/ui-environment.ts";
import {
  bindFileSystem,
  type FileSystemHost,
} from "../../../sdk/system/files/internal/files-binding.ts";
import {
  closeWindow,
  hideWindowGroup,
  SHOW_HIDE_MS,
  showWindowGroup,
  TOPIC_BEFORE_CLOSE,
} from "../../../sdk/system/windows.ts";
import { bindWindowMounts } from "../../../sdk/system/windows/mount.ts";
import { createDesktopWindowMounts } from "../../../sdk/system/windows/internal/browser-window-mounts.ts";
import {
  bindDesktopWindowSystem,
  createDesktopWindowSystem,
} from "../../../sdk/system/windows/internal/desktop-window-binding.ts";
import type { DesktopWindowSystem } from "../../../sdk/system/windows/internal/desktop-window-system.ts";
import {
  TOPIC_WINDOW_CLOSED,
  type WindowClosedSettlement,
} from "../../../sdk/system/windows/internal/window-close-events.ts";
import { loadGeom, saveGeom } from "../../../sdk/system/windows/internal/window-geom-store.ts";
import {
  frontmostAt,
  stackedWindow,
} from "../../../sdk/system/windows/internal/window-stack-query.ts";
import type { DesktopRootHost } from "../../../sdk/system/windows/internal/semantic-window-mounts.ts";
import { installCrashScreen } from "../../bsod.ts";
import { boundFileHost, desktopWindowHost, storageWidgetState } from "../../core-host-services.ts";

/** The host services a binding may fill (`SingleAppHost.provide`). */
export interface SingleAppHostServices {
  readonly externalFiles: ExternalFileHost;
  readonly dockFloat: DockFloatHost;
  readonly previews: PreviewHost;
  /** Engines beside the app's own answer, which says there are none. */
  readonly engines: Pick<SessionHost, "engine" | "webContent">;
}

/** What a binding is given: the app's environment and platform, and what
 *  only the host that presents it has. */
export interface SingleAppHost {
  /** The app that is presented. */
  readonly app: { readonly id: string; readonly manifest: AppManifest };
  readonly environment: UiEnvironment;
  readonly platform: DesktopRuntimeOptions["platform"];
  /** The root presenting the app, which a binding names for what it cannot
   *  provide. */
  readonly platformName: StandalonePlatform;
  /** The OS clipboard, as the presenting host reaches it; null when it has
   *  none. */
  readonly clipboard: ClipboardHost | null;
  /** The bundle's native library, where the toolchain loads it through FFI
   *  (the Bun build: bun-launcher.ts gives it): a binding's worker may load
   *  it too (the PDF engine). Absent where it is linked into the executable
   *  (ScriptC). */
  readonly ffiLibrary?: string;
  /** Canvases that show pictures made elsewhere in this process, where the
   *  presenting host draws them (Linux). */
  readonly pictures?: MadePictures;
  /** The sound output, opened on first use (the presenting host owns and
   *  closes it); null when the host has none. */
  readonly audio: (() => NativeAudioOutput) | null;
  /** What draws the app's windows, for a binding that draws paper too; null
   *  when nothing does (a check). */
  readonly drawing: NativePdfDrawing | null;
  /** Fills one of the app's host services; the returned function empties it
   *  again. A service filled twice throws. */
  provide<K extends keyof SingleAppHostServices>(
    service: K,
    value: SingleAppHostServices[K],
  ): () => void;
}

/** Binds one optional seam (the clipboard, the link opener, …) and returns
 *  how to release it. */
export type SingleAppBinding = (
  host: SingleAppHost,
) => (() => void | Promise<void>) | Promise<() => void | Promise<void>>;

export interface SingleAppRuntimeOptions {
  /** The package's app: the one the session opens, quits and ends with. */
  readonly app: { id: string; manifest: AppManifest };
  /** Apps the package carries for it, by id: one its code opens (Setup,
   *  which installs its disc packages). They run in the same process and
   *  quit with it. */
  readonly companions?: Readonly<Record<string, AppManifest>>;
  readonly environment: UiEnvironment;
  /** Where windows are realized (the macOS root's NativeWindowHost). */
  readonly root: DesktopRootHost;
  readonly files: FileSystemHost;
  readonly platform: DesktopRuntimeOptions["platform"];
  /** The OS clipboard a clipboard binding binds (absent: none). */
  readonly clipboard?: ClipboardHost | null;
  /** The sound output a sound binding binds (absent: none). */
  readonly audio?: (() => NativeAudioOutput) | null;
  /** What draws the app's windows (absent: nothing a binding may use). */
  readonly drawing?: NativePdfDrawing | null;
  /** The optional seams the app's code reaches, bound in order after the
   *  window system and app runtime, released in reverse after the app quits. */
  readonly bindings: readonly SingleAppBinding[] /** The root presenting the app, named by what it does not provide
   *  ("macos-app" when absent). */;
  readonly platformName?: StandalonePlatform;
}

export interface SingleAppRuntime {
  readonly windows: DesktopWindowSystem;
  /** Opens the app as it opens by itself (a document app's Draft). */
  open(): Promise<void>;
  /** Quits the app (its close prompts may cancel); true when it quit. */
  requestQuit(): Promise<boolean>;
  /** Aborts when the app's process ends. */
  readonly signal: AbortSignal;
  /** Quits the app, then releases everything bound, in reverse. Once. */
  dispose(): Promise<void>;
}

type Release = () => void | Promise<void>;

/** The standalone message for `feature`, as an error to reject with. */
function standaloneError(feature: string, platform: StandalonePlatform): Error {
  try {
    return unavailable(feature, platform);
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
}

/** An unbound seam's engine: opening a PDF says it is not available. */
function noPdfEngine(platform: StandalonePlatform): PdfEngine {
  const missing = () => Promise.reject(standaloneError("Opening PDF documents", platform));
  return { open: missing, rasterize: missing, textRuns: missing };
}

/** A packaged app has the engines a binding gave it (Linux's web engine).
 *  Any other EngineSurface or WebView starts, and shows the standalone
 *  message where it shows a failure. PdfPages opens
 *  documents with the PDF engine the app's PDF binding bound (PDFium,
 *  services/pdf.ts) — the same one the Skia page draws with (`pdfEngine()`,
 *  skia-pdf-pages.ts) — and says it is not available without one. */
function standaloneSessions(
  platform: StandalonePlatform,
  engines: () => SingleAppHostServices["engines"] | null,
): SessionHost {
  const none = noPdfEngine(platform);
  return {
    engine: (kind) =>
      engines()?.engine(kind) ?? {
        label: kind,
        start: () => Promise.reject(standaloneError(`The ${kind} engine`, platform)),
      },
    webContent: () =>
      engines()?.webContent() ?? {
        label: "Web pages",
        start: () => Promise.reject(standaloneError("Showing web pages", platform)),
      },
    pdf: () => (pdfEngineBound() ? pdfEngine() : none),
  };
}

/** The fillable host services, each a delegate over a slot a binding fills
 *  (`SingleAppHost.provide`). */
function hostServiceSlots(platform: StandalonePlatform) {
  const slots: {
    externalFiles: ExternalFileHost | null;
    dockFloat: DockFloatHost | null;
    previews: PreviewHost | null;
    engines: SingleAppHostServices["engines"] | null;
  } = { externalFiles: null, dockFloat: null, previews: null, engines: null };
  const externalFiles: ExternalFileHost = {
    import: (files) =>
      slots.externalFiles
        ? slots.externalFiles.import(files)
        : Promise.reject(standaloneError("Dropping files from outside the app", platform)),
    reportError(error) {
      if (slots.externalFiles) slots.externalFiles.reportError(error);
      else console.error("[macos-app] a drop from outside failed", error);
    },
  };
  // Unfilled, Float is still offered (never a row that silently goes
  // missing), and floating says it is not available.
  const dockFloat: DockFloatHost = {
    available: () => slots.dockFloat?.available() ?? true,
    open: (request) =>
      slots.dockFloat
        ? slots.dockFloat.open(request)
        : Promise.reject(standaloneError("Floating panels", platform)),
    close(win) {
      slots.dockFloat?.close(win);
    },
  };
  // Unfilled, a letter has no card: its Preview shows its own text.
  const previews: PreviewHost = {
    mount: (slot, letter) => slots.previews?.mount(slot, letter) ?? Promise.resolve(null),
  };
  return {
    services: {
      externalFiles,
      dockFloat,
      previews,
      sessions: standaloneSessions(platform, () => slots.engines),
    },
    provide<K extends keyof SingleAppHostServices>(
      service: K,
      value: SingleAppHostServices[K],
    ): () => void {
      if (slots[service]) throw new Error(`The ${service} host service is already provided`);
      slots[service] = value;
      return () => {
        if (slots[service] === value) slots[service] = null;
      };
    },
  };
}

/** Runs `releases` last-bound first, collecting every failure. */
async function releaseAll(releases: Release[], failures: unknown[]) {
  for (const release of releases.splice(0).reverse()) {
    try {
      await release();
    } catch (error) {
      failures.push(error);
    }
  }
}

export async function createSingleAppRuntime(
  options: SingleAppRuntimeOptions,
): Promise<SingleAppRuntime> {
  const { app, environment, platform } = options;
  const platformName = options.platformName ?? "macos-app";
  // Released last-bound first; the app runtime's own disposal (its apps
  // quitting) runs before any of them, while every seam is still bound.
  const releases: Release[] = [];
  let quitApps: (() => Promise<void>) | null = null;
  let disposing: Promise<void> | undefined;
  const dispose = () =>
    (disposing ??= (async () => {
      const failures: unknown[] = [];
      if (quitApps) {
        try {
          await quitApps();
        } catch (error) {
          failures.push(error);
        }
      }
      await releaseAll(releases, failures);
      try {
        await environment.retirement.settled();
      } catch (error) {
        failures.push(error);
      }
      if (failures.length === 1) throw failures[0];
      if (failures.length) throw new AggregateError(failures, "Standalone app cleanup failed");
    })());

  const slots = hostServiceSlots(platformName);
  try {
    releases.push(bindSeam("bindFileSystem", () => bindFileSystem(options.files)));
    if (!environment.hasHostServices)
      attachHostServices(environment, {
        windows: desktopWindowHost,
        files: boundFileHost,
        widgetState: storageWidgetState,
        ...slots.services,
      });
    releases.push(installDesktopEnvironment(environment));
    // A fault shows the crash screen, whose Restart is the platform's.
    releases.push(installCrashScreen(platform.faults));
    setShortcutPlatform(platform.isApple ? "mac" : "other", platform.browserTab);
    releases.push(() => {
      setShortcutPlatform("other");
    });
    releases.push(bindSeam("bindFilePanelHost", () => bindFilePanelHost(platform.filePanels)));
    // A retained picture (a Shape, a Line) goes straight to the window
    // renderer, which replays whole pictures; there is no picture worker.
    releases.push(providePictureThread(pictureReplayThread()));
    // A canvas's painter program (`canvasPainterWorker`) runs in the painter
    // worker its toolchain binds (painterWorkers); with none bound, starting
    // one fails saying so.
    providePainterWorkers(spawnPainterWorker);
    releases.push(() => {
      providePainterWorkers(null);
    });
    releases.push(
      shellViewport.install({
        read: () => environment.services.geometry.read(),
        subscribe: (listener) => environment.services.geometry.subscribe(listener),
        scrollY: () => 0,
      }),
    );

    const windows = createDesktopWindowSystem(environment.services.scheduler);
    releases.push(() => {
      windows.dispose();
    });
    releases.push(bindSeam("bindDesktopWindowSystem", () => bindDesktopWindowSystem(windows)));
    releases.push(
      installWindowStack((x, y, exclude) =>
        frontmostAt(windows.windows().map(stackedWindow), x, y, exclude),
      ),
    );
    const mounts = createDesktopWindowMounts({
      environment,
      windowSystem: windows,
      geometry: { load: loadGeom, save: saveGeom },
      root: options.root,
    });
    releases.push(mounts.dispose);
    releases.push(bindSeam("bindWindowMounts", () => bindWindowMounts(mounts)));

    const runtime = createDesktopAppRuntime({
      catalog: { ...options.companions, [app.id]: app.manifest },
      // A packaged macOS app already runs one app in its own OS process and
      // bundles its entry directly rather than shipping separate worker scripts.
      allowAppWorkers: false,
      missingApp: (id) => unavailable(id, platformName),
      vfs: options.files,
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
        scheduleFrame: (callback) => environment.services.scheduler.frame(callback),
      },
      windows: { showHideMilliseconds: SHOW_HIDE_MS, close: closeWindow },
      appContext: {
        assets: environment.services.assets,
        // There is no in-process browser to fall back to.
        openHttp: platform.openHttp ?? (() => unavailable("Opening web pages", platformName)),
        // Leaving (a quit, a restart) is the bound lifecycle host's page hide.
        onSuspend: (callback) => onPageHide(callback),
      },
      appWindows: {
        mounts,
        windowSystem: windows,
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
      // The dev loop's in-place rebuild is the desktop's.
      loadDevelopmentHost: () =>
        Promise.resolve().then(() => unavailable("Development reload", platformName)),
    });
    quitApps = runtime.dispose;
    releases.push(bindSeam("bindAppRuntime", () => bindAppRuntime(runtime)));
    // The platform's other programs, where it registered any (Linux).
    releases.push(await startAppProviders());

    const host: SingleAppHost = {
      app,
      environment,
      platform,
      platformName,
      clipboard: options.clipboard ?? null,
      audio: options.audio ?? null,
      drawing: options.drawing ?? null,
      provide: (service, value) => slots.provide(service, value),
    };
    for (const bind of options.bindings) releases.push(await bind(host));

    const signal = runtime.getProc(app.id).signal;
    return {
      windows,
      signal,
      async open() {
        await runtime.openApp(app.id);
      },
      async requestQuit() {
        await runtime.quitApp(app.id);
        return signal.aborted;
      },
      dispose,
    };
  } catch (error) {
    try {
      await dispose();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "Standalone app startup failed");
    }
    throw error;
  }
}
