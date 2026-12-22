// The iOS presentation: one full-screen native window (SDL's UIKit window,
// drawn by Skia on Metal) holding the whole desktop, as the YoreOS Bun
// desktop and the browser's `?renderer=skia` desktop hold theirs
// (createSkiaDesktopEnvironment). iOS has no popup windows and no window an
// app may size, so the macOS app's one-OS-window-per-Yore-window host does
// not apply: Yore's windows, menus and popovers are roots on this surface.
//
// The surface does not know what runs on it: a session starter is handed
// the surface's environment and returns the session (a packaged app's,
// presentIosPackage; the whole desktop's, scripts/native/desktop-ios.ts).
//
// The window follows the screen: a rotation or an iPad's Split View resizes
// it, and the desktop's geometry follows. The safe area (the notch, the
// status bar, the home indicator) is reserved as struts, so a maximized
// window (a phone's) fills what is left. In the background the window is
// hidden: no frame is drawn (iOS forbids GPU work there), and the app's
// lifecycle reports it hidden.
//
// The run loop: each turn reads the window and its events and advances the
// clock, which draws the frames the desktop scheduled. While something is
// drawn (an animation, a frame owed) a turn runs every `BUSY_POLL_MS`. Idle,
// the runtime sleeps in UIKit's run loop through the native idle wait
// (native_loop.rs, the codebutler/bun fork's hook), as the macOS app does
// under `YORE_NATIVE_LOOP=appkit`: a touch, a key or a system event ends the
// wait at once, and so does work JavaScript schedules (a timer falling due,
// a worker's message that schedules a frame, `scheduler.onSchedule`). A whole
// turn still runs every `IDLE_TURN_MS` for what nothing announces. A runtime
// without the hook (a stock Bun) polls every `IDLE_POLL_MS` instead, and says
// so; `YORE_IOS_LOOP=poll` forces that, for a measurement A/B.
//
// `YORE_IOS_LOOP_DEBUG=1` prints a line a second: turns, busy turns, what
// ended the idle sleeps, and the native wait's counters, as `[ios-loop]`.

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
import {
  createSkiaDesktopEnvironment,
  type SkiaDesktopEnvironment,
} from "../../../sdk/platform/renderer/skia-desktop-environment.ts";
import {
  skiaDesktopBackgroundAt,
  skiaKeyboardIngress,
} from "../../../sdk/platform/renderer/skia-desktop-queries.ts";
import { ManualUiScheduler } from "../../../sdk/platform/ui-scheduler.ts";
import { UiKeyboard } from "../../../sdk/platform/ui-keyboard.ts";
import { storageHost } from "../../../sdk/platform/storage-host.ts";
import { openLink } from "../../../sdk/platform/link-opener.ts";
import { nativeClipboardHost } from "../../../sdk/platform/native/clipboard.ts";
import { createNativePixelWorkerSurfaces } from "../../../sdk/platform/native/pixels/worker-surfaces.ts";
import type { NativeAudioOutput } from "../../../sdk/platform/native/audio/output.ts";
import type { FilePanelHost } from "../../../sdk/platform/file-panels.ts";
import { createAppearancePreferences } from "../../../sdk/system/appearance/internal/preferences.ts";
import { createRealFileSystem } from "../../../sdk/system/files/internal/real-file-system.ts";
import type { RealFileRecords } from "../../../sdk/system/files/internal/real-file-records.ts";
import { realFileOperations } from "../../../sdk/platform/real-files.ts";
import { DesktopInputRouter } from "../../../sdk/system/windows/internal/desktop-input-router.ts";
import { reserveStrut, workingArea } from "../../../sdk/system/windows/internal/index.ts";
import { isMobile } from "../../../sdk/system/environment/internal/mobile.ts";
import { windowSystem as frameSystem } from "../../../sdk/gui/internal/window-system.ts";
import { AppRuntimeDisposedError } from "../../../sdk/system/apps/internal/app-runtime.ts";
import { nativeFaultHost } from "../../../scripts/native/faults.ts";
import type { AppPackage } from "../../../scripts/native/scriptc/standalone/package.ts";
import type { UiEnvironment } from "../../../sdk/platform/ui-environment.ts";
import type { DesktopWindowSystem } from "../../../sdk/system/windows/internal/desktop-window-system.ts";
import { PLAIN_DESKTOP_PRESENTATION } from "../desktop-presentation.ts";
import { unavailable } from "../unavailable.ts";
import { startPackagedSession } from "../macos-app/session.ts";
import type { SingleAppBinding } from "../macos-app/runtime.ts";
import { assetService, type AssetReader } from "../macos-app/window.ts";
import { desktopPointerActionService, type RawInputSample } from "../../../sdk/platform/input.ts";
import { createIosInput } from "./input.ts";
import { launchTrace } from "../macos-app/launch-trace.ts";
import { createLoopWake, type LoopWake } from "../macos-app/loop-pacing.ts";
import type { NativeLoopWait } from "../../../sdk/platform/native/skia/objects.ts";
import { installTimerTrace, type TimerGlobals } from "../../../sdk/platform/timer-trace.ts";
import { enableTurnWatch, takeTurnWatch } from "../../../sdk/platform/turn-watch.ts";
import {
  installSkiaPerformance,
  skiaFrameProfiler,
} from "../../../sdk/platform/renderer/skia-performance.ts";
import { createIosTurnDebug } from "./turn-debug.ts";

