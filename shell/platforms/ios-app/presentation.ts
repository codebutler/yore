// The iOS app's presentation: one full-screen native window (SDL's UIKit
// window, drawn by Skia on Metal) holding the whole desktop, as the YoreOS
// Bun desktop and the browser's `?renderer=skia` desktop hold theirs
// (createSkiaDesktopEnvironment). iOS has no popup windows and no window an
// app may size, so the macOS app's one-OS-window-per-Yore-window host does
// not apply: Yore's windows, menus and popovers are roots on this surface.
//
// The window follows the screen: a rotation or an iPad's Split View resizes
// it, and the desktop's geometry follows. The safe area (the notch, the
// status bar, the home indicator) is reserved as struts, so a maximized
// window (a phone's) fills what is left. In the background the window is
// hidden: no frame is drawn (iOS forbids GPU work there), and the app's
// lifecycle reports it hidden.
//
// The run loop polls: each turn reads the window and its events and advances
// the clock, which draws the frames the desktop scheduled. Idle, it polls at
// the display's rate. (The macOS app's native idle wait has no iOS port.)

import { promiseFrom } from "../../../sdk/std/promise.ts";
import { loadCoreFontAssets, requireNativeFontRoles } from "../../../sdk/platform/font-assets.ts";
import {
  NativeSkiaDeviceLost,
  NativeSkiaGeometryChanged,
  type createNativeSkiaFromBindings,
  type NativeSkiaStatus,
  type NativeSkiaWindow,
} from "../../../sdk/platform/native/skia/objects.ts";
import type { SkiaLayoutProvider } from "../../../sdk/platform/renderer/skia-renderer-core.ts";
import { SkiaText } from "../../../sdk/platform/renderer/skia-text.ts";
import { createSkiaDesktopEnvironment } from "../../../sdk/platform/renderer/skia-desktop-environment.ts";
import {
  skiaDesktopBackgroundAt,
  skiaKeyboardIngress,
} from "../../../sdk/platform/renderer/skia-desktop-queries.ts";
import { ManualUiScheduler } from "../../../sdk/platform/ui-scheduler.ts";
import { UiKeyboard } from "../../../sdk/platform/ui-keyboard.ts";
import { storageHost } from "../../../sdk/platform/storage-host.ts";
import { openLink } from "../../../sdk/platform/link-opener.ts";
import { nativeClipboardHost } from "../../../sdk/platform/native/clipboard.ts";
import type { NativeAudioOutput } from "../../../sdk/platform/native/audio/output.ts";
import type { FilePanelHost } from "../../../sdk/platform/file-panels.ts";
import { createAppearancePreferences } from "../../../sdk/system/appearance/internal/preferences.ts";
import { createRealFileSystem } from "../../../sdk/system/files/internal/real-file-system.ts";
import type { RealFileRecords } from "../../../sdk/system/files/internal/real-file-records.ts";
import { realFileOperations } from "../../../sdk/platform/real-files.ts";
import { DesktopInputRouter } from "../../../sdk/system/windows/internal/desktop-input-router.ts";
import { reserveStrut, workingArea } from "../../../sdk/system/windows/internal/index.ts";
import { isMobile } from "../../../sdk/system/environment/internal/mobile.ts";
import { windowSystem as frameSystem } from "../../../sdk/gui/internal/widgets/window.ts";
import { AppRuntimeDisposedError } from "../../../sdk/system/apps/internal/app-runtime.ts";
import { nativeFaultHost } from "../../../scripts/native/faults.ts";
import type { AppPackage } from "../../../scripts/native/scriptc/standalone/package.ts";
import { PLAIN_DESKTOP_PRESENTATION } from "../desktop-presentation.ts";
import { unavailable } from "../unavailable.ts";
import { startPackagedSession } from "../macos-app/session.ts";
import type { SingleAppBinding } from "../macos-app/runtime.ts";
import { assetService, type AssetReader } from "../macos-app/window.ts";
import { createIosInput } from "./input.ts";
import { launchTrace } from "../macos-app/launch-trace.ts";

/** The screen as the window last read it, for the mobile host's layout
 *  decision (bindings.ts). */
export interface IosScreenReport {
  set(size: { readonly width: number; readonly height: number }): void;
}

type NativeSkia = ReturnType<typeof createNativeSkiaFromBindings>;

/** The idle poll, ms: how soon a tap on a still screen is seen. */
const IDLE_POLL_MS = 16;
/** A busy turn's wait, ms (the display's rate on every iPhone but ProMotion
 *  models, which then draw at 60 Hz). */
