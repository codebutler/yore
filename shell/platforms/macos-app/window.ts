import { observeInput } from "../observed-input.ts";
import { programPointerActionService } from "../../../sdk/platform/input.ts";
import type { CanvasPixels } from "../../../sdk/platform/renderer/canvas-values-contract.ts";
import { promiseFrom } from "../../../sdk/std/promise.ts";
import { Window } from "../../../sdk/gui/toolkit.ts";
import { windowSystem } from "../../../sdk/gui/internal/window-system.ts";
import {
  loadCoreFontAssets,
  requireNativeFontRoles,
  WINDOW_TYPOGRAPHY,
} from "../../../sdk/platform/font-assets.ts";
import {
  NativeSkiaGeometryChanged,
  type NativeLoopWait,
  type NativeSkiaApp,
  type createNativeSkiaFromBindings,
  type NativeSkiaAppEvent,
} from "../../../sdk/platform/native/skia/objects.ts";
import type { MenuBar } from "./menu-bar-controller.ts";
import { dispatchNativeInput } from "../../../sdk/platform/native/native-input-dispatch.ts";
import {
  SkiaWidgetRenderer,
  type SkiaLayoutProvider,
  type SkiaTarget,
  type SkiaTree,
} from "../../../sdk/platform/renderer/skia-renderer-core.ts";
import { SkiaText } from "../../../sdk/platform/renderer/skia-text.ts";
import { createAudioMedia } from "../../../sdk/platform/media.ts";
import { boundVideoMedia } from "../../../sdk/platform/video-media.ts";
import type { StorageHost } from "../../../sdk/platform/storage-host.ts";
import { createAppearancePreferences } from "../../../sdk/system/appearance/internal/preferences.ts";
import type { AppearancePreferences } from "../../../sdk/platform/preferences.ts";
import { imageDataUrl } from "../../../sdk/platform/native/canvas-image-host.ts";
import { readWebAsset } from "../../../sdk/platform/native/web-asset.ts";
import { createExternalFileDrop } from "../../../sdk/platform/native/external-file-drop.ts";
import type { MadePictures } from "../../../sdk/platform/native/pixels/made-pictures.ts";
import { createNativePixelWorkerSurfaces } from "../../../sdk/platform/native/pixels/worker-surfaces.ts";
import { createAppCursor } from "../../../sdk/platform/native/cursor/app.ts";
import { skiaCursorDecoder } from "../../../sdk/platform/native/cursor/values.ts";
import { notify } from "../../../sdk/system/notify.ts";
import {
  AppRuntimeDisposedError,
  AppRuntimeStaleOperationError,
} from "../../../sdk/system/apps/internal/app-runtime.ts";
import { nativePerfDrive, nativePerfDriveTypes, nativeWheelRecorder } from "./perf-drive.ts";
import {
  createDisplayPeriod,
  createLoopWake,
  IDLE_CHECK_MS,
  IDLE_POLL_MS,
  IDLE_TURN_MS,
  heldWaitMs,
  nextLinkRate,
  nextTurnDue,
  tickPeriodMs,
  turnWait,
  waitForTick,
  waitWhileIdle,
  type LinkTick,
} from "./loop-pacing.ts";
import {
  beginNativePump,
  nativeFrameProfileJson,
  nativePhase,
  noteNativePump,
} from "../../../sdk/platform/native/window-host/frame-profile.ts";
import { createLoopTrace, nearestVsync, type LoopWaitReason } from "./loop-trace.ts";
import { writeFileSync } from "node:fs";
import { mimeForName } from "../../../sdk/system/files/internal/mime.ts";
import { basename } from "node:path";
import { pathToFileURL } from "node:url";
import { UiEnvironment, type UiEnvironmentServices } from "../../../sdk/platform/ui-environment.ts";
import { UiKeyboard } from "../../../sdk/platform/ui-keyboard.ts";
import { ManualUiScheduler } from "../../../sdk/platform/ui-scheduler.ts";
import type { PrintDocument } from "../../../sdk/platform/renderer/document-pages.ts";
import { createSkiaWindowRenderer } from "../../../sdk/platform/native/window-host/skia-window-renderer.ts";
import {
  createNativeWindowHost,
  type NativeWindowHost,
  type NativeWindowPolicy,
  type PopupRoom,
} from "../../../sdk/system/windows/internal/native-window-host.ts";
import { launchTrace } from "./launch-trace.ts";

/** `YORE_NATIVE_LOOP_SLEEP_MS=8` puts back the run loops' old pacing for a
 *  measurement A/B: a fixed sleep after every turn, whatever the turn did
 *  (a 20 ms turn still slept 8). Unset, the loops pace by the display
 *  (loop-pacing.ts). */
const LOOP_SLEEP_MS = optionalNumber(process.env["YORE_NATIVE_LOOP_SLEEP_MS"]);
/** `YORE_NATIVE_IDLE_POLL_MS`: an idle loop's poll for input, ms, for a
 *  measurement (`IDLE_CHECK_MS` for the app loop, `IDLE_POLL_MS` for the
 *  one-window loop, by default). */
const IDLE_POLL = optionalNumber(process.env["YORE_NATIVE_IDLE_POLL_MS"]);
/** `YORE_NATIVE_LOOP=appkit`: the runtime's idle wait sleeps in AppKit's run
 *  loop (`native_loop.rs`), so input wakes the app loop instead of an idle
 *  poll finding it. Needs a runtime with an idle-wait hook (the
 *  codebutler/bun fork); without one the loop polls, and says why. */