/** The screen as the window last read it, for the mobile host's layout
 *  decision (bindings.ts). */
export interface IosScreenReport {
  set(size: { readonly width: number; readonly height: number }): void;
}

type NativeSkia = ReturnType<typeof createNativeSkiaFromBindings>;

/** The idle poll without the native idle wait, ms: how soon a tap on a
 *  still screen is seen. */
const IDLE_POLL_MS = 16;
/** With the native idle wait, the longest an idle loop sleeps before a
 *  whole turn anyway, ms (what no wake announces: a start that failed). */
const IDLE_TURN_MS = 250;
/** A busy turn's wait, ms (the display's rate on every iPhone but ProMotion
 *  models, which then draw at 60 Hz). */
const BUSY_POLL_MS = 8;
/** A hidden app's turn, ms: it only watches for being shown again. */
const HIDDEN_TURN_MS = 100;

/** `YORE_IOS_LAYOUT_DEBUG=1` logs the screen, the safe area, the working
 *  area and each window's frame whenever the geometry changes, as
 *  `[ios-layout]`. */
const LAYOUT_DEBUG = process.env["YORE_IOS_LAYOUT_DEBUG"] === "1";
/** `YORE_IOS_LOOP=poll`: no native idle wait (the A/B's control). */
const POLL_LOOP = process.env["YORE_IOS_LOOP"] === "poll";
const LOOP_DEBUG = process.env["YORE_IOS_LOOP_DEBUG"] === "1";
/** `YORE_IOS_TURN_DEBUG=<ms>`: each turn at least that long, split into
 *  input, the scheduler's frame and a redraw, with the turn watch's counts
 *  and the Skia frame's phases, as `[ios-turn]` (turn-debug.ts). */
const TURN_DEBUG_MS = Number(process.env["YORE_IOS_TURN_DEBUG"] ?? "") || 0;
/** `YORE_TIMER_DEBUG=1`: a line a second counting the runtime's timer fires
 *  by the stack that made each timer, as `[timer-trace]` — what wakes an
 *  idle desktop (timer-trace.ts). Installed as this module loads, before the
 *  desktop starts. `YORE_TIMER_DEBUG_FRAMES` keeps more frames (default 4). */
if (process.env["YORE_TIMER_DEBUG"] === "1")
  installTimerTrace({
    globals: globalThis as unknown as TimerGlobals,
    now: () => performance.now(),
    log: (line) => {
      console.error(line);
    },
    frames: Number(process.env["YORE_TIMER_DEBUG_FRAMES"] ?? "") || 4,
  });
/** `YORE_IOS_INPUT_DEBUG=1` also traces each change of the text-input
 *  session the turn asks for: active or not, and its keyboard traits. */
const TEXT_INPUT_DEBUG = process.env["YORE_IOS_INPUT_DEBUG"] === "1";

const sleep = (milliseconds: number) =>
  new Promise<void>((done) => {
    if (milliseconds <= 0) setImmediate(done);
    else setTimeout(done, milliseconds);
  });

/** A session on the surface: the windows its input goes to, and its life. */
export interface IosSurfaceSession {
  readonly windows: DesktopWindowSystem;
  /** Aborted when the session ends by itself. */
  readonly signal: AbortSignal;
  /** Starts what the session shows (the app as it opens by itself, the
   *  desktop's boot); a failure ends the app with it. */
  start(): Promise<void>;
  /** Whether it shows a window yet: its first presented frame ends the
   *  launch trace. */
  hasWindow(): boolean;
  /** The OS asked the app to quit: settles once the session has handled it. */
  requestQuit(): Promise<unknown>;
  dispose(): Promise<void>;
  /** Whether the input just reported was taken by what it woke (the
   *  desktop's screensaver and its dismiss guard): it is then not routed on.
   *  A session with no takeover leaves it out. */
  inputShielded?(): boolean;
}