const BUSY_POLL_MS = 8;

/** `YORE_IOS_LAYOUT_DEBUG=1` logs the screen, the safe area, the working
 *  area and each window's frame whenever the geometry changes, as
 *  `[ios-layout]`. */
const LAYOUT_DEBUG = process.env["YORE_IOS_LAYOUT_DEBUG"] === "1";

const sleep = (milliseconds: number) =>
  new Promise<void>((done) => {
    if (milliseconds <= 0) setImmediate(done);
    else setTimeout(done, milliseconds);
  });

/** The iOS app has no system file panels and no Trash yet. */
const iosFilePanels: FilePanelHost = {
  embeddable: false,
  pick: () => Promise.reject(unavailableError("Open and Save panels")),
  trash: () => Promise.reject(unavailableError("Moving files to the Trash")),
};

function unavailableError(feature: string): Error {
  try {
    return unavailable(feature, "ios-app");
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
}

/** The window's safe area as insets from each edge, in points (zeros where
 *  the host reports none). */
function safeInsets(peer: NativeSkiaWindow, status: NativeSkiaStatus) {
  const { width, height } = status.geometry.geometry;
  const safe = peer.displayBounds().safeArea;
  if (!safe) return { top: 0, left: 0, right: 0, bottom: 0 };
  return {
    top: Math.max(0, safe.y),
    left: Math.max(0, safe.x),
    right: Math.max(0, width - (safe.x + safe.width)),
    bottom: Math.max(0, height - (safe.y + safe.height)),
  };
}

export async function presentIosPackage(
  pkg: AppPackage,
  native: NativeSkia,
  layout: SkiaLayoutProvider,
  readAsset: AssetReader,
  realFiles: { readonly appDataRoot: string; readonly records?: RealFileRecords },
  bindings: readonly SingleAppBinding[],
  screen: IosScreenReport,
  audio?: (() => NativeAudioOutput) | null,
) {
  const fonts = await loadCoreFontAssets(readAsset);
  const text = new SkiaText(native.kit, fonts);
  const scheduler = new ManualUiScheduler();
  const keyboard = new UiKeyboard();
  const assets = assetService(readAsset);
  // SDL's UIKit window always fills the screen; the size asked for is moot.
  const peer = native.createWindow(390, 844);
  try {
    let status = peer.poll();
    screen.set(status.geometry.geometry);
    // iOS's appearance (dark mode, reduced motion) under the user's choices.
    const preferences = createAppearancePreferences(storageHost(), status);
    try {
      for (;;) {
        const restart = new AbortController();
        const result = await runSurface({
          pkg,
          native,
          layout,
          peer,
          status,
          text,
          fonts,
          scheduler,
          keyboard,
          assets,
          preferences,
          realFiles,
          bindings,
          audio: audio ?? null,
          restart,
        });
        status = result.status;
        if (!restart.signal.aborted) return;
      }
    } finally {
      preferences.dispose();
    }
  } finally {
    peer.dispose();
    scheduler.dispose();
    keyboard.dispose();
    try {
      await text.layoutsSettled();
    } finally {
      text.dispose();
    }
  }
}

interface SurfaceRun {
  readonly pkg: AppPackage;
  readonly native: NativeSkia;
  readonly layout: SkiaLayoutProvider;
  readonly peer: NativeSkiaWindow;
  readonly status: NativeSkiaStatus;
  readonly text: SkiaText;
  readonly fonts: Awaited<ReturnType<typeof loadCoreFontAssets>>;
  readonly scheduler: ManualUiScheduler;
  readonly keyboard: UiKeyboard;
  readonly assets: ReturnType<typeof assetService>;
  readonly preferences: ReturnType<typeof createAppearancePreferences>;
  readonly realFiles: { readonly appDataRoot: string; readonly records?: RealFileRecords };
  readonly bindings: readonly SingleAppBinding[];
  readonly audio: (() => NativeAudioOutput) | null;
  /** Aborted by a fault's Restart: the session ends and a new one starts. */
  readonly restart: AbortController;
}

/** One session on the window, until the app quits or a fault restarts it. */
async function runSurface(run: SurfaceRun): Promise<{ status: NativeSkiaStatus }> {
  const { native, peer, scheduler, keyboard, preferences, restart } = run;
  let status = run.status;
  // A present that found no drawable leaves the frame on the surface: the
  // next turn shows it again (drawNow), as the Bun desktop does.
  let unshown = false;
  let deviceLost = false;
  /** Reads and clears `unshown` (set by a frame's present, out of the loop's
   *  sight). */
  const takeUnshown = () => {
    const was = unshown;
    unshown = false;
    return was;
  };
  /** Frames acquired, for the layout trace: none may be while hidden. */
  let framesAcquired = 0;
  /** Set once the app has a window: its first presented frame ends the launch. */
  let appShown = false;
  const launch = launchTrace("ios-app");
  const host = await createSkiaDesktopEnvironment({
    kit: native.kit,
    pictureContext: native.kit,
    effects: native.effects,
    layout: run.layout,
    editingHost: {
      keyboardPlatform: "mac",
      readClipboard: () => peer.readClipboardText(),
      writeClipboard: (value) => peer.writeClipboardText(value),
      textInput: (rect, active) => {
        peer.textInput(rect, active);
      },
    },
    text: { ownership: "supplied", value: run.text },
    services: {
      ownership: "supplied",
      value: {
        textInput: true,
        preferences: {
          read: () => preferences.read(),
          subscribe: (listener) => preferences.subscribe(listener),
        },
        links: {
          open(url) {
            openLink(url);
          },
        },
        assets: run.assets,
        scheduler,
        keyboard: { push: keyboard.push, pushRoute: keyboard.pushRoute },
        fonts: {
          ready(roles) {
            return promiseFrom(() => {
              requireNativeFontRoles<string>(run.fonts, roles);
            });
          },
        },
      },
    },
    presentation: {
      geometry: status.geometry,
      acquireFrame(geometry) {
        if (deviceLost || status.hidden) return null;
        let frame;
        try {
          frame = peer.acquireFrame(geometry);
          framesAcquired++;
        } catch (error) {
          if (error instanceof NativeSkiaDeviceLost) {
            deviceLost = true;
            console.error("[ios-app] the GPU device was lost; frames stay unavailable", error);
            return null;
          }
          if (error instanceof NativeSkiaGeometryChanged) return null;
          throw error;
        }
        return {
          surface: frame.surface,
          bufferAge: frame.bufferAge,
          present(damage) {
            try {
              unshown = !frame.present(damage);
              if (!unshown && appShown) launch.presented();
            } catch (error) {
              if (error instanceof NativeSkiaGeometryChanged) {
                unshown = true;
                return;
              }
              throw error;
            }
          },
          release() {
            frame.release();
          },
        };
      },
    },
  });
  // The scheduler's clock: each turn advances it; while the session starts
  // (no turn runs), a ticker does.
  let previousTime = performance.now();
  const advance = () => {
    const now = performance.now();
    scheduler.advance(Math.min(250, Math.max(0, now - previousTime)));
    previousTime = now;
  };
  let ticker: ReturnType<typeof setInterval> | null = setInterval(advance, 8);
  const stopTicker = () => {
    if (ticker) clearInterval(ticker);
    ticker = null;
  };
  let hidden = status.hidden;
  const visibilityListeners = new Set<(hidden: boolean) => void>();
  const suspendListeners = new Set<() => void>();
  let focused = status.focused;
  const releases: Array<() => void> = [];
  let owner: Awaited<ReturnType<typeof startPackagedSession>> | null = null;
  try {
    const files = createRealFileSystem({ ops: realFileOperations(), ...run.realFiles });
    owner = await startPackagedSession(run.pkg, files, {
      environment: host.environment,
      platformName: "ios-app",
      platform: {
        isApple: true,
        portableLinkBase: "https://yore.computer/",
        filePanels: iosFilePanels,
        faults: nativeFaultHost(() => {
          restart.abort();
        }),
        launchLink: () => null,
        desktop: PLAIN_DESKTOP_PRESENTATION,
      },
      bindings: run.bindings,
      clipboard: nativeClipboardHost(() => peer),
      audio: run.audio,
      preferences,
      onSuspend(callback) {
        suspendListeners.add(callback);
        return () => {
          suspendListeners.delete(callback);
        };
      },
      visibility: {
        hidden: () => hidden,
        onChange(callback) {
          visibilityListeners.add(callback);
          return () => {
            visibilityListeners.delete(callback);
          };
        },
      },
    });
    const session = owner;
    // The safe area, reserved at each edge: a maximized window keeps out of
    // the notch, the status bar and the home indicator.
    let insets = safeInsets(peer, status);
    const struts: Array<() => void> = [];
    const reserveInsets = () => {
      for (const edge of ["top", "left", "right", "bottom"] as const)
        struts.push(reserveStrut({ edge, size: () => insets[edge] }));
    };
    const releaseInsets = () => {
      for (const release of struts.splice(0).reverse()) release();
    };
    reserveInsets();
    releases.push(releaseInsets);
    const router = new DesktopInputRouter(
      host.inputRoots,
      session.windows,
      skiaKeyboardIngress(host, keyboard),
    );
    releases.push(() => {
      router.dispose();
    });
    const admission = { current: () => !restart.signal.aborted && !session.signal.aborted };
    const input = createIosInput({
      router,
      admission,
      background: (x, y) => skiaDesktopBackgroundAt(host, x, y),
      capture(value) {
        peer.capture(value);
      },
      text(value) {
        if (focused) host.renderer.textInput(value);
      },
      focus(value) {
        focused = value;
        host.renderer.textInput({ type: "focus", focused: value });
        if (!value) {
          peer.textInput(null);
          router.blur();
        }
      },
    });
    // Opened as the app opens by itself; a failure ends the app with it.
    const start: { failure: { error: unknown } | null } = { failure: null };
    session.openApp().catch((error: unknown) => {
      start.failure = { error };
    });
    const traceLayout = (why: string) => {
      if (!LAYOUT_DEBUG) return;
      console.error(
        "[ios-layout]",
        why,
        JSON.stringify({
          geometry: status.geometry.geometry,
          insets,
          workingArea: workingArea(),
          mobile: isMobile(),
          windows: session.windows.windows().map((win) => ({
            rect: win.rect(),
            maximized: frameSystem(win).frameState().maximized,
            edge: frameSystem(win).frameEdge(),
          })),
        }),
      );
    };
    traceLayout("start");
    let traced = 0;
    let turns = 0;
    stopTicker();
    let quit = false;
    while (!quit && !restart.signal.aborted && !session.signal.aborted) {
      if (start.failure) throw start.failure.error;
      const next = peer.poll();
      preferences.updateOs(next);
      if (next.revision !== status.revision) {
        status = next;
        const nextInsets = safeInsets(peer, status);
        const insetsChanged = (["top", "left", "right", "bottom"] as const).some(
          (edge) => nextInsets[edge] !== insets[edge],
        );
        insets = nextInsets;
        router.recoverGeometry(() => {
          host.updateGeometry(status.geometry);
        });
        // The struts are read when the viewport changes; a safe area that
        // moved alone (a rotation the size did not show) re-reserves them.
        if (insetsChanged) {
          releaseInsets();
          reserveInsets();
        }
        traceLayout("geometry");
      } else status = next;
      if (status.hidden !== hidden) {
        hidden = status.hidden;
        if (hidden) input.cancel();
        for (const listener of visibilityListeners) listener(hidden);
        if (LAYOUT_DEBUG)
          console.error("[ios-layout]", hidden ? "hidden" : "shown", { framesAcquired });
      }
      appShown ||= session.hasWindow();
      if (LAYOUT_DEBUG && traced < 40 && session.hasWindow() && ++turns % 10 === 0)
        traceLayout(`turn ${String(turns)} (${String(++traced)})`);
      const editing = focused ? host.renderer.editingTarget() : null;
      peer.textInput(editing?.caret ?? null, editing !== null);
      let busy = false;
      for (const event of peer.events()) {
        busy = true;
        if (event.values[0] === 1) {
          quit = true;
          break;
        }
        input.dispatch(event);
      }
      // Drawing waits while iOS has the app in the background.
      if (!hidden) {
        // A frame the screen refused is drawn again once a slot is free.
        if (status.inFlight < 2 && takeUnshown()) host.drawNow();
        advance();
      } else previousTime = performance.now();
      const due = scheduler.nextDue();
      busy ||= due === 0;
      await sleep(hidden ? 100 : busy ? BUSY_POLL_MS : Math.min(IDLE_POLL_MS, due ?? IDLE_POLL_MS));
    }
    if (quit)
      await session.requestQuit().catch((error: unknown) => {
        if (!(error instanceof AppRuntimeDisposedError))
          console.error("[ios-app] quit failed", error);
      });
    // A quit or restart that overtook the launch is not why the app ended.
    if (start.failure && !restart.signal.aborted) throw start.failure.error;
    return { status };
  } finally {
    ticker ??= setInterval(advance, 8);
    try {
      for (const listener of suspendListeners) listener();
    } finally {
      try {
        for (const release of releases.splice(0).reverse()) release();
      } finally {
        try {
          await owner?.dispose();
        } finally {
          stopTicker();
          host.dispose();
        }
      }
    }
  }
}
