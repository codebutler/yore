// The Linux desktop's surface: one native window the size of the display,
// holding everything the desktop draws, its clients' windows included. The
// window is the display itself, or a window of another session the desktop
// runs nested in (the native library decides; the calls are the same).
//
// A turn of the loop reads the window's input and the clients' requests,
// advances the clock (which draws the frames the desktop scheduled) and
// flushes the clients. Between turns the process sleeps: input, a client or
// a timer wakes it.
import { promiseFrom } from "../../../sdk/std/promise.ts";
import { loadCoreFontAssets, requireNativeFontRoles } from "../../../sdk/platform/font-assets.ts";
import {
  NativeSkiaDeviceLost,
  NativeSkiaGeometryChanged,
  type createNativeSkiaFromBindings,
  type NativeSkiaApp,
  type NativeSkiaStatus,
  type NativeSkiaWindow,
} from "../../../sdk/platform/native/skia/objects.ts";
import type { SkiaSurface as Surface } from "../../../sdk/platform/renderer/skia-api.ts";
import type { KeyStroke } from "./clients.ts";
import type { LinuxClipboard } from "./clipboard.ts";
import { createReader, type Readable } from "./reader.ts";
import { createSeen, createShown } from "./seen.ts";
import { turnMeterOf } from "./turn-meter.ts";
import type { OutputDamage } from "../../../sdk/platform/renderer/output-damage.ts";
import type { SkiaLayoutProvider } from "../../../sdk/platform/renderer/skia-renderer-core.ts";
import type { SkiaWorkerSurfaces } from "../../../sdk/platform/renderer/skia-renderer.ts";
import { SkiaText } from "../../../sdk/platform/renderer/skia-text.ts";
import {
  createSkiaDesktopEnvironment,
  type SkiaDesktopEnvironment,
} from "../../../sdk/platform/renderer/skia-desktop-environment.ts";
import {
  skiaAccessibleAction,
  skiaAccessibleDesktop,
  skiaAccessibleDesktopRevision,
  skiaAccessibleFrame,
  skiaDesktopBackgroundAt,
  skiaKeyboardIngress,
  skiaPointerCursorAt,
} from "../../../sdk/platform/renderer/skia-desktop-queries.ts";
import { createExternalFileDrop } from "../../../sdk/platform/native/external-file-drop.ts";
import { mimeForName } from "../../../sdk/system/files/internal/mime.ts";
import { notify } from "../../../sdk/system/notify.ts";
import { ManualUiScheduler } from "../../../sdk/platform/ui-scheduler.ts";
import { UiKeyboard } from "../../../sdk/platform/ui-keyboard.ts";
import type { UiEnvironment } from "../../../sdk/platform/ui-environment.ts";
import { createAudioMedia } from "../../../sdk/platform/media.ts";
import { boundVideoMedia } from "../../../sdk/platform/video-media.ts";
import { storageHost } from "../../../sdk/platform/storage-host.ts";
import { openLink } from "../../../sdk/platform/link-opener.ts";
import { requiredValue } from "../../../sdk/platform/required-value.ts";
import { appsLaunching } from "../../../sdk/system/apps/internal/launching.ts";
import { createAppCursor } from "../../../sdk/platform/native/cursor/app.ts";
import {
  loadNativeCursorArtwork,
  nativeCursorArtwork,
} from "../../../sdk/platform/native/cursor/artwork.ts";
import { skiaCursorDecoder } from "../../../sdk/platform/native/cursor/values.ts";
import { createAppearancePreferences } from "../../../sdk/system/appearance/internal/preferences.ts";
import { DesktopInputRouter } from "../../../sdk/system/windows/internal/desktop-input-router.ts";
import type { DesktopWindowSystem } from "../../../sdk/system/windows/internal/desktop-window-system.ts";
import { createSurfaceInput } from "../surface-input.ts";
import { windowSystem } from "../../../sdk/gui/internal/window-system.ts";
import type { WidgetId } from "../../../sdk/platform/renderer/widget-id-contract.ts";
import { createSentInput } from "./sent-input.ts";
import { bothInputs, isComposed, type SentEvent, type VisitorInput } from "./remote-input.ts";
import { assetService, type AssetReader } from "../macos-app/window.ts";
import {
  createDisplayPeriod,
  createLoopWake,
  IDLE_TURN_MS,
  nextTurnDue,
  turnWait,
  waitWhileIdle,
} from "../macos-app/loop-pacing.ts";