/** What the surface gives the session it starts. */
export interface IosSurfaceHost {
  readonly environment: UiEnvironment;
  /** The surface's desktop: its controls' bounds, for a display host. */
  readonly desktop: SkiaDesktopEnvironment;
  /** The native window: its clipboard, its text input. */
  readonly peer: NativeSkiaWindow;
  /** The appearance (iOS's under the user's choices). */
  readonly preferences: ReturnType<typeof createAppearancePreferences>;
  /** Ends this session and starts a new one (a fault's Restart). */
  restart(): void;
  /** Hears the session leaving (a quit, a restart). */
  readonly onSuspend: (callback: () => void) => () => void;
  /** Whether the app is in the background, and each change. */
  readonly visibility: {
    readonly hidden: () => boolean;
    readonly onChange: (callback: (hidden: boolean) => void) => () => void;
  };
  /** Hears every touch, pointer, wheel and key before it is routed, for
   *  the session's input observers (sdk/platform/input.ts). */
  readonly onInput: (callback: (sample: RawInputSample) => void) => () => void;
}

export type IosSessionStarter = (host: IosSurfaceHost) => Promise<IosSurfaceSession>;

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

/** A packaged app on the surface: its own composition (startPackagedSession)
 *  over the device's files. */
export function presentIosPackage(
  pkg: AppPackage,
  native: NativeSkia,
  layout: SkiaLayoutProvider,
  readAsset: AssetReader,
  realFiles: { readonly appDataRoot: string; readonly records?: RealFileRecords },
  bindings: readonly SingleAppBinding[],
  screen: IosScreenReport,
  audio?: (() => NativeAudioOutput) | null,
) {
  return presentIosSurface(native, layout, readAsset, screen, async (host) => {
    const files = createRealFileSystem({ ops: realFileOperations(), ...realFiles });
    const session = await startPackagedSession(pkg, files, {
      environment: host.environment,
      platformName: "ios-app",
      platform: {
        isApple: true,
        portableLinkBase: "https://yore.computer/",
        filePanels: iosFilePanels,
        faults: nativeFaultHost(() => {
          host.restart();
        }),
        launchLink: () => null,
        desktop: PLAIN_DESKTOP_PRESENTATION,
      },
      bindings,
      clipboard: nativeClipboardHost(() => host.peer),
      audio: audio ?? null,
      preferences: host.preferences,
      onSuspend: host.onSuspend,
      visibility: host.visibility,
      input: host.onInput,
    });
    return {
      windows: session.windows,
      signal: session.signal,
      start: () => session.openApp(),
      hasWindow: session.hasWindow,
      requestQuit: () => session.requestQuit(),
      dispose: session.dispose,
    };
  });
}

/** Runs sessions on the full-screen surface until one ends by itself or
 *  iOS quits the app; a fault's Restart starts the next. */