const APPKIT_LOOP = process.env["YORE_NATIVE_LOOP"] === "appkit";

function optionalNumber(value: string | undefined): number | null {
  if (value === undefined || value === "") return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) throw new Error(`Not a duration: ${value}`);
  return number;
}

/** The native idle wait for `app`, or null (logged) when the runtime has
 *  no idle-wait hook: the loop then polls as before. */
function installLoopWait(app: NativeSkiaApp, wake: () => void): NativeLoopWait | null {
  try {
    const wait = app.installLoopWait(wake);
    if (APPKIT_LOOP)
      console.error("[native-loop] appkit: the idle wait sleeps in AppKit's run loop");
    return wait;
  } catch (error) {
    console.error(
      `[native-loop] polling: ${error instanceof Error ? error.message : String(error)}`,
    );
    return null;
  }
}

/** Waits `milliseconds` before the loop's next turn (yielding even at 0, so
 *  the JavaScript event loop runs between turns): a timer, or, after a busy
 *  turn, the end of the event loop's pass for a wait shorter than a timer
 *  can give (loop-pacing.ts `turnWait`). */
function waitForTurn(milliseconds: number, busy: boolean): Promise<void> {
  return new Promise<void>((done) => {
    if (turnWait(milliseconds, busy) === "timer") setTimeout(done, milliseconds);
    else setImmediate(done);
  });
}

/** `YORE_NATIVE_FRAME_PROFILE_OUT=path.json` writes the native frame profile
 *  (frame-profile.ts) when the app ends, with the Skia flush watch's callers
 *  printed beside it when that runs (`YORE_SKIA_FLUSH_DEBUG=1`). */
const FRAME_PROFILE_OUT = process.env["YORE_NATIVE_FRAME_PROFILE_OUT"];
if (FRAME_PROFILE_OUT)
  process.on("exit", () => {
    const json = nativeFrameProfileJson();
    if (json) writeFileSync(FRAME_PROFILE_OUT, json);
    const flush = (globalThis as { yoreSkiaFlush?: { dump(): unknown } }).yoreSkiaFlush;
    if (flush) flush.dump();
    // With the paint trace or the damage view on (`yore.skia.paintTraceDebug`,
    // `yore.skia.outputDamageDebug`), their recent frames, beside the profile.
    const traces = globalThis as {
      yoreSkiaPaint?: { frames(): unknown };
      yoreOutputDamage?: { frames(): unknown };
    };
    if (traces.yoreSkiaPaint)
      writeFileSync(
        `${FRAME_PROFILE_OUT}.paint.json`,
        JSON.stringify(traces.yoreSkiaPaint.frames()),
      );
    if (traces.yoreOutputDamage)
      writeFileSync(
        `${FRAME_PROFILE_OUT}.damage.json`,
        JSON.stringify(traces.yoreOutputDamage.frames()),
      );
  });

function metrics(width: number, height: number) {
  return {
    viewportWidth: width,
    viewportHeight: height,
    containingWidth: width,
    containingHeight: height,
    fontSize: 14,
    characterWidth: 7,
    safeArea: { top: 0, right: 0, bottom: 0, left: 0 },
  };
}

export interface StandaloneWindow {
  readonly root: Window | null;
  closed(): boolean;
  requestClose(): Promise<boolean>;
  activate(active: boolean): void;
  resize?(width: number, height: number): void;
  restoreInputLead(): void;
  dispose(): Promise<void> | void;
}

export interface StandaloneApp {
  /** Where the user's appearance choices are (accent, Light/Dark); the rest
   *  follows macOS. */
  storage: Pick<StorageHost, "local" | "onLocalChange">;
  width: number;
  height: number;
  inset: number;
  fitInitialWindow?: boolean;
  openLink(url: string): void;
  mount(environment: UiEnvironment): Promise<StandaloneWindow>;
}

/** Reads a packaged asset. `now` is the same read done at once, for a
 *  toolchain whose assets are local (`UiEnvironmentServices.assets.readNow`). */
export interface AssetReader {
  (path: string): Promise<ArrayBuffer>;
  now?: (path: string) => ArrayBuffer;
  /** Draws an SVG image to pixels off the drawing thread, for a toolchain
   *  that has a worker for it (`UiEnvironmentServices.assets.rasterizeSvg`). */
  rasterizeSvg?: (bytes: Uint8Array, signal?: AbortSignal) => Promise<CanvasPixels>;
}

export function assetService(readAsset: AssetReader): UiEnvironmentServices["assets"] {
  const now = readAsset.now;
  const rasterizeSvg = readAsset.rasterizeSvg;
  return {
    async read(path: string, signal?: AbortSignal) {
      signal?.throwIfAborted();
      if (path.startsWith("data:")) return imageDataUrl(path).bytes;
      // One on the web, as in a post Beacon reads.
      if (/^https?:/i.test(path)) return readWebAsset(path, signal);
      // A picture in a file, whose Blob the VFS gives an address (readURL).
      if (path.startsWith("blob:")) {
        const reply = await fetch(path, signal ? { signal } : {});
        if (!reply.ok) throw new Error(`${path}: HTTP ${String(reply.status)}`);
        return new Uint8Array(await reply.arrayBuffer());
      }
      const bytes = await readAsset(path);
      signal?.throwIfAborted();
      return new Uint8Array(bytes);
    },
    ...(now ? { readNow: (path: string) => new Uint8Array(now(path)) } : {}),
    ...(rasterizeSvg
      ? { rasterizeSvg: (bytes: Uint8Array, signal?: AbortSignal) => rasterizeSvg(bytes, signal) }
      : {}),
  };
}