/** The pointer's events: it moved, was pressed or let go, or the wheel turned. */
const MOTION = 2;
const WHEEL = 5;
/** The pointer in a visitor's hand, in the colour of what is shared. */
const VISITOR_COLOR = [80, 214, 162] as const;

type NativeSkia = ReturnType<typeof createNativeSkiaFromBindings>;

/** A session on the surface: the windows its input goes to, and its life. */
export interface LinuxSurfaceSession {
  readonly windows: DesktopWindowSystem;
  /** Aborted when the session ends. */
  readonly signal: AbortSignal;
  /** Starts the desktop; a failure ends the process with it. */
  start(): Promise<void>;
  /** What clients asked since the last turn. */
  pump(): void;
  /** Takes an event before anything else hears it: the lock screen's. */
  take(event: SentEvent): boolean;
  /** Whether typed text is wanted with no field focused (the lock's). */
  typing(): boolean;
  /** What a screen reader may be told of. */
  readable(): Readable;
  /** Whether what `root` shows gives a permission: no visitor answers it, and
   *  no program. */
  asksPermission(root: WidgetId): boolean;
  /** A visitor takes that away: false when it is to hear their Escape. */
  takeQuestionAway(root: WidgetId): boolean;
  /** What clients were told of the turn's input goes out. */
  flush(): void;
  /** Hands on a key or a press, `route` being the desktop's own handling. */
  key(stroke: KeyStroke, route: () => void): void;
  press(route: () => void): void;
  release(at: { readonly x: number; readonly y: number }, route: () => void): void;
  moved(
    at: { readonly x: number; readonly y: number },
    by?: { readonly x: number; readonly y: number },
  ): void;
  /** A press is taken back, where it is: nothing is clicked or dropped. */
  letGo(): void;
  /** Writes text of a visitor's that no key made in the program that has the
   *  keyboard. */
  write(text: string): void;
  /** Someone who uses the desktop from another computer. */
  readonly visitor: VisitorInput;
  /** The visitor moved the pointer there; it is one pointer. */
  placePointer(x: number, y: number): void;
  /** Hands files dragged over a program on to it. */
  dragPaths(paths: readonly string[], x: number, y: number): boolean;
  /** Whether something is dragged between programs. */
  dragging(): boolean;
  dispose(): Promise<void>;
}

/** The pointer's picture, at `x`, `y` in CSS px; its size is device px. */
export interface DrawnPointer {
  readonly x: number;
  readonly y: number;
  readonly rgba: Uint8Array | Uint8ClampedArray;
  readonly width: number;
  readonly height: number;
  readonly hotX: number;
  readonly hotY: number;
}

/** What the surface gives the session it starts. */
export interface LinuxSurfaceHost {
  readonly environment: UiEnvironment;
  readonly desktop: SkiaDesktopEnvironment;
  readonly peer: NativeSkiaWindow;
  readonly preferences: ReturnType<typeof createAppearancePreferences>;
  /** The display as the window has it now. */
  geometry(): NativeSkiaStatus["geometry"];
  /** Hears each change of the display. */
  /** Counts the changes of the geometry, and of the screens it covers. */
  revision(): number;
  onGeometry(listener: () => void): () => void;
  /** Whether what is drawn is on the screens: not while they are off, or
   *  another session's. */
  isLit(): boolean;
  /** Since when a picture is on them, by `performance.now()`: lit again they are
   *  black until the first one. Null while none is. */
  shownSince(): number | null;
  /** Hears when that begins and ends. */
  onShownChange(listener: () => void): () => void;
  /** Whether anybody sees what is drawn: on the screens, or from elsewhere
   *  (`watch`) while they are off. */
  isSeen(): boolean;
  /** Somebody looks at what is drawn who is not at the screens: with those off
   *  the desktop and its programs draw on, until the answer is called. */
  watch(): () => void;
  /** Resolves when what is drawn now is on the screens, or cannot be. */
  shown(): Promise<void>;
  /** Hears each frame once it is drawn, with its picture and what it changed
   *  of the last one's, in the picture's pixels; the picture is only there
   *  until the listener returns. */
  onFrame(listener: (picture: Surface, changed: OutputDamage) => void): () => void;
  /** Draws a frame now, though nothing changed. */
  drawFrame(): void;
  /** The pointer: where it is and what it looks like (null: hidden). */
  pointer(): DrawnPointer | null;
  /** Lets files go at a place on the desktop, as if dragged there from
   *  outside it. */
  drop(
    paths: readonly string[],
    at: { readonly x: number; readonly y: number },
    own: boolean,
  ): void;
  /** Has the next turn come now: there is something new to ask for. */
  wake(): void;
  /** Hears the session leaving. */
  readonly onSuspend: (callback: () => void) => () => void;
}

