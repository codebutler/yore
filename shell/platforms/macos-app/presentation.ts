import { PLAIN_DESKTOP_PRESENTATION } from "../desktop-presentation.ts";
import { promiseFrom } from "../../../sdk/std/promise.ts";
import { loadAppModule } from "../../../sdk/system/apps.ts";
import { nativeExternalLinks } from "../../../scripts/native/external-links.ts";
import { nativeFaultHost } from "../../../scripts/native/faults.ts";
import type { AppPackage } from "../../../scripts/native/scriptc/standalone/package.ts";
import { startPackagedSession, type PackagedSessionOptions } from "./session.ts";
import type { SingleAppBinding } from "./runtime.ts";
import { openLink } from "../../../sdk/platform/link-opener.ts";
import { nativeClipboardHost } from "../../../sdk/platform/native/clipboard.ts";
import type { NativeAudioOutput } from "../../../sdk/platform/native/audio/output.ts";
import type { MadePictures } from "../../../sdk/platform/native/pixels/made-pictures.ts";
import { runStandaloneApp, type AssetReader, type StandaloneAppSpec } from "./window.ts";
import {
  createRealFileSystem,
  type RealFileSystemOptions,
} from "../../../sdk/system/files/internal/real-file-system.ts";
import type { FilePanelHost } from "../../../sdk/platform/file-panels.ts";
import type { StandalonePlatform } from "../unavailable.ts";
import { realFileOperations } from "../../../sdk/platform/real-files.ts";
import {
  createNativeFilePanelHost,
  type NativeFilePanels,
} from "../../../sdk/platform/native/macos/file-panels.ts";
import {
  desktopNativeWindowPolicy,
  type NativeOpenRequest,
  type NativeWindowHost,
} from "../../../sdk/system/windows/internal/native-window-host.ts";
import type { DesktopWindowSystem } from "../../../sdk/system/windows/internal/desktop-window-system.ts";
import { storageHost } from "../../../sdk/platform/storage-host.ts";
import { stat } from "../../../sdk/system/files.ts";
import { openWithApp } from "../../../sdk/system/files/internal/open-with-app.ts";
import { notify } from "../../../sdk/system/notify.ts";
import {
  notifyWorkerTransport,
  setNotifyWorkerTransport,
} from "../../../sdk/system/notify/internal/transport.ts";
import { dispatchUrl } from "../../../sdk/system/urls.ts";
import { noticeWindows, windowNotices } from "./notices.ts";
import { createOpenRequests, openLaunch, type OpenRequest } from "./open-requests.ts";
import { createQuitRequests } from "./quit.ts";
import { AppRuntimeDisposedError } from "../../../sdk/system/apps/internal/app-runtime.ts";
import { launchFailureReported } from "../../../sdk/system/apps/internal/launch-failure.ts";
import { readLocalStorage } from "../../../sdk/platform/storage.ts";

/** What the app was launched to open: `localStorage["yore.native.openDebug"]
 *  ="1"` or `YORE_NATIVE_OPEN_DEBUG=1` logs it as `[macos-app-open]`. */
function openDebug(...values: unknown[]) {
  if (
    process.env["YORE_NATIVE_OPEN_DEBUG"] === "1" ||
    readLocalStorage("yore.native.openDebug") === "1"
  )
    console.log("[macos-app-open]", ...values);
}

/** The quit's trace: `localStorage["yore.native.quitDebug"]="1"` (the app's
 *  profile) or `YORE_NATIVE_QUIT_DEBUG=1` logs each quit request, its
 *  answer and why a session ended, as `[macos-app-quit]`. */
function quitDebug(...values: unknown[]) {
  if (
    process.env["YORE_NATIVE_QUIT_DEBUG"] === "1" ||
    readLocalStorage("yore.native.quitDebug") === "1"
  )
    console.log("[macos-app-quit]", ...values);
}
import { menuBarWindowOf, startMenuBar } from "./menu-bar-controller.ts";