export async function presentIosSurface(
  native: NativeSkia,
  layout: SkiaLayoutProvider,
  readAsset: AssetReader,
  screen: IosScreenReport,
  startSession: IosSessionStarter,
) {
  const fonts = await loadCoreFontAssets(readAsset);
  const text = new SkiaText(native.kit, fonts);
  const scheduler = new ManualUiScheduler();
  const keyboard = new UiKeyboard();
  const assets = assetService(readAsset);
  // SDL's UIKit window always fills the screen; the size asked for is moot.
  const peer = native.createWindow(390, 844);
  // The idle wait wakes the run loop's sleep; installed once SDL is up.
  const wake = createLoopWake();
  const woken: WakeReason = { reason: null };
  const idleWait = POLL_LOOP ? null : installIdleWait(native, wake, woken);
  try {
    let status = peer.poll();
    screen.set(status.geometry.geometry);
    // iOS's appearance (dark mode, reduced motion) under the user's choices.
    const preferences = createAppearancePreferences(storageHost(), status);
    try {
      for (;;) {
        const restart = new AbortController();
        const result = await runSurface({
          startSession,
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
          restart,
          wake,
          woken,
          idleWait,
        });
        status = result.status;
        if (!restart.signal.aborted) return;
      }
    } finally {
      preferences.dispose();
    }
  } finally {
    idleWait?.close();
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
  readonly startSession: IosSessionStarter;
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
  /** Aborted by a fault's Restart: the session ends and a new one starts. */
  readonly restart: AbortController;
  /** The run loop's sleep, woken early by input and scheduled work. */
  readonly wake: LoopWake;
  /** What ended the loop's last sleep, for the trace. */
  readonly woken: WakeReason;
  /** The native idle wait, or null when the loop polls. */
  readonly idleWait: NativeLoopWait | null;
}

/** What woke the run loop's sleep first, until the loop clears it. */
interface WakeReason {
  reason: "schedule" | "input" | null;
}

/** What woke the loop, read after the sleep: a function call, so the reset
 *  before the sleep does not narrow it (the wake callbacks set it). */
function wokenBy(woken: WakeReason): "schedule" | "input" | "timer" {
  return woken.reason ?? "timer";
}

/** The native idle wait, or null (said why) when the runtime has none. */
function installIdleWait(
  native: NativeSkia,
  wake: LoopWake,
  woken: WakeReason,
): NativeLoopWait | null {
  try {
    const wait = native.installLoopWait(() => {
      woken.reason ??= "input";
      wake.wake();
    });
    console.error("[ios-loop] idle: the runtime sleeps in UIKit's run loop");
    return wait;
  } catch (error) {
    console.error(`[ios-loop] polling: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

/** One session on the window, until the app quits or a fault restarts it. */
async function runSurface(run: SurfaceRun): Promise<{ status: NativeSkiaStatus }> {
  const { native, peer, scheduler, keyboard, preferences, restart, wake, woken, idleWait } = run;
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
  /** Set once the session has a window: its first presented frame ends the launch. */
  let appShown = false;
  const launch = launchTrace("ios-app");
  // A Canvas handed to a worker (an engine's or an emulator's) draws into
  // RGBA pixels the desktop composites; iOS has no worker WebGL context.
  const workerSurfaces = createNativePixelWorkerSurfaces(native.kit);
  const host = await createSkiaDesktopEnvironment({
    kit: native.kit,
    pictureContext: native.kit,
    effects: native.effects,
    workerSurfaces,
    layout: run.layout,
    editingHost: {
      keyboardPlatform: "mac",
      readClipboard: () => peer.readClipboardText(),
      writeClipboard: (value) => peer.writeClipboardText(value),
      textInput: (rect, active, textEntry) => {
        peer.textInput(rect, active, textEntry);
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
        pointerAction: desktopPointerActionService(),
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
        // Two frames already wait on the GPU and the native host refuses a
        // third ("presentation backpressure"): this one is drawn again once
        // a slot is free, as the macOS window host leaves it for a later pump.
        if (peer.poll().inFlight >= 2) {
          unshown = true;
          return null;
        }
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
  const inputListeners = new Set<(sample: RawInputSample) => void>();
  let focused = status.focused;
  let textInputAsked = "";
  const releases: Array<() => void> = [];
  let owner: IosSurfaceSession | null = null;
  try {
    owner = await run.startSession({
      environment: host.environment,
      desktop: host,
      peer,
      preferences,
      restart() {
        restart.abort();
      },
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
      onInput(callback) {
        inputListeners.add(callback);
        return () => {
          inputListeners.delete(callback);
        };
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
      // Frames and delays on the desktop's clock; the hold measured on real
      // time (the clock is advanced once a turn, and capped after a sleep).
      clock: {
        now: () => performance.now(),
        frame: (callback) => scheduler.frame(callback),
        delay: (milliseconds, callback) => scheduler.delay(milliseconds, callback),
      },
      reducedMotion: () => preferences.read().reducedMotion,
      background: (x, y) => skiaDesktopBackgroundAt(host, x, y),
      capture(value) {
        peer.capture(value);
      },
      observe(sample) {
        for (const listener of Array.from(inputListeners))
          if (inputListeners.has(listener)) listener(sample);
      },
      shielded: () => session.inputShielded?.() ?? false,
      editing: () => host.renderer.editingTarget(),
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
    // Started as the session starts by itself; a failure ends the app with it.
    const start: { failure: { error: unknown } | null } = { failure: null };
    session.start().catch((error: unknown) => {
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
    // Work scheduled while the loop sleeps (a timer, a frame a worker's
    // message asked for) and the session ending wake it.
    releases.push(
      scheduler.onSchedule(() => {
        woken.reason ??= "schedule";
        wake.wake();
      }),
    );
    const wakeOnAbort = () => {
      wake.wake();
    };
    restart.signal.addEventListener("abort", wakeOnAbort);
    session.signal.addEventListener("abort", wakeOnAbort);
    releases.push(() => {
      restart.signal.removeEventListener("abort", wakeOnAbort);
      session.signal.removeEventListener("abort", wakeOnAbort);
    });
    const loopTrace = LOOP_DEBUG ? createIosLoopTrace(idleWait) : null;
    const turnDebug = TURN_DEBUG_MS > 0 ? createTurnDebug(TURN_DEBUG_MS) : null;
    stopTicker();
    let quit = false;
    while (!quit && !restart.signal.aborted && !session.signal.aborted) {
      turnDebug?.begin();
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
      peer.textInput(editing?.caret ?? null, editing !== null, editing?.textEntry);
      if (TEXT_INPUT_DEBUG) {
        const asked = JSON.stringify(
          editing ? { focused, textEntry: editing.textEntry } : { focused },
        );
        if (asked !== textInputAsked) {
          textInputAsked = asked;
          console.error("[ios-input] text input", asked);
        }
      }
      let busy = false;
      for (const event of peer.events()) {
        busy = true;
        if (event.values[0] === 1) {
          quit = true;
          break;
        }
        input.dispatch(event);
      }
      turnDebug?.mark("events");
      // Drawing waits while iOS has the app in the background.
      if (!hidden) {
        // A frame the screen refused is drawn again once a slot is free.
        if (status.inFlight < 2 && takeUnshown()) host.drawNow();
        turnDebug?.mark("redraw");
        advance();
        turnDebug?.mark("advance");
      } else previousTime = performance.now();
      turnDebug?.end();
      const due = scheduler.nextDue();
      // In the background nothing is drawn, so a frame stays due: that is no
      // reason to spin. Turn slowly until iOS shows the app again (input
      // still wakes the wait sooner).
      if (hidden) {
        loopTrace?.turn(false);
        woken.reason = null;
        const slept = performance.now();
        await wake.sleep(HIDDEN_TURN_MS);
        loopTrace?.slept(performance.now() - slept, wokenBy(woken));
        continue;
      }
      // A frame the screen refused is owed: the next turn draws it.
      busy ||= due === 0 || unshown;
      loopTrace?.turn(busy);
      if (busy) {
        await sleep(BUSY_POLL_MS);
        continue;
      }
      // Idle: sleep until woken (input, scheduled work) or the next timer.
      const idleMs = idleWait ? IDLE_TURN_MS : IDLE_POLL_MS;
      woken.reason = null;
      const slept = performance.now();
      await wake.sleep(Math.min(idleMs, due ?? idleMs));
      loopTrace?.slept(performance.now() - slept, wokenBy(woken));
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
          workerSurfaces.dispose();
        }
      }
    }
  }
}

/** `YORE_IOS_TURN_DEBUG`: the turn watch and the Skia frame profile feed it. */
function createTurnDebug(thresholdMs: number) {
  enableTurnWatch();
  // Installed first: the install reads the storage key and would turn the
  // profiler back off if the first frame installed it after this.
  installSkiaPerformance();
  skiaFrameProfiler.enabled = true;
  return createIosTurnDebug({
    thresholdMs,
    now: () => performance.now(),
    log: (line) => {
      console.error(line);
    },
    takeTurn: takeTurnWatch,
    takeFrames: () => {
      const frames = skiaFrameProfiler.frames();
      skiaFrameProfiler.reset();
      return frames;
    },
  });
}

/** `YORE_IOS_LOOP_DEBUG=1`: a line a second about the run loop. */
function createIosLoopTrace(idleWait: NativeLoopWait | null) {
  let turns = 0;
  let busyTurns = 0;
  let sleeps = 0;
  let sleptMs = 0;
  const ended = new Map<string, number>();
  let previous = idleWait?.stats() ?? null;
  let since = performance.now();
  const flush = () => {
    const now = performance.now();
    const stats = idleWait?.stats() ?? null;
    const delta =
      stats && previous
        ? {
            waits: stats.waits - previous.waits,
            input: stats.input - previous.input,
            descriptor: stats.descriptor - previous.descriptor,
            timeout: stats.timeout - previous.timeout,
            refused: stats.refused - previous.refused,
            installed: stats.installed,
          }
        : null;
    console.error(
      "[ios-loop]",
      JSON.stringify({
        ms: Math.round(now - since),
        turns,
        busy: busyTurns,
        sleeps,
        sleptMs: Math.round(sleptMs),
        ended: Object.fromEntries(ended),
        wait: delta,
      }),
    );
    previous = stats;
    since = now;
    turns = busyTurns = sleeps = sleptMs = 0;
    ended.clear();
  };
  return {
    turn(busy: boolean) {
      turns++;
      if (busy) busyTurns++;
      if (performance.now() - since >= 1000) flush();
    },
    slept(ms: number, reason: string) {
      sleeps++;
      sleptMs += ms;
      ended.set(reason, (ended.get(reason) ?? 0) + 1);
    },
  };
}