export interface LinuxSurfaceOptions {
  readonly native: NativeSkia;
  readonly layout: SkiaLayoutProvider;
  /** For the desktop's own text fields. */
  readonly clipboard: Pick<LinuxClipboard, "readText" | "writeText">;
  readonly readAsset: AssetReader;
  /** The size of the window, where the display does not decide it. */
  readonly size: { readonly width: number; readonly height: number };
  /** The canvases other programs draw into. */
  workerSurfaces(
    app: NativeSkiaApp,
    display: NativeSkiaWindow,
  ): SkiaWorkerSurfaces & { dispose(): void };
  startSession(host: LinuxSurfaceHost): Promise<LinuxSurfaceSession>;
  /** Whether a frame can be drawn while no screen shows it. */
  drawsInTheDark?(): boolean;
  /** The screens are its own, not another desktop's. */
  readonly ownScreens?: boolean;
  /** Ends each turn, after the frame it drew if it drew one. `seen`: somebody sees
   *  it, which nobody at the screens does before they have a picture. */
  turned?(seen: boolean): void;
}

/** `YORE_FRAME_DEBUG=1`: each second something was shown, how many frames and
 *  how long the turns that drew them took. */
function frameMeter() {
  let since = performance.now();
  let first = -1;
  let turns: number[] = [];
  return {
    turn(ms: number, presented: number) {
      if (first < 0) first = presented;
      if (ms > 0.5) turns.push(ms);
      const now = performance.now();
      if (now - since < 1000) return;
      const frames = presented - first;
      if (frames > 0) {
        turns.sort((a, b) => a - b);
        const at = (part: number) => (turns[Math.floor(turns.length * part)] ?? 0).toFixed(1);
        console.log(
          `[linux-desktop] ${((frames * 1000) / (now - since)).toFixed(0)} frames/s, ` +
            `turns ${at(0.5)} ms (median), ${at(0.95)} ms (95%), ${at(0.999)} ms (most)`,
        );
      }
      since = now;
      first = presented;
      turns = [];
    },
  };
}