/** What a standalone root decides for the packages it presents. */
export interface StandaloneRoot {
  readonly platformName: StandalonePlatform;
  /** Shortcuts and editing keys are a Mac's. */
  readonly isApple: boolean;
  /** The Open, Save and Trash panels; `host` is the run in progress. */
  filePanels(host: () => NativeWindowHost | null): FilePanelHost;
  /** The OS shows the key window's commands in a menu bar. */
  readonly menuBar: boolean;
  /** `StandaloneAppSpec.osFrameGestures`. */
  readonly osFrameGestures?: boolean;
  /** `StandaloneAppSpec.seeThroughPopups`. */
  readonly seeThroughPopups?: boolean;
  /** `StandaloneAppSpec.popupRoom`. */
  readonly popupRoom?: StandaloneAppSpec["popupRoom"];
  /** `StandaloneAppSpec.inputWakes`. */
  readonly inputWakes?: boolean;
  /** `StandaloneAppSpec.print`. */
  readonly print?: StandaloneAppSpec["print"];
  /** `StandaloneAppSpec.pictures`. */
  readonly pictures?: MadePictures;
  /** Where the named folders are, and the Trash's own operations. */
  readonly files?: Pick<
    RealFileSystemOptions,
    | "folders"
    | "trash"
    | "launcher"
    | "shortcut"
    | "neighbors"
    | "neighborPicture"
    | "yoreFolders"
    | "folderKind"
    | "isShared"
  >;
  /** Opens a web address (the OS's own opener when absent). */
  openWeb?(url: string): Promise<void>;
  /** Whether the app's windows are hidden, where the root says. */
  readonly visibility?: PackagedSessionOptions["visibility"];
  /** Runs while a session does (a second launch's hand-off, a signal that
   *  asks the app to quit); returns its stop. */
  attach?(app: {
    /** Settles once the app has taken it; never, when the app ends first. */
    open(request: NativeOpenRequest): Promise<void>;
    /** Settles once it is sure that the app goes on; never, when it ends. */
    stays(): Promise<void>;
    quit(): Promise<boolean>;
    activate(): void;
  }): () => void;
  /** False for an app started only to be asked something (a script's call):
   *  it opens no window by itself. */
  opensByItself?(): boolean;
  /** Runs once the app has opened, to its session's end; returns its stop. */
  started?(): (() => void) | Promise<() => void>;
}

/** The macOS app: the Mac's own panels, menu bar and keys. */
export function macosRoot(native: MacNative): StandaloneRoot {
  return {
    platformName: "macos-app",
    isApple: true,
    menuBar: true,
    filePanels: (host) =>
      createNativeFilePanelHost(native, {
        parentHandle: (win) => {
          const os = host()?.nativeWindow(win);
          return os ? native.windowHandle(os) : null;
        },
      }),
  };
}

type MacNative = Parameters<typeof runStandaloneApp>[0] & NativeFilePanels;