export async function runStandaloneWindow(
  native: ReturnType<typeof createNativeSkiaFromBindings>,
  layout: SkiaLayoutProvider,
  readAsset: AssetReader,
  app: StandaloneApp,
) {
  const fonts = await loadCoreFontAssets(readAsset);
  const text = new SkiaText(native.kit, fonts);
  const scheduler = new ManualUiScheduler();
  const keyboard = new UiKeyboard();
  let dirty = true;
  // An app worker can commit a widget update between native input events.
  class WindowRenderer extends SkiaWidgetRenderer {
    override apply(...args: Parameters<SkiaWidgetRenderer["apply"]>) {
      const changed = super.apply(...args);
      if (changed) dirty = true;
      return changed;
    }
  }
  const renderer = new WindowRenderer(layout, "broker");
  const peer = native.createWindow(app.width, app.height);
  let status = peer.poll();
  // macOS's appearance (dark mode, reduced motion) with the user's choices.
  const preferences = createAppearancePreferences(app.storage, status);
  const stopRepaint = preferences.subscribe(() => {
    dirty = true;
  });
  function newSurface() {
    const pixels = status.geometry.surfacePixels;
    const surface = native.kit.MakeSurface(pixels.width, pixels.height);
    if (!surface) throw new Error("Could not allocate the native backing surface");
    return surface;
  }
  const assets = assetService(readAsset);
  let surface = newSurface();
  const layoutEnvironment = {
    metrics: metrics(status.geometry.geometry.width, status.geometry.geometry.height),
    typography: WINDOW_TYPOGRAPHY,
  };
  const target: SkiaTarget = {
    assets,
    editingHost: {
      keyboardPlatform: "mac",
      readClipboard: () => peer.readClipboardText(),
      writeClipboard: (value) => peer.writeClipboardText(value),
      textInput: (rect, active, textEntry) => {
        peer.textInput(rect, active, textEntry);
      },
    },
    kit: native.kit,
    get surface() {
      return surface;
    },
    pictureContext: native.kit,
    text,
    get palette() {
      return preferences.read().palette;
    },
    get colorScheme() {
      return preferences.read().colorScheme;
    },
    clock: scheduler,
    get reducedMotion() {
      return preferences.read().reducedMotion;
    },
    get scale() {
      return status.geometry.geometry.scale;
    },
    left: app.inset,
    top: app.inset,
    environment: layoutEnvironment,
    invalidate() {
      dirty = true;
    },
  };
  const trees: SkiaTree[] = [];
  let pointerOwner: SkiaTree | undefined;
  let standalone: StandaloneWindow | undefined;
  const geometryListeners = new Set<() => void>();
  const environment = new UiEnvironment(
    {
      scheduler,
      keyboard,
      textInput: true,
      geometry: {
        read: () => status.geometry.geometry,
        subscribe(listener) {
          geometryListeners.add(listener);
          return () => {
            geometryListeners.delete(listener);
          };
        },
      },
      assets,
      fonts: {
        ready(roles) {
          return promiseFrom(() => {
            requireNativeFontRoles<string>(fonts, roles);
          });
        },
      },
      preferences: {
        read: () => preferences.read(),
        subscribe: (listener) => preferences.subscribe(listener),
      },
      links: {
        open(url) {
          app.openLink(url);
        },
      },
    },
    (widget, owner, options) => {
      // The window and its popovers are separate roots on the same native surface.
      const mount = widget._mountAsRoot(renderer, target, owner, options);
      const mounted = renderer.tree(
        widget instanceof Window ? windowSystem(widget).frameId() : widget.id,
      );
      trees.push(mounted);
      widget.own(() => {
        const index = trees.indexOf(mounted);
        if (index >= 0) trees.splice(index, 1);
        if (pointerOwner === mounted) pointerOwner = undefined;
        if (trees.length === 1) standalone?.restoreInputLead();
        dirty = true;
      });
      dirty = true;
      return mount;
    },
  );
  // The scheduler's clock: each turn advances it, and a ticker while no turn
  // runs (desktop lifecycle calls can await frames during launch and
  // shutdown).
  let previousTime = performance.now();
  const advanceScheduler = () => {
    const now = performance.now();
    scheduler.advance(Math.min(250, Math.max(0, now - previousTime)));
    previousTime = now;
  };
  let ticker: ReturnType<typeof setInterval> | null = setInterval(advanceScheduler, 8);
  const stopTicker = () => {
    if (ticker) clearInterval(ticker);
    ticker = null;
  };
  try {
    standalone = await app.mount(environment);

    let fitInitial = app.fitInitialWindow;
    let fitted: Window | undefined;
    let closeState: "idle" | "pending" | "closed" = "idle";
    let closeFailure: { cause: unknown } | undefined;
    function requestClose(owner: StandaloneWindow) {
      if (closeState !== "idle") return;
      closeState = "pending";
      void owner.requestClose().then(
        (closed) => {
          closeState = closed ? "closed" : "idle";
        },
        (cause: unknown) => {
          closeFailure = { cause };
        },
      );
    }
    function closed() {
      return closeState === "closed";
    }
    const period = createDisplayPeriod(() => peer.displayBounds().refreshRate ?? null);
    let due = performance.now();
    stopTicker();
    for (;;) {
      if (closeFailure) throw closeFailure.cause;
      if (closed() || standalone.closed()) break;
      advanceScheduler();
      let busy = false;
      const root = standalone.root;
      if (fitInitial && root) {
        // Adopt the lead window's declared geometry once. Later windows keep
        // their desktop positions, and the OS owns user-initiated resizes.
        root.flush();
        const rect = root.rect();
        if (rect.width > 0 && rect.height > 0) {
          fitted = root;
          root.move(0, 0);
          peer.resize(Math.ceil(rect.width), Math.ceil(rect.height));
          fitInitial = false;
        }
      }
      const next = peer.poll();
      preferences.updateOs(next);
      if (next.revision !== status.revision) {
        status = next;
        const { width, height } = status.geometry.geometry;
        if (fitted && windowSystem(fitted).frameMounted() && width > 0 && height > 0) {
          fitted.setGeometry({ left: 0, top: 0, width, height });
        }
        standalone.resize?.(width, height);
        const replacement = newSurface();
        const previous = surface;
        surface = replacement;
        layoutEnvironment.metrics = metrics(
          status.geometry.geometry.width,
          status.geometry.geometry.height,
        );
        previous.dispose();
        for (const listener of geometryListeners) listener();
        dirty = true;
      }

      for (const e of peer.events()) {
        const v = e.values;
        const kind = v[0];
        dirty = true;
        busy = true;
        if (kind === 1) {
          requestClose(standalone);
          continue;
        }
        const root = standalone.root;
        const tree = root && renderer.tree(windowSystem(root).frameId());
        if (!tree) continue;
        dispatchNativeInput(
          renderer,
          keyboard,
          {
            root: tree,
            trees: () => trees,
            hit: (each, x, y) => renderer.pointerHit(each, x, y),
            get pointerOwner() {
              return pointerOwner;
            },
            set pointerOwner(owner) {
              pointerOwner = owner;
            },
            capture: (value) => {
              peer.capture(value);
            },
          },
          e,
        );
        if (kind === 10 || kind === 11) standalone.activate(kind === 11);
      }
      if (standalone.closed()) break;
      standalone.root?.flush();
      for (const tree of trees) tree.flush();
      if (dirty) {
        dirty = false;
        busy = true;
        try {
          const frame = peer.acquireFrame(status.geometry);
          try {
            if (renderer.drawSurface(target, trees).drawn) {
              const image = surface.makeImageSnapshot();
              try {
                frame.surface.getCanvas().drawImage(image, 0, 0);
              } finally {
                image.delete();
              }
              if (!frame.present()) dirty = true;
            } else {
              dirty = true;
            }
          } finally {
            frame.release();
          }
        } catch (error) {
          if (!(error instanceof NativeSkiaGeometryChanged)) throw error;
          dirty = true;
        }
      }
      const nextDueMs = scheduler.nextDue();
      const now = performance.now();
      const turnBusy = busy || nextDueMs === 0;
      due = nextTurnDue({
        busy: turnBusy,
        due,
        now,
        periodMs: period(),
        nextDueMs,
        idleMs: IDLE_POLL ?? IDLE_POLL_MS,
      });
      await waitForTurn(LOOP_SLEEP_MS ?? Math.max(0, due - now), turnBusy);
    }
  } finally {
    ticker ??= setInterval(advanceScheduler, 8);
    try {
      await standalone?.dispose();
    } finally {
      try {
        try {
          environment.dispose();
        } finally {
          await environment.retirement.settled();
        }
      } finally {
        stopTicker();
        stopRepaint();
        preferences.dispose();
        surface.dispose();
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
  }
}

/** Whether a launch failed only because the app's quit or restart overtook
 *  it (the runtime discarded the app, or was disposed, while it launched). */
function overtaken(error: unknown): boolean {
  return error instanceof AppRuntimeStaleOperationError || error instanceof AppRuntimeDisposedError;
}

/** A standalone app of many windows, each one an OS window of its own. */
export interface StandaloneSession {
  /** Whether the app has ended (its last window closed, or a restart). */
  closed(): boolean;
  /** Whether it ended because the app quit (not a restart): a terminate
   *  request macOS is still waiting on is then allowed. */
  quit(): boolean;
  /** Called once, after the first pump has handed on what the OS queued
   *  while the app launched (the documents it was launched to open). The
   *  run loop keeps pumping while it runs; a failure ends the app. */
  started?(): Promise<void>;
  dispose(): Promise<void> | void;
}

export interface StandaloneAppSpec {
  /** What the window system answers the OS with (`desktopNativeWindowPolicy`). */
  readonly policy: NativeWindowPolicy;
  /** Where the user's appearance choices are (accent, Light/Dark); the rest
   *  follows macOS (`app.status()`). */
  readonly storage: Pick<StorageHost, "local" | "onLocalChange">;
  /** Prints for a window, where the OS has no print panel. */
  readonly print?: (win: Window) => PrintDocument;
  /** Saves every print to this PDF instead of showing the print panel. */
  readonly printDestination?: string;
  /** Whose editing keys text fields answer to ("mac" when absent). */
  readonly keyboardPlatform?: "mac" | "other";
  /** The window system moves and resizes windows from their frames' hit
   *  regions, as a Wayland compositor does (a client there cannot place its
   *  own windows). On macOS Yore does it itself, and
   *  `YORE_NATIVE_OS_DRAG=1` hands it back to measure AppKit's stall. */
  readonly osFrameGestures?: boolean;
  /** What is behind a window shows where it draws nothing, and the OS gives
   *  a popup no shadow, so its own is drawn (Wayland). macOS's popups are
   *  opaque and have the system's. */
  readonly seeThroughPopups?: boolean;
  /** `createNativeWindowHost`'s: the largest a popup may be, where the OS does
   *  not say (Wayland). */
  readonly popupRoom?: () => PopupRoom | null;
  /** `SkiaWindowRendererOptions.atSpi`. */
  readonly atSpi?: boolean;
  /** The app's files are the machine's own, at their own paths (Linux): what
   *  is dragged between programs is the files, not copies of them. */
  readonly sharesFiles?: boolean;
  /** Its bindings bring what an AudioPlayer and a VideoPlayer play with
   *  (Linux). Without, a window that has one is refused by name. */
  readonly playsMedia?: boolean;
  /** The native library wakes an idle loop when input arrives, on any
   *  runtime (Linux); the loop then does not poll for it. */
  readonly inputWakes?: boolean;
  /** Canvases that show pictures made elsewhere in this process (a web
   *  engine's), beside those a worker draws. */
  readonly pictures?: MadePictures;
  openLink(url: string): void;
  /** Starts the app's session: its windows mount through `root`, and
   *  `preferences` is the appearance the windows paint with, `text` the text
   *  they draw. */
  mount(
    environment: UiEnvironment,
    root: NativeWindowHost,
    preferences: AppearancePreferences,
    text: SkiaText,
  ): Promise<StandaloneSession>;
  /** Starts the app's menu bar over its native app and windows: refreshed
   *  after every pump, its chosen items (app event 38) run through it. */
  menuBar?(app: NativeSkiaApp, host: NativeWindowHost): MenuBar;
  /** Hears the host and renderer once they exist (a probe's screenshots). */
  observe?(view: {
    readonly host: NativeWindowHost;
    readonly surfaceOf: (win: Window) => ReturnType<SkiaTarget["kit"]["MakeSurface"]>;
  }): void;
}

/** Runs a standalone app whose every Yore window is a borderless OS window
 *  (`createNativeWindowHost`): one Skia renderer, text engine and clock,
 *  a target per OS window. */
export async function runStandaloneApp(
  native: ReturnType<typeof createNativeSkiaFromBindings>,
  layout: SkiaLayoutProvider,
  readAsset: AssetReader,
  spec: StandaloneAppSpec,
) {
  const fonts = await loadCoreFontAssets(readAsset);
  const text = new SkiaText(native.kit, fonts);
  const scheduler = new ManualUiScheduler();
  const keyboard = new UiKeyboard();
  const assets = assetService(readAsset);
  // A measuring drive that types needs the app's test hooks (5) to press
  // keys through the OS.
  const app = native.createApp(nativePerfDriveTypes() ? 5 : 0);
  // Wakes the loop's idle wait for work scheduled or a window invalidated
  // while it waits (an image landing, a timer's callback).
  const wake = createLoopWake();
  // `YORE_NATIVE_LOOP_TRACE=1` (loop-trace.ts): whether the idle wait was
  // woken, so its trace can say why it ended.
  let woken = false;
  const wakeLoop = () => {
    woken = true;
    wake.wake();
  };
  const stopScheduleWake = scheduler.onSchedule(wakeLoop);
  const cursor = createAppCursor(app, skiaCursorDecoder(native.kit));
  // macOS's appearance (dark mode, reduced motion), read before the first
  // frame and on every pump, with the user's own choices over it.
  const preferences = createAppearancePreferences(spec.storage, app.status());
  let environment: UiEnvironment | undefined;
  // An engine's worker draws in software and its pixels come here.
  const pixels = createNativePixelWorkerSurfaces(native.kit);
  const workerSurfaces =
    spec.pictures?.over(pixels, (handle) => native.adoptImage(handle)) ?? pixels;
  const render = createSkiaWindowRenderer({
    ...(spec.atSpi ? { atSpi: true } : {}),
    kit: native.kit,
    workerSurfaces,
    ...(spec.playsMedia
      ? { audioMedia: createAudioMedia, videoMedia: boundVideoMedia(native.kit) }
      : {}),
    text,
    layout,
    keyboard,
    ...(spec.keyboardPlatform ? { keyboardPlatform: spec.keyboardPlatform } : {}),
    clock: scheduler,
    assets,
    palette: () => preferences.read().palette,
    colorScheme: () => preferences.read().colorScheme,
    reducedMotion: () => preferences.read().reducedMotion,
    desktop: () => host.desktop(),
    environment: () => {
      if (!environment) throw new Error("The standalone environment is not ready");
      return environment;
    },
    // The cursor under the pointer, in the window it is over: the app's SDL,
    // inside the Skia library (the compiled app has no SDL of its own).
    cursor: (value) => {
      cursor.apply(value);
    },
    ...(spec.print ? { print: spec.print } : {}),
    ...(spec.printDestination ? { printDestination: spec.printDestination } : {}),
    // Files dropped where no window takes them open as if dropped on the
    // app's Dock icon.
    fileDrop: (drop) =>
      createExternalFileDrop({
        ...drop,
        mimeOf: (path) => mimeForName(basename(path)),
        ...(spec.sharesFiles
          ? {
              paths: (paths, x, y, own) => drop.dropPaths(paths, x, y, !own),
            }
          : {}),
        unclaimed: (paths) => {
          for (const path of paths) spec.policy.open({ kind: "file", value: path });
        },
      }),
    ...(spec.sharesFiles
      ? {
          dragPaths: (os, paths) =>
            os.dragFiles(paths.map((path) => `${pathToFileURL(path).href}\r\n`).join("")),
        }
      : {}),
    onError: (error) => {
      console.error("[native-file-transfer]", error);
      notify(`File transfer failed: ${error instanceof Error ? error.message : String(error)}`);
    },
    invalidated: wakeLoop,
  });
  const launch = launchTrace("macos-app");
  if (launch.enabled) {
    // The first app window drawn ends the launch (a draw that wanted a
    // frame and made one; no desktop is drawn before it here).
    const draw = render.draw.bind(render);
    render.draw = (win, leaveOut) => {
      const drew = draw(win, leaveOut);
      if (drew) launch.presented();
      return drew;
    };
  }
  const fontsReady = (roles: Parameters<UiEnvironment["services"]["fonts"]["ready"]>[0]) =>
    promiseFrom(() => {
      requireNativeFontRoles<string>(fonts, roles);
    });
  let menuBar: MenuBar | null = null;
  // `YORE_NATIVE_LOOP=appkit`: the native idle wait, given back in the
  // `finally` however the loop ends.
  let loopWait: NativeLoopWait | null = null;
  // A measuring drive's queued events join the OS's (`post`), and a wheel
  // recording taps them (perf-drive.ts). Neither exists outside a measuring
  // run, which leaves the app's own `events` alone.
  const posted: NativeSkiaAppEvent[] = [];
  const wheelRecorder = nativeWheelRecorder();
  if (wheelRecorder)
    process.on("exit", () => {
      wheelRecorder.write();
    });
  if (wheelRecorder || process.env["YORE_NATIVE_PERF_DRIVE"]) {
    const read = app.events.bind(app);
    app.events = () => {
      const events: NativeSkiaAppEvent[] = read();
      wheelRecorder?.note(events);
      if (!posted.length) return events;
      const all = [...events, ...posted];
      posted.length = 0;
      return all;
    };
  }
  // Of its own windows: none of it is the bare desktop's.
  const observed = observeInput({ background: () => false, inText: () => false });
  const input = render.input.bind(render);
  render.input = (win, event) => {
    observed.event(event);
    input(win, event);
  };
  const host = createNativeWindowHost(app, render, spec.policy, {
    revealReady: () => fontsReady(["ui", "mono", "display"]),
    menuCommand: (id) => {
      menuBar?.run(id);
    },
    osFrameGestures: spec.osFrameGestures ?? process.env["YORE_NATIVE_OS_DRAG"] === "1",
    seeThroughPopups: spec.seeThroughPopups === true,
    ...(spec.popupRoom ? { popupRoom: spec.popupRoom } : {}),
  });
  environment = new UiEnvironment(
    {
      scheduler,
      keyboard,
      textInput: true,
      geometry: {
        read: () => host.desktop(),
        subscribe: (listener) => host.onDesktopChange(listener),
        floatingArea: (root) => host.floatingArea(root),
        scaleOf: (root) => host.scaleOf(root),
      },
      pointerAction: programPointerActionService((heard) => observed.observers.onInput(heard)),
      assets,
      fonts: { ready: fontsReady },
      preferences: {
        read: () => preferences.read(),
        subscribe: (listener) => preferences.subscribe(listener),
      },
      links: {
        open(url) {
          spec.openLink(url);
        },
      },
    },
    // A menu, popover or tooltip in a popup window of its own; any other
    // root that is not an app window over the key window.
    (widget, owner, options) => host.mountRoot(widget, owner, options),
  );
  // A new palette, colour scheme or motion setting repaints every window.
  const stopRepaint = preferences.subscribe(() => {
    render.appearanceChanged();
  });
  spec.observe?.({ host, surfaceOf: render.surfaceOf });
  // The scheduler's clock. Each turn of the loop advances it; desktop
  // lifecycle calls can also await frames during launch and shutdown, when
  // no turn runs, so a ticker advances it then.
  let previousTime = performance.now();
  const advanceScheduler = () => {
    const now = performance.now();
    scheduler.advance(Math.min(250, Math.max(0, now - previousTime)));
    previousTime = Math.max(previousTime, now);
  };
  // A display link's turn: the clock goes to the time the frame will be
  // shown (the tick's target, from the media clock onto this one), so frame
  // callbacks animate to where the frame is seen. The clock then runs that
  // far ahead of `performance.now()` until a later turn passes it; it never
  // goes back.
  const advanceToTick = (tick: LinkTick) => {
    const target = tick.target - app.mediaNow() + performance.now();
    scheduler.advance(Math.min(250, Math.max(0, target - previousTime)));
    previousTime = Math.max(previousTime, target);
  };
  let ticker: ReturnType<typeof setInterval> | null = setInterval(advanceScheduler, 8);
  const stopTicker = () => {
    if (ticker) clearInterval(ticker);
    ticker = null;
  };
  let session: StandaloneSession | undefined;
  try {
    menuBar = spec.menuBar?.(app, host) ?? null;
    session = await spec.mount(environment, host, preferences, text);
    let started = false;
    const start: { failure: { error: unknown } | null } = { failure: null };
    // `YORE_NATIVE_PERF_DRIVE`: a measuring script's input, one step a pump.
    const drive = nativePerfDrive({
      host,
      input: (win, event) => {
        render.input(win, event);
      },
      post: (event) => {
        posted.push(event);
      },
      press: (win, key) => {
        const os = host.nativeWindow(win);
        if (!os || !app.menuTestHooks) throw new Error("perf keys: no key test hook");
        app.menuTestHooks.press({ window: os, ...key, modifiers: [] });
      },
      snapshot: (win) => {
        const image = render.surfaceOf(win).makeImageSnapshot();
        try {
          return image.encodeToBytes();
        } finally {
          image.delete();
        }
      },
      quit: () => {
        void spec.policy.quit();
      },
    });
    const period = createDisplayPeriod(() => host.refreshRate());
    // The native idle wait wakes the loop when input arrives while the
    // runtime sleeps; the idle check then finds the input.
    const wait = APPKIT_LOOP || spec.inputWakes ? installLoopWait(app, wake.wake) : null;
    loopWait = wait;
    // Tick turns that left a window's draw for later because two of its
    // frames were still in flight (design §4, "Backpressure"): no catch-up
    // frame is queued, the next tick draws it.
    let linkSkips = 0;
    const trace = createLoopTrace({
      vsyncs: (newest) => app.vsyncs(newest),
      presents: () => app.presents(),
      mediaNow: () => app.mediaNow(),
      // The counters: whether it is still installed is no count.
      loopStats: () => {
        if (!wait) return null;
        const { installed: _installed, ...counters } = wait.stats();
        const drained = host.drained();
        return {
          ...counters,
          linkSkip: linkSkips,
          drainSkip: drained.skips,
          drainGap: drained.gaps,
        };
      },
    });
    // Why the idle wait ended, for the trace: the reason its check found.
    let idleReason: LoopWaitReason = "turn";
    // An idle loop's cheap check: the scheduler's due work runs, a measuring
    // drive steps, and the host says whether OS input or a draw waits.
    const idleCheck = () => {
      advanceScheduler();
      if (drive?.check()) {
        idleReason = "drive";
        return true;
      }
      if (scheduler.nextDue() === 0) {
        idleReason = woken ? "wake" : "scheduled";
        return true;
      }
      if (host.pending()) {
        idleReason = woken ? "wake" : "input";
        return true;
      }
      return false;
    };
    let due = performance.now();
    // The display links (appkit): the tick the next turn is for (null: a
    // turn for input or work scheduled), the generation the last tick turn
    // ran for, the turns in a row with nothing to do, and the display
    // interval the last tick gave (null before the first).
    let tick: LinkTick | null = null;
    let seenTick = app.frame().generation;
    let idleTicks = 0;
    let linkPeriod: number | null = null;
    // When the loop last took a turn for a held frame (media clock), until a
    // turn that is not for one.
    let heldAt: number | null = null;
    let noLinkLogged = false;
    stopTicker();
    while (!session.closed()) {
      // `YORE_NATIVE_FRAME_PROFILE`: one sample for the turn; the wait and
      // what runs during it are the sample's gap.
      const endTurn = beginNativePump();
      trace?.turnBegin();
      // A measuring drive is input every turn while it runs.
      let busy = false;
      try {
        nativePhase("scheduler", () => {
          if (tick) advanceToTick(tick);
          else advanceScheduler();
        });
        nativePhase("appPoll", () => {
          preferences.updateOs(app.status());
        });
        nativePhase("drive", () => {
          if (drive?.step()) busy = true;
        });
        const refused = render.backpressure();
        if (host.pump()) busy = true;
        if (tick) linkSkips += render.backpressure() - refused;
        if (!started) {
          started = true;
          session.started?.().catch((error: unknown) => {
            start.failure = { error };
          });
        }
        if (start.failure) throw start.failure.error;
        nativePhase("menuBar", () => {
          menuBar?.refresh();
        });
        // `YORE_NATIVE_FRAME_PROFILE`: the vsync nearest the last present,
        // from the host's passive display link.
        // Only while the loop is traced: the first read starts the passive
        // display link, which a profile alone must not (its rows are paired
        // with builds that have none).
        if (trace)
          noteNativePump((sample) => {
            if (sample.presentedAt)
              sample.vsyncAt = nearestVsync(
                app.vsyncs(32).map((each) => each.vsync),
                sample.presentedAt,
              );
          });
      } finally {
        endTurn();
      }
      const nextDueMs = scheduler.nextDue();
      const now = performance.now();
      busy ||= nextDueMs === 0;
      // With the time this turn's frame callbacks were given (media clock).
      trace?.turnEnd(busy, previousTime - now + app.mediaNow());
      trace?.waitBegin();
      tick = null;
      // The display paces the turns while the native wait is installed; a
      // wait that failed gave the idle wait back, so no tick could wake it.
      const linkable =
        APPKIT_LOOP && wait !== null && LOOP_SLEEP_MS === null && wait.stats().installed;
      if (APPKIT_LOOP && wait && !linkable) host.frameRate("paused");
      if (linkable) {
        // The display paces the turns while anything needs a frame
        // (loop-pacing.ts `nextLinkRate`): a tick wakes the native wait.
        const link = nextLinkRate(busy || render.wantsDraw(), idleTicks);
        idleTicks = link.idleTicks;
        // A tick from before the links paused is for an interval long gone.
        if (link.resumed) seenTick = app.frame().generation;
        const { linked, onScreen } = host.frameRate(link.rate);
        if (link.rate !== "paused" && linked) {
          if (app.frame().held) {
            // A window owes the OS a frame of its new size, and the wait
            // turns no run loop until it presents (native_loop.rs
            // `resize_hold`), so no tick comes: the next turn draws it now,
            // or, when the last held turn could not present it, shortly.
            const waitMs = heldWaitMs(heldAt, host.committed().newest, linkPeriod ?? period());
            heldAt = app.mediaNow();
            await wake.sleep(waitMs);
            trace?.waitEnd(waitMs ? "held-stalled" : "held");
            continue;
          }
          heldAt = null;
          const taken = await waitForTick({
            sleep: wake.sleep,
            frame: () => app.frame(),
            seen: seenTick,
            // Stamped natively at each window's commit, not at the end of
            // the pump: a tick for a vsync between the two is still owed.
            lastCommit: host.committed().oldest,
            yieldTurn: () =>
              new Promise<void>((done) => {
                setImmediate(done);
              }),
            // Two intervals: a link that does not tick (a minimized or
            // hidden window's) still gets its turns.
            // Before the first tick, the display's own period.
            fallbackMs: 2 * (linkPeriod ?? period()),
            closed: () => session?.closed() ?? true,
            now: () => performance.now(),
          });
          if (taken === "held") {
            // A step of an animated zoom opened a hold while the loop waited:
            // its frame is drawn now (no tick can come until it is).
            heldAt = app.mediaNow();
            trace?.waitEnd("held");
            continue;
          }
          tick = taken;
          if (tick) {
            seenTick = tick.generation;
            linkPeriod = tickPeriodMs(tick);
          }
          trace?.waitEnd(tick ? "link" : "fallback");
          continue;
        }
        if (link.rate !== "paused") {
          // No window on screen has a link: none is on screen yet (launch,
          // a first frame held), or the OS has none (before macOS 14). A
          // timer paces at the display's rate instead, as without links.
          if (!noLinkLogged && onScreen) {
            noLinkLogged = true;
            console.error("[native-loop] appkit: no display link, a timer paces the turns");
          }
          due = nextTurnDue({ busy, due, now, periodMs: period(), nextDueMs });
          await waitForTurn(Math.max(0, due - now), busy);
          trace?.waitEnd("paced");
          continue;
        }
      } else if (busy || LOOP_SLEEP_MS !== null) {
        due = nextTurnDue({ busy, due, now, periodMs: period(), nextDueMs });
        await waitForTurn(LOOP_SLEEP_MS ?? Math.max(0, due - now), busy);
        trace?.waitEnd("paced");
        continue;
      }
      // Idle: wait for a reason to take the next turn (loop-pacing.ts).
      woken = false;
      idleReason = "turn";
      await waitWhileIdle({
        sleep: wake.sleep,
        check: idleCheck,
        nextDueMs: () => scheduler.nextDue(),
        closed: () => session?.closed() ?? true,
        now: () => performance.now(),
        // Input wakes the native wait: no poll between whole turns.
        // Polling again once a failed wait gave the idle wait back.
        checkMs: wait?.stats().installed ? IDLE_TURN_MS : (IDLE_POLL ?? IDLE_CHECK_MS),
      });
      trace?.waitEnd(idleReason);
      due = performance.now();
    }
    trace?.dispose();
    if (APPKIT_LOOP && wait) {
      const drained = host.drained();
      console.error(
        `[native-loop] appkit wait ${JSON.stringify({ ...wait.stats(), linkSkip: linkSkips, drainSkip: drained.skips, drainGap: drained.gaps })}`,
      );
    }
    // A launch that failed also ends the session (the runtime rolls the app
    // back, so it has no window and the loop stops before its next check):
    // the failure is still why the app ended, never a quiet exit. The
    // rollback closes the session before the failure has travelled back
    // through the launch's awaits, and its window's disposal can wake the
    // idle wait at once, so the loop may end first: one macrotask lets every
    // one of those hops land before the failure is read.
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
    // A quit or restart that overtook the launch leaves it stale, or its
    // runtime disposed: that is not why the app ended, and a restart must
    // still restart.
    if (start.failure && !overtaken(start.failure.error)) throw start.failure.error;
  } finally {
    try {
      loopWait?.close();
    } catch (error) {
      // Giving the wait back must not skip the rest of the teardown.
      console.error(
        `[native-loop] the idle wait was not given back: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    loopWait = null;
    stopScheduleWake();
    ticker ??= setInterval(advanceScheduler, 8);
    menuBar?.dispose();
    menuBar = null;
    try {
      await session?.dispose();
    } finally {
      try {
        try {
          environment.dispose();
        } finally {
          await environment.retirement.settled();
        }
      } finally {
        stopTicker();
        stopRepaint();
        preferences.dispose();
        pixels.dispose();
        host.dispose(session?.quit() ?? false);
        app.dispose();
        scheduler.dispose();
        keyboard.dispose();
        try {
          await text.layoutsSettled();
        } finally {
          text.dispose();
        }
      }
    }
  }
}