/** Runs one desktop session on the display. */
export async function presentLinuxSurface(options: LinuxSurfaceOptions): Promise<void> {
  const { native } = options;
  const fonts = await loadCoreFontAssets(options.readAsset);
  const text = new SkiaText(native.kit, fonts);
  const scheduler = new ManualUiScheduler();
  const keyboard = new UiKeyboard();
  const assets = assetService(options.readAsset);
  const app = native.createApp();
  const peer = app.createWindow({ ...options.size, resizable: true });
  let picture: Omit<DrawnPointer, "x" | "y"> | null = null;
  const cursor = createAppCursor(
    {
      setCursor(value) {
        const shown = app.setCursor(value);
        picture = value.type === "image" ? value : null;
        return shown;
      },
    },
    skiaCursorDecoder(native.kit),
  );
  const frameListeners = new Set<(picture: Surface, changed: OutputDamage) => void>();
  const artwork = await loadNativeCursorArtwork(
    native.kit,
    async (file) =>
      new Uint8Array(await options.readAsset(`img/cursors/pixelarticons/svg-cursor/${file}`)),
  );
  const wake = createLoopWake();
  const releases: Array<() => void> = [scheduler.onSchedule(wake.wake)];
  let status = peer.poll();
  const preferences = createAppearancePreferences(storageHost(), app.status());
  const scheme = () => (preferences.read().colorScheme === "dark" ? "dark" : "light");
  const workerSurfaces = options.workerSurfaces(app, peer);
  const seen = createSeen({
    inTheDark: () => options.drawsInTheDark?.() ?? false,
    changed: wake.wake,
  });
  const onScreens = createShown({ ownScreens: options.ownScreens ?? false });
  // A frame the display refused is drawn again once it can take one.
  let unshown = false;
  const takeUnshown = () => {
    const was = unshown;
    unshown = false;
    return was;
  };
  const host = await createSkiaDesktopEnvironment({
    kit: native.kit,
    pictureContext: native.kit,
    effects: native.effects,
    workerSurfaces,
    audioMedia: createAudioMedia,
    videoMedia: boundVideoMedia(native.kit),
    layout: options.layout,
    editingHost: {
      keyboardPlatform: "other",
      readClipboard: () => options.clipboard.readText(),
      writeClipboard: (value) => options.clipboard.writeText(value),
      textInput: (rect, active, textEntry) => {
        peer.textInput(rect, active, textEntry);
      },
    },
    text: { ownership: "supplied", value: text },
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
        assets,
        scheduler,
        keyboard: { push: keyboard.push, pushRoute: keyboard.pushRoute },
        fonts: {
          ready: (roles) =>
            promiseFrom(() => {
              requireNativeFontRoles<string>(fonts, roles);
            }),
        },
      },
    },
    postDraw({ frame, changed }) {
      for (const listener of Array.from(frameListeners)) listener(frame.surface, changed);
    },
    presentation: {
      geometry: status.geometry,
      acquireFrame(geometry) {
        const now = peer.poll();
        if (!seen.canDraw(now)) {
          unshown = true;
          return null;
        }
        let frame;
        try {
          frame = peer.acquireFrame(geometry);
        } catch (error) {
          if (error instanceof NativeSkiaGeometryChanged) return null;
          if (error instanceof NativeSkiaDeviceLost)
            throw new Error("The GPU was lost", { cause: error });
          throw error;
        }
        return {
          surface: frame.surface,
          bufferAge: frame.bufferAge,
          present(damage) {
            try {
              // In the dark it is only for those who hear of each frame. (A
              // screen that is on again begins with a whole one.)
              unshown = !frame.present(damage) && !seen.isInTheDark(now);
            } catch (error) {
              if (!(error instanceof NativeSkiaGeometryChanged)) throw error;
              unshown = true;
            }
          },
          release() {
            frame.release();
          },
        };
      },
    },
  });
  let previousTime = performance.now();
  const advance = () => {
    const now = performance.now();
    scheduler.advance(Math.min(250, Math.max(0, now - previousTime)));
    previousTime = now;
  };
  // While the session starts or ends no turn runs, and a ticker keeps time.
  let ticker: ReturnType<typeof setInterval> | null = setInterval(advance, 8);
  const stopTicker = () => {
    if (ticker) clearInterval(ticker);
    ticker = null;
  };
  const geometryListeners = new Set<() => void>();
  const suspendListeners = new Set<() => void>();
  const awaitingFrame = new Set<{ after: number; done: () => void }>();
  const externalDrop = createExternalFileDrop({
    mimeOf: (path) => mimeForName(path.slice(path.lastIndexOf("/") + 1)),
    over: (x, y) => host.renderer.externalFileOver(x, y),
    accept: (x, y) => host.renderer.acceptExternalFileDrop(x, y),
    paths: (paths, x, y, own) => host.renderer.dropPaths(paths, x, y, !own),
    cancel: () => {
      host.renderer.cancelExternalFileDrag();
    },
    onError: (error) => {
      console.error("[linux-desktop] dropped files:", error);
      notify(
        `Couldn’t read what you dropped: ${error instanceof Error ? error.message : String(error)}`,
      );
    },
  });
  releases.push(() => {
    void externalDrop.dispose();
  });
  /** `visitor`: somebody at another computer moved it last. */
  const pointer = { x: 0, y: 0, known: false, stale: false, visitor: false };
  let session: LinuxSurfaceSession | null = null;
  let loopWait: ReturnType<NativeSkiaApp["installLoopWait"]> | null = null;
  try {
    session = await options.startSession({
      environment: host.environment,
      desktop: host,
      peer,
      preferences,
      geometry: () => status.geometry,
      revision: () => status.revision,
      onGeometry(listener) {
        geometryListeners.add(listener);
        return () => {
          geometryListeners.delete(listener);
        };
      },
      isLit: () => !status.hidden,
      shownSince: () => onScreens.since(),
      onShownChange: (listener) => onScreens.onChange(listener),
      isSeen: () => seen.isSeen(status),
      watch: () => seen.watch(),
      shown() {
        // Those on their way were drawn before now.
        const after = status.presentedFrame + status.inFlight;
        return new Promise((resolve) => {
          const waiting = {
            after,
            done: () => {
              clearTimeout(limit);
              awaitingFrame.delete(waiting);
              resolve();
            },
          };
          const limit = setTimeout(waiting.done, 1000);
          awaitingFrame.add(waiting);
        });
      },
      onFrame(listener) {
        frameListeners.add(listener);
        return () => {
          frameListeners.delete(listener);
        };
      },
      drawFrame() {
        unshown = true;
        wake.wake();
      },
      pointer: () => (picture && pointer.known ? { ...picture, x: pointer.x, y: pointer.y } : null),
      drop(paths, at, own) {
        externalDrop.event(13, at.x, at.y, "");
        for (const path of paths) externalDrop.event(15, at.x, at.y, path);
        externalDrop.event(16, at.x, at.y, "", own ? 1 : 0);
      },
      wake: wake.wake,
      onSuspend(callback) {
        suspendListeners.add(callback);
        return () => {
          suspendListeners.delete(callback);
        };
      },
    });
    const { signal } = session;
    const running = session;
    host.renderer.dragPaths = (paths, x, y) => running.dragPaths(paths, x, y);
    const router = new DesktopInputRouter(
      host.inputRoots,
      running.windows,
      skiaKeyboardIngress(host, keyboard),
    );
    releases.push(() => {
      router.dispose();
    });
    let focused = status.focused;
    /** The keyboard was another session's: what had it here has it again. */
    let giveFocusBack = () => {};
    const input = createSurfaceInput({
      // What a finger does is a press, a move and a release to the programs
      // too, once the gesture is one.
      router: {
        pointer(sample, admission) {
          let taken = false;
          const route = () => {
            taken = router.pointer(sample, admission);
          };
          if (sample.pointerType !== "touch") route();
          else if (sample.type === "down") running.press(route);
          else if (sample.type === "up") running.release({ x: sample.x, y: sample.y }, route);
          else {
            running.moved({ x: sample.x, y: sample.y });
            route();
          }
          return taken;
        },
        wheel: (sample, admission) => router.wheel(sample, admission),
        key: (sample, admission) => router.key(sample, admission),
        admitsText: () => router.admitsText(),
        cancelPointer: (id) => {
          router.cancelPointer(id);
        },
      },
      admission: { current: () => !signal.aborted },
      clock: {
        now: () => performance.now(),
        frame: (callback) => scheduler.frame(callback),
        delay: (milliseconds, callback) => scheduler.delay(milliseconds, callback),
      },
      reducedMotion: () => preferences.read().reducedMotion,
      // The session has told the desktop's observers already, and kept back
      // what they took (`take`): they hear what goes to a program too, which
      // never comes here.
      observe() {},
      shielded: () => false,
      editing: () => host.renderer.editingTarget(),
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
        if (value) giveFocusBack();
        else {
          peer.textInput(null);
          giveFocusBack = router.blur();
        }
      },
    });
    const reader = createReader({
      desktop: {
        roots: (may) => skiaAccessibleDesktop(host, may),
        revision: (may) => skiaAccessibleDesktopRevision(host, may),
        frame: (root, widget) => skiaAccessibleFrame(host, root, widget),
        action(root, widget, action) {
          skiaAccessibleAction(host, root, widget, action);
        },
      },
      editor: host.renderer,
      window: peer,
      readable: () => running.readable(),
    });
    releases.push(() => {
      reader.dispose();
    });
    const reaches = createSentInput({
      rootAt: (x, y) => router.rootAt(x, y),
      keyboardRoot() {
        const lead = running.windows.inputLead();
        return lead && windowSystem(running.windows.inputWindow(lead)).frameId();
      },
      asks: (root) => running.asksPermission(root),
      takeAway: (root) => running.takeQuestionAway(root),
    });
    /** `sign` is what a visitor's key types on their keyboard. */
    const dispatch = (event: SentEvent, sign = "") => {
      const value = (index: number) =>
        requiredValue(event.values[index], `native event slot ${String(index)}`);
      const kind = value(0);
      if (kind >= 2 && kind <= 5) {
        pointer.x = value(2);
        pointer.y = value(3);
        pointer.known = true;
        pointer.stale = true;
      }
      if (reader.isLate(event) || running.take(event)) return;
      if (reader.take(event)) return;
      const route = () => {
        input.dispatch(event);
      };
      if (kind === 2) running.moved(pointer, { x: value(6), y: value(7) });
      if (kind === 3) running.press(route);
      else if (kind === 4) running.release({ x: pointer.x, y: pointer.y }, route);
      else if (kind === 6 || kind === 7)
        running.key(
          {
            evdev: value(13),
            down: kind === 6,
            repeat: value(9) !== 0,
            time: value(1),
            sign,
          },
          route,
        );
      else route();
    };
    releases.push(
      preferences.subscribe(() => {
        pointer.stale = true;
      }),
    );
    let failure: { error: unknown } | null = null;
    running.start().catch((error: unknown) => {
      failure = { error };
      wake.wake();
    });
    const started = () => {
      const failed = failure as { error: unknown } | null;
      if (failed && !signal.aborted) throw failed.error;
    };
    signal.addEventListener("abort", wake.wake, { once: true });
    // The input and the clients each wake the sleeping loop.
    loopWait = app.installLoopWait(wake.wake);
    const wait = loopWait;
    const period = createDisplayPeriod(() => peer.displayBounds().refreshRate ?? null);
    let shown = -1;
    let due = performance.now();
    const meter = process.env["YORE_FRAME_DEBUG"] ? frameMeter() : null;
    const parts = turnMeterOf(process.env["YORE_TURN_DEBUG"]);
    stopTicker();
    while (!signal.aborted) {
      started();
      let busy = false;
      parts?.begin(due);
      const next = peer.poll();
      preferences.updateOs(app.status());
      const changed = next.revision !== status.revision;
      status = next;
      onScreens.look(status);
      if (changed) {
        busy = true;
        // The picture starts over, at the same size too: the seat came back,
        // or a screen was turned on.
        unshown = true;
        router.recoverGeometry(() => {
          host.updateGeometry(status.geometry);
        });
        for (const listener of geometryListeners) listener();
      }
      parts?.mark("devices");
      // Before the window's events: reading them has the next arrival wake
      // the loop, from a client too.
      running.pump();
      parts?.mark("programs");
      const editing = focused ? host.renderer.editingTarget() : null;
      peer.textInput(
        editing?.caret ?? null,
        editing !== null || running.typing(),
        editing?.textEntry,
      );
      reader.begin();
      for (const { from, event } of bothInputs(app.events(), running.visitor)) {
        busy = true;
        if (from === "visitor") {
          // What fails is their visit, not the desktop.
          try {
            if (!reaches(event)) continue;
            if (event && isComposed(event) && !host.renderer.editingTarget())
              running.write(event.text);
            else if (event) {
              const [kind = 0, , x = 0, y = 0] = event.values;
              if (kind >= MOTION && kind <= WHEEL) {
                pointer.visitor = true;
                running.placePointer(x, y);
              }
              dispatch(event, event.text);
            } else {
              running.letGo();
              input.cancel();
            }
          } catch (error) {
            console.error("[linux-desktop] a visitor's input:", error);
            running.visitor.end();
          }
          continue;
        }
        if (event.values[0] === 1 || event.values[0] === 37) {
          // The session it is nested in closed its window.
          for (const listener of suspendListeners) listener();
          return;
        }
        // Nested, it is a window that waits for a frame of its own.
        if (event.values[0] === 40) {
          unshown = true;
          continue;
        }
        const [kind = 0] = event.values;
        // Its last frame was shown: this turn draws the next.
        if (kind === 42) continue;
        if (kind >= MOTION && kind <= WHEEL) pointer.visitor = false;
        dispatch(event);
      }
      if (pointer.visitor && !running.visitor.active()) {
        pointer.visitor = false;
        pointer.stale = true;
      }
      // Before it draws, which may take a while.
      if (busy) running.flush();
      parts?.mark("input");
      const before = performance.now();
      // With the screens another session's, or off and nobody looking, it waits.
      if (seen.canDraw(status) && takeUnshown()) host.drawNow();
      parts?.mark("drawing");
      advance();
      parts?.mark("the desktop's own work");
      meter?.turn(performance.now() - before, status.presentedFrame);
      // What was shown lets clients draw again, and may put another cursor
      // under a pointer that has not moved.
      if (status.presentedFrame !== shown) {
        shown = status.presentedFrame;
        for (const waiting of awaitingFrame) if (shown > waiting.after) waiting.done();
        pointer.stale = true;
      }
      if (pointer.known && pointer.stale) {
        pointer.stale = false;
        const shape = running.dragging()
          ? "grabbing"
          : (skiaPointerCursorAt(host, pointer.x, pointer.y) ?? "default");
        // The arrow says that something is starting.
        const starting = shape === "default" && appsLaunching.get().length > 0;
        const waiting = starting ? nativeCursorArtwork(artwork, "wait", scheme()) : null;
        cursor.apply(
          waiting ??
            (typeof shape === "string" && shape !== "none"
              ? (nativeCursorArtwork(artwork, shape, scheme()) ?? shape)
              : shape),
          pointer.visitor ? VISITOR_COLOR : undefined,
        );
      }
      parts?.mark("the pointer's picture");
      reader.update(focused);
      // Answers written this turn go out before the loop sleeps.
      running.pump();
      parts?.mark("programs");
      options.turned?.(status.hidden ? seen.isSeen(status) : onScreens.since() !== null);
      parts?.mark("the desktop's own work");
      parts?.end();
      const now = performance.now();
      const nextDueMs = scheduler.nextDue();
      busy ||=
        nextDueMs === 0 ||
        (unshown && (seen.isInTheDark(status) || (!status.hidden && !status.unseen)));
      if (busy) {
        due = nextTurnDue({ busy, due, now, periodMs: period(), nextDueMs });
        const delay = Math.max(0, due - now);
        await new Promise<void>((done) => {
          if (turnWait(delay, true) === "timer") setTimeout(done, delay);
          else setImmediate(done);
        });
        continue;
      }
      let woken = false;
      await waitWhileIdle({
        sleep: async (ms) => {
          const before = performance.now();
          await wake.sleep(ms);
          woken = performance.now() - before < ms;
        },
        check: () => woken || scheduler.nextDue() === 0 || app.pending() > 0,
        nextDueMs: () => scheduler.nextDue(),
        closed: () => signal.aborted,
        now: () => performance.now(),
        checkMs: wait.stats().installed ? IDLE_TURN_MS : 8,
      });
      due = performance.now();
    }
    started();
  } catch (error) {
    // Now, in case what follows never ends.
    console.error("[linux-desktop] the desktop stopped:", error);
    throw error;
  } finally {
    loopWait?.close();
    ticker ??= setInterval(advance, 8);
    try {
      for (const listener of suspendListeners) listener();
      for (const release of releases.splice(0).reverse()) release();
    } finally {
      try {
        await session?.dispose();
      } finally {
        stopTicker();
        host.dispose();
        workerSurfaces.dispose();
        preferences.dispose();
        peer.dispose();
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