export async function presentPackage(
  pkg: AppPackage,
  native: MacNative,
  layout: Parameters<typeof runStandaloneApp>[1],
  readAsset: AssetReader,
  /** Where app data folders are (`~/Library/Application Support/Yore`), and
   *  the records of real files every app shares (session-only without). */
  realFiles: Pick<RealFileSystemOptions, "appDataRoot" | "closed" | "records">,
  /** The optional seams the app's code reaches (the build's choice). */
  bindings: readonly SingleAppBinding[],
  /** Hears each run's window host and renderer (a probe's screenshots). */
  observe?: StandaloneAppSpec["observe"],
  /** The sound output, opened on first use (absent: the app has none). */
  audio?: (() => NativeAudioOutput) | null,
  root: StandaloneRoot = macosRoot(native),
) {
  const name = root.platformName;
  // The windows of the run in progress: each a borderless OS window of its
  // own (NativeWindowHost), so the Mac's own Open/Save panels open as a
  // sheet on the window that asked.
  let host: NativeWindowHost | null = null;
  let windows: DesktopWindowSystem | null = null;
  const filePanels = root.filePanels(() => host);
  const links = nativeExternalLinks((error) => {
    console.error(error);
  });
  // The Mac's pasteboard, through the key window (or any open one).
  const clipboard = nativeClipboardHost(() => {
    const win = host?.keyWindow() ?? host?.windows()[0] ?? null;
    return win ? (host?.nativeWindow(win) ?? null) : null;
  });
  // The app's quit (⌘Q, the Dock's Quit, a logout) is the runtime's: its
  // documents' close prompts run, and may cancel it. One at a time: a
  // second request while one runs gets the same answer.
  let requestQuit: (() => Promise<boolean>) | null = null;
  let openByItself: (() => void) | null = null;
  const quit = createQuitRequests(
    async () => {
      quitDebug("request", requestQuit ? "session running" : "no session: cancelled");
      const quitted = requestQuit ? await requestQuit() : false;
      quitDebug("answer", quitted ? "quit" : "cancelled");
      return quitted;
    },
    // A quit that failed (a close that could not finish: a draft that could
    // not go to the Trash) leaves the app running; say why, as a failed open
    // does, rather than leave the prompt's answer looking ignored.
    (error) => {
      quitDebug("failed", error);
      console.error(`[${name}] quit failed`, error);
      try {
        notify(`Could not quit: ${error instanceof Error ? error.message : String(error)}`);
      } catch (notifyError) {
        console.error(`[${name}] could not show the failed quit`, notifyError);
      }
    },
  );
  // What macOS asks the app to open waits for the session (a document
  // double-clicked while the app was not running arrives as it starts). One
  // queue for every run: a restarting session pauses it, and what it had
  // not opened opens in the next.
  let ending: (() => Promise<void> | null) | null = null;
  // The end of every dialog about a document this session's app refused.
  let refusals: Promise<unknown> | null = null;
  const openRequests = runOpenRequests(
    pkg,
    name,
    () => ending?.() ?? null,
    (answered) => {
      refusals = Promise.all([refusals, answered]);
    },
  );
  const policy = desktopNativeWindowPolicy(
    () => {
      if (!windows) throw new Error("The app's window system is not running");
      return windows;
    },
    () => quit.request(),
    (request) => {
      void openRequests.push(request);
    },
  );
  const detach = root.attach?.({
    open: (request) => openRequests.push(request),
    stays: () => openRequests.stays(),
    quit: () => quit.request(),
    activate: () => {
      const win = host?.keyWindow();
      if (win) policy.activate(win);
      // Running without one (in the tray, or only asked something so far).
      else openByItself?.();
    },
  });
  try {
    await runSessions();
  } finally {
    detach?.();
  }

  async function runSessions() {
    for (;;) {
      const restart = new AbortController();
      // A session that is restarting opens nothing more.
      restart.signal.addEventListener("abort", () => {
        openRequests.pause();
      });
      await runStandaloneApp(native, layout, readAsset, {
        policy,
        // The menu bar is the key window's commands (a tool window's owner's;
        // none while a modal has the keys).
        ...(root.menuBar
          ? {
              menuBar: (app, windowHost) =>
                startMenuBar(
                  app,
                  () => (windows ? menuBarWindowOf(windowHost.keyWindow(), windows) : null),
                  pkg.catalog[pkg.initialApp]?.label ?? "",
                ),
            }
          : {}),
        keyboardPlatform: root.isApple ? "mac" : "other",
        sharesFiles: !root.isApple,
        atSpi: !root.isApple,
        playsMedia: !root.isApple,
        ...(root.osFrameGestures === undefined ? {} : { osFrameGestures: root.osFrameGestures }),
        ...(root.seeThroughPopups ? { seeThroughPopups: true } : {}),
        ...(root.popupRoom ? { popupRoom: root.popupRoom } : {}),
        ...(root.inputWakes === undefined ? {} : { inputWakes: root.inputWakes }),
        ...(root.print ? { print: root.print } : {}),
        ...(root.pictures ? { pictures: root.pictures } : {}),
        storage: storageHost(),
        ...(observe ? { observe } : {}),
        // A clicked link goes where the app's link opener sends it (its
        // binding: a web address to the browser, any other through the URL
        // registry).
        openLink: (url) => {
          openLink(url);
        },
        async mount(environment, windowHost, preferences, text) {
          host = windowHost;
          const files = createRealFileSystem({
            ops: realFileOperations(),
            ...realFiles,
            ...root.files,
          });
          const suspendListeners = new Set<() => void>();
          const owner = await startPackagedSession(pkg, files, {
            environment,
            kit: native.kit,
            text,
            root: windowHost,
            platformName: name,
            platform: {
              isApple: root.isApple,
              portableLinkBase: "https://yore.computer/",
              filePanels,
              faults: nativeFaultHost(() => {
                restart.abort();
              }),
              launchLink: () => null,
              desktop: PLAIN_DESKTOP_PRESENTATION,
              async openHttp(url) {
                if (root.openWeb) await root.openWeb(url);
                else links.open(url);
                return { disposition: "delegated", target: "external-os" };
              },
            },
            bindings,
            clipboard,
            audio: audio ?? null,
            preferences,
            ...(root.visibility ? { visibility: root.visibility } : {}),
            onSuspend: (callback) => {
              suspendListeners.add(callback);
              return () => {
                suspendListeners.delete(callback);
              };
            },
          });
          windows = owner.windows;
          ending = owner.ending;
          // A platform with a notice service of its own has set it by now, and
          // needs no window.
          const notices = notifyWorkerTransport()
            ? null
            : windowNotices(noticeWindows(owner.windows));
          const releaseNotices = notices && setNotifyWorkerTransport(notices);
          openByItself = () => {
            owner.openApp().catch((error: unknown) => {
              console.error(`[${name}] the app did not open`, error);
            });
          };
          let isEnded = false;
          // Read through a call: the session may end during an await.
          const ended = () => isEnded;
          let stopStarted = () => {};
          // The app quit, and its session is ending for that (not a restart).
          const quit = () => !restart.signal.aborted && owner.signal.aborted;
          const noteQuit = () => {
            if (quit()) openRequests.end();
          };
          owner.signal.addEventListener("abort", noteQuit);
          noteQuit();
          // A quit whose app has gone is a quit, though its last teardowns
          // (a save, a worker) outlast the run loop: the session's disposal
          // then cancels the runtime's wait for them.
          requestQuit = async () => {
            try {
              await owner.requestQuit();
            } catch (error) {
              // A restart cut the quit short: not a failure, and not a quit.
              if (restart.signal.aborted) {
                quitDebug("cut short by a restart", error);
                return false;
              }
              if (!quit()) throw error;
              // The app quit; what failed on its way out is still worth a log.
              if (!(error instanceof AppRuntimeDisposedError))
                console.error(`[${name}] the app quit, though its teardown failed`, error);
            }
            return quit();
          };
          const open = () => {
            // Those of a session before this one were answered there.
            refusals = null;
            return openLaunch(openRequests, {
              settled: () =>
                ended() || restart.signal.aborted || quit() || owner.hasWindow() || owner.isKept(),
              refused: () => refusals,
              async openByItself() {
                openDebug("the app opens by itself");
                if (root.opensByItself?.() ?? true) await owner.openApp();
              },
              quit: () => requestQuit?.() ?? Promise.resolve(false),
              failed: (error) => {
                console.error(`[${name}] the app did not end`, error);
              },
            });
          };
          return {
            closed: () => restart.signal.aborted || owner.signal.aborted,
            quit,
            async started() {
              await open();
              notices?.launched();
              const stop = await root.started?.();
              if (stop && ended()) stop();
              else if (stop) stopStarted = stop;
            },
            async dispose() {
              quitDebug("session ends", quit() ? "the app quit" : "not a quit (restart)");
              openRequests.pause();
              isEnded = true;
              openByItself = null;
              stopStarted();
              try {
                for (const listener of suspendListeners) listener();
              } finally {
                windows = null;
                host = null;
                requestQuit = null;
                ending = null;
                releaseNotices?.();
                notices?.dispose();
                await owner.dispose();
              }
            },
          };
        },
      });
      if (!restart.signal.aborted) return;
    }
  }
}

/** Opens what macOS hands the app: a file with the package's app (the one
 *  Finder chose), a URL through the scheme dispatcher. A failure is shown
 *  and the next still opens. */
function runOpenRequests(
  pkg: AppPackage,
  name: StandalonePlatform,
  ending: () => Promise<void> | null,
  refused: (answered: Promise<void>) => void,
) {
  return createOpenRequests(
    {
      async file(path) {
        const entry = await stat(path);
        if (!entry) throw new Error(`“${path}” is not there`);
        // The package's one app opens it: nothing else is installed.
        await openWithApp(pkg.initialApp, entry, null, refused);
      },
      // The dispatcher says itself when nothing opens the URL.
      async url(url) {
        await dispatchUrl(url);
      },
      async command(command, cwd) {
        const app = await loadAppModule(pkg.initialApp);
        if (!app.openCommand) throw new Error("this app runs no commands");
        await promiseFrom(() => app.openCommand?.(command, cwd));
      },
    },
    (error: unknown, request: OpenRequest) => {
      console.error(`[${name}] open failed`, request, error);
      // An app that could not start has shown its launch alert already.
      if (launchFailureReported(error)) return;
      notify(
        `Could not open ${request.value}: ${error instanceof Error ? error.message : String(error)}`,
      );
    },
    ending,
  );
}
