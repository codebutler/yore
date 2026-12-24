import { richCssColor } from "../../renderer/rich-css-color.ts";
import {
  packTextEntry,
  PROSE_TEXT_ENTRY,
  type TextEntryTraits,
} from "../../renderer/text-entry.ts";
import type { FileDragEntry } from "../../renderer/file-transfer-contract.ts";
import type { SkiaEffectMeshBackend } from "../../renderer/skia-effect-mesh.ts";
import { ParagraphLayoutQueue } from "../../renderer/paragraph-layout-queue.ts";
import { isAcquireGeometryFailure, isPresentGeometryFailure } from "./geometry-failure.ts";
import { currentSkiaFrameStart, noteSkiaGpuTime } from "../../renderer/skia-performance.ts";
// All owners share the native library's four outstanding paragraph-job slots.
const paragraphLayouts = new ParagraphLayoutQueue(4);
import type * as API from "../../renderer/skia-api.ts";
import type {
  SkiaDesktopGeometry,
  SkiaDesktopAcquiredFrame,
} from "../../renderer/skia-frame-contract.ts";
import { FULL_DAMAGE, type OutputDamage } from "../../renderer/output-damage.ts";
import type { NativeSymbols } from "./abi.ts";

/** Runtime-owned callbacks stay alive until the native window unregisters
 * them. The object layer owns that registration and release order. */
export interface NativeSkiaCallback {
  register(host: number): number;
  close(): void;
}
export interface NativeSkiaWorkerImport {
  readonly symbols: { ys_worker_surface_import(host: number, surface: number): number };
  close(): void;
}

/** The existing C ABI plus the runtime operations it cannot express as
 * ordinary scalar/buffer calls. This private boundary has no Bun imports. */
export type NativeSkiaOutput = (a: number, b: number, c: number, d: number) => void;

export interface NativeSkiaBindings {
  readonly symbols: Omit<
    NativeSymbols,
    "ys_host_accessibility_frames" | "ys_host_text_geometry" | "ys_loop_install"
  >;
  openWorkerSurface(): NativeSkiaWorkerImport;
  frameCallback(
    call: (root: number, widget: number, output: NativeSkiaOutput) => number,
  ): NativeSkiaCallback;
  geometryCallback(
    call: (
      kind: number,
      token: number,
      revision: number,
      start: number,
      end: number,
      output: NativeSkiaOutput,
    ) => number,
  ): NativeSkiaCallback;
  clearFrameCallback(host: number): number;
  clearGeometryCallback(host: number): number;
  /** The idle wait's wake (`ys_loop_install`): `call` runs where JavaScript
   *  may, after a wait that ended for input. Absent from a runtime that
   *  cannot hand native code a callback (ScriptC, for now). */
  loopWake?(call: () => void): NativeSkiaLoopWake;
}

/** A wake callback the native idle wait holds (`NativeSkiaBindings.loopWake`). */
export interface NativeSkiaLoopWake {
  /** `ys_loop_install` with this callback: 1, or 0 with the error set. */
  install(): number;
  close(): void;
}

function requiredNumberAt(
  values: Float32Array | Float64Array | Uint8Array | Uint32Array | Int32Array,
  index: number,
  label: string,
): number {
  const value = values[index];
  if (value === undefined) throw new RangeError(`${label} index ${String(index)} is out of range`);
  return value;
}
type Float4 = [number, number, number, number];
function floats4(values: API.InputColor): Float4 {
  const result = floats(values, 4);
  return [
    requiredNumberAt(result, 0, "Skia color"),
    requiredNumberAt(result, 1, "Skia color"),
    requiredNumberAt(result, 2, "Skia color"),
    requiredNumberAt(result, 3, "Skia color"),
  ];
}

const identity = Float32Array.of(1, 0, 0, 0, 1, 0, 0, 0, 1);
const empty = new Uint8Array();
const emptyFloats = new Float32Array();
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const enumeration = (value: number): API.SkiaEnum => Object.freeze({ value });
function floats(values: Float32Array | number[], length?: number): Float32Array {
  if (length !== undefined && values.length !== length)
    throw new Error("Invalid Skia value length");
  const result = values instanceof Float32Array ? values : Float32Array.from(values);
  if (!result.every(Number.isFinite)) throw new Error("Nonfinite Skia value");
  return result;
}
function byteView(bytes: unknown): Uint8Array {
  if (bytes instanceof ArrayBuffer) return new Uint8Array(bytes);
  if (bytes instanceof Uint8Array)
    return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes instanceof Uint8ClampedArray)
    return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (Array.isArray(bytes)) {
    const result = new Uint8Array(bytes.length);
    for (let index = 0; index < bytes.length; index++) {
      const value: unknown = bytes[index];
      // Sparse number arrays keep Uint8Array.from's zero-filled holes.
      if (value === undefined) continue;
      if (typeof value !== "number") throw new TypeError("Invalid Skia byte value");
      result[index] = value;
    }
    return result;
  }
  throw new TypeError("Invalid Skia byte source");
}
function colors(values: API.InputFlexibleColorArray): Float32Array {
  if (values instanceof Float32Array) return floats(values);
  if (values instanceof Uint32Array)
    return Float32Array.from(
      Array.from(values).flatMap((c) => [
        ((c >>> 16) & 255) / 255,
        ((c >>> 8) & 255) / 255,
        (c & 255) / 255,
        (c >>> 24) / 255,
      ]),
    );
  return Float32Array.from(
    values.flatMap((color) => {
      const components: number[] = [];
      for (const component of color) components.push(component);
      return components;
    }),
  );
}
function familyBytes(names: string[] = []): Uint8Array {
  if (names.some((name) => name.includes("\0"))) throw new Error("Font family contains NUL");
  return encoder.encode(names.map((name) => name + "\0").join(""));
}
export interface NativeSkiaStatus {
  geometry: SkiaDesktopGeometry;
  revision: number;
  submitted: number;
  completed: number;
  inFlight: number;
  presentedAt: number;
  presentedFrame: number;
  nativeNow: number;
  dark: boolean;
  reducedMotion: boolean;
  hidden: boolean;
  /** The last frame has not been shown yet, and the next waits for that: event
   *  42 says when. */
  unseen?: boolean;
  focused: boolean;
  /** Commit to GPUEndTime of the last completed present command buffer, ms.
   * Includes Skia's queued work and present pacing: a latency, not a cost. */
  gpuLatencyMs?: number;
  /** The last measured frame's GPU window, ms (`NativeGpuFrameTiming.frameMs`);
   * 0 before any frame was measured, and always 0 unless the host was made
   * with `YORE_SKIA_GPU_TIME=1` (the native GPU-time instrument is opt-in). */
  gpuFrameMs?: number;
  /** The last measured frame's GPU busy time (`NativeGpuFrameTiming.busyMs`). */
  gpuBusyMs?: number;
  /** The last measured frame's idle gap (`NativeGpuFrameTiming.idleGapMs`). */
  gpuIdleGapMs?: number;
  /** Frames measured since the window opened. */
  gpuTimedFrames?: number;
  /** Every frame measured since the previous poll, oldest first. */
  gpuFrames?: readonly NativeGpuFrameTiming[];
  /** Frames draw into the host's persistent output texture (buffer age 1
   * after its first frame), not straight into the drawable (age 0). */
  outputTexture?: boolean;
  /** Presents the output texture skipped for want of a drawable. */
  skippedPresents?: number;
  /** The layer's `displaySyncEnabled`: always true, so every present waits
   *  for the display's refresh and no frame tears (metal.mm checks it at
   *  each present). */
  displaySync?: boolean;
  /** Presents Metal reported with `presentedTime` 0: drawables that never
   *  reached the screen (the session locked, the display asleep, the
   *  window occluded). Completion still counts them. */
  droppedPresents?: number;
}
/** One presented frame's GPU time, from Metal command-buffer timestamps
 * (metal.mm `GpuAttribution::measure`). All in ms. GPU-timeline stamps
 * include time the GPU spent on other processes' work while a buffer ran,
 * so busy is an upper bound on this frame's own work. */
export interface NativeGpuFrameTiming {
  /** The acquired frame's id (`NativeSkiaAcquiredFrame.id`). */
  readonly frame: number;
  /** The frame's window: from the earlier of the marker's GPUStartTime
   * (committed at acquire) and its first Skia buffer's to its present's
   * GPUEndTime, clipped to start no sooner than the previous measured frame's
   * last GPU end. Includes GPU idle while the CPU composed. */
  readonly frameMs: number;
  /** Union of the GPU spans of the frame's Skia buffers (those created since
   * the previous measured present's commit and before its own) and its
   * present buffer, each clipped to start no sooner than the window, plus
   * what any late span (`lateSpans`) adds. Late spans are not clipped (their
   * time ran before an earlier frame's present, where it was not counted), so
   * busyMs exceeds frameMs only when lateSpans > 0, by at most their length.
   * Idle between buffers excluded. */
  readonly busyMs: number;
  /** frameMs less the in-window part of busyMs: the GPU waiting on the CPU. */
  readonly idleGapMs: number;
  /** Present GPUEndTime less the later of the window's start and the CPU time
   * after Skia's final submit: GPU work not hidden behind CPU work. */
  readonly tailMs: number;
  /** The frame's own Skia command buffers. */
  readonly buffers: number;
  /** Spans counted here that belonged to an earlier frame but completed after
   * that frame was measured (their handler ran late). */
  readonly lateSpans: number;
}
const gpuTimingRow = (r: Float64Array): NativeGpuFrameTiming => ({
  frame: requiredNumberAt(r, 0, "GPU timing row"),
  frameMs: requiredNumberAt(r, 1, "GPU timing row"),
  busyMs: requiredNumberAt(r, 2, "GPU timing row"),
  idleGapMs: requiredNumberAt(r, 3, "GPU timing row"),
  tailMs: requiredNumberAt(r, 4, "GPU timing row"),
  buffers: requiredNumberAt(r, 5, "GPU timing row"),
  lateSpans: requiredNumberAt(r, 6, "GPU timing row"),
});
export interface NativeSkiaEvent {
  readonly values: Float64Array;
  readonly text: string;
}
export interface NativeSkiaAcquiredFrame extends SkiaDesktopAcquiredFrame {
  readonly id: number;
  /** The surface outlives the frame: it is the window's output texture
   *  (metal.mm MetalHost::outputMode), which keeps what was drawn on it
   *  until the window's geometry changes. False on the direct path, whose
   *  surface is the drawable and is gone once the frame is released. */
  readonly retained: boolean;
  /** Shows the frame (`damage` defaults to all of it). False when the host
   * had no drawable to show it in: the surface keeps the frame, and the next
   * present shows it, so a caller with nothing new to draw should present
   * again (a full `drawNow`). */
  present(damage?: OutputDamage): boolean;
}
export interface NativeTextAccessibility {
  readonly lines: readonly (readonly [number, number])[] | null;
  readonly selections: readonly (readonly [number, number])[];
  readonly multiline: boolean;
  readonly token: number;
  readonly revision: number;
  readonly label: string;
  readonly text: string;
  readonly anchor: number;
  readonly focus: number;
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly readOnly: boolean;
  readonly protected: boolean;
  readonly composing: boolean;
}
/** The OS resized the target while a frame was being acquired or painted.
 * The receipt must still be released; callers may retry with fresh geometry. */
export class NativeSkiaGeometryChanged extends Error {}
/** The GPU device was lost (the host's Skia context is abandoned): no frame
 * can be acquired or presented again in this window. Callers treat frames as
 * unavailable; the receipt of a frame already out must still be released. */
export class NativeSkiaDeviceLost extends Error {}
// metal.mm's `require(…, "GPU context lost")` in ys_frame_acquire and
// ys_frame_present, word for word.
const DEVICE_LOST = "GPU context lost";
const isDeviceLost = (error: unknown): error is Error =>
  error instanceof Error && error.message === DEVICE_LOST;

/** Test-only presentation faults and readback (metal.mm `ys_host_test`). A
 * window has them only when made with failure stage 5; never otherwise. */
export interface NativeMetalTestHooks {
  /** The next present finds no drawable, as an occluded window's would. */
  dropNextDrawable(): void;
  /** The next acquire fails after making its output handle. */
  failNextAcquire(): void;
  /** Abandons the host's Skia context, as a lost GPU device does. */
  abandonContext(): void;
  /** RGBA of (x, y) in the last drawable a present copied into, once its
   * present buffer has completed. Throws when nothing was presented. */
  drawablePixel(x: number, y: number): number[];
  /** What the window's hit test answers SDL at (x, y), window points. */
  hitTest(x: number, y: number): NativeHitRegionKind;
  /** The resize hold (metal.mm `MetalApp::holdResize`): whether this window
   *  waits in it for its new-size frame, and whether any hold is open. */
  resizeHold(): { waiting: boolean; open: boolean };
  /** Spins the main run loop in AppKit's event-tracking mode for `ms`, as a
   *  nested tracking loop (a live resize, an open menu) does: no SDL pump,
   *  no JavaScript in between. */
  runTrackingLoop(ms: number): void;
  /** Queues a native event for this window at once (an accessibility press
   *  on no widget), as a run-loop callback such as VoiceOver's does. */
  queueNativeEvent(): void;
  /** Queues the same event from a one-shot timer `ms` (0 to 5000) from now
   *  in the main run loop: it fires inside whatever runs the loop then. */
  queueNativeEventAfter(ms: number): void;
  /** Asks the window's first accessibility element for its frame from a
   *  one-shot main run-loop timer `ms` (0 to 5000) from now, as VoiceOver's
   *  query would arrive. */
  queryAccessibilityFrameAfter(ms: number): void;
  /** That query's answer (screen points: x, y, width, height), or null
   *  before it ran or when the window had no element. */
  accessibilityFrameAnswer(): readonly number[] | null;
  /** Makes the window's screen read as `hz` at its fastest (0: the
   *  screen's own), as moving it to a screen of that rate would. */
  screenRate(hz: number): void;
  /** Its display link's preferred maximum rate (Hz; 0 with no link). */
  linkRate(): number;
}
/** A resizing edge or corner of a window. */
export type NativeResizeEdge =
  | "top-left"
  | "top"
  | "top-right"
  | "right"
  | "bottom-right"
  | "bottom"
  | "bottom-left"
  | "left";
export type NativeHitRegionKind = "normal" | "drag" | NativeResizeEdge;
/** One hit region, window points (`NativeSkiaWindow.setHitRegions`). */
export interface NativeHitRegion {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly kind: NativeHitRegionKind;
}
export interface NativeScreenRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}
// SDL_HitTestResult order.
/** `ys_window_frame_rate`'s levels, by index. */
const FRAME_RATES: readonly NativeFrameRate[] = ["paused", "running"];

const HIT_REGION_KINDS: readonly NativeHitRegionKind[] = [
  "normal",
  "drag",
  "top-left",
  "top",
  "top-right",
  "right",
  "bottom-right",
  "bottom",
  "bottom-left",
  "left",
];

/** How an app window is made (`NativeSkiaApp.createWindow`). A `menu` or
 *  `tooltip` is a popup child of `parent` at `offset` in its points; any other
 *  window with a `parent` stays above it. */
export interface NativeSkiaWindowOptions {
  readonly width: number;
  readonly height: number;
  readonly borderless?: boolean;
  readonly resizable?: boolean;
  readonly kind?: "normal" | "utility" | "menu" | "tooltip";
  /** False: a menu that takes the pointer and leaves the keyboard where it
   *  is. */
  readonly takesKeyboard?: boolean;
  readonly parent?: NativeSkiaWindow;
  readonly offset?: { readonly x: number; readonly y: number };
  readonly hidden?: boolean;
  /** Its alpha is kept: what is behind it shows where it draws nothing
   *  (Linux only). */
  readonly seeThrough?: boolean;
}
/** An app event and the window it belongs to (null: app-wide, such as quit
 *  or a gamepad). */
export interface NativeSkiaAppEvent extends NativeSkiaEvent {
  readonly window: NativeSkiaWindow | null;
}
/** One native app with many windows (metal.mm MetalApp). */
export interface NativeSkiaApp {
  createWindow(options: NativeSkiaWindowOptions): NativeSkiaWindow;
  /** Every queued event of every window, in arrival order. */
  events(): NativeSkiaAppEvent[];
  /** The system's appearance and whether this app is frontmost. */
  status(): { dark: boolean; reducedMotion: boolean; active: boolean };
  /** Takes the system's input into the app's queue and answers how many
   *  events wait for `events` (cheaper than `status`: a run loop with
   *  nothing to do asks this between turns). */
  pending(): number;
  /** The display's newest vsyncs, oldest first, from a passive display link
   *  that wakes nothing (ms, on the `CACurrentMediaTime` clock: `vsync` is
   *  the refresh it ticked for, `target` the one a frame drawn now would be
   *  shown at). The first call starts the link and answers none. `newest`
   *  limits the answer to that many (at most 512). */
  vsyncs(newest?: number): readonly NativeVsync[];
  /** The frames presented since the last call (any window's), oldest first,
   *  recorded only while the vsync link runs (after a first `vsyncs`). */
  presents(): readonly NativePresent[];
  /** The native media clock (ms, `CACurrentMediaTime`), the vsyncs' and
   *  presents' clock. */
  mediaNow(): number;
  /** Makes the main thread's idle wait the native one
   *  (`YORE_NATIVE_LOOP=appkit`): the runtime sleeps in AppKit's run loop,
   *  and `wake` runs when input arrives while it sleeps, or a window's
   *  display link ticks (`NativeSkiaWindow.frameRate`). Throws, saying why,
   *  when the runtime has no idle-wait hook (a stock Bun). */
  installLoopWait(wake: () => void): NativeLoopWait;
  /** The newest tick of the windows' display links (`frameRate`). */
  frame(): NativeFrameTick;
  /** Shows `cursor` over whichever of the app's windows the pointer is in
   *  (one cursor per process, SDL's); true once SDL shows it. */
  setCursor(cursor: NativeCursor): boolean;
  /** Answers the terminate requests waiting now (app event 37: the Dock's
   *  Quit, a logout): `allow` lets the quit go on, false cancels it (a
   *  logout stops). How many were waiting. */
  replyTerminate(allow: boolean): number;
  /** Makes the macOS menu bar the description's (JSON:
   *  `sdk/platform/native/macos/menu-bar.ts`). Choosing an item queues app
   *  event 38 with its command id as the text; a key-down the menu bar takes
   *  (a key equivalent) is not also queued as a window's key. */
  setMenu(description: string): void;
  /** Test-only; see NativeAppMenuTestHooks. Absent unless the app was made
   *  with failure stage 5. */
  readonly menuTestHooks?: NativeAppMenuTestHooks;
  /** Destroys its windows, then the app. */
  dispose(): void;
}

/** The native idle wait, once installed (`NativeSkiaApp.installLoopWait`). */
export interface NativeLoopWait {
  /** The wait's counters since the process started. */
  stats(): NativeLoopStats;
  /** Gives the idle wait back to the runtime. */
  close(): void;
}

/** The native idle wait's counters (`ys_loop_stats`). */
export interface NativeLoopStats {
  readonly waits: number;
  /** Ended because the runtime's own descriptor was readable. */
  readonly descriptor: number;
  readonly timeout: number;
  /** Ended for input: these are the waits that woke JavaScript. */
  readonly input: number;
  /** Wakes with no reason to return (an AppKit timer, a commit). */
  readonly sleptThrough: number;
  readonly asleepMs: number;
  /** Calls into JavaScript the guard refused inside the wait. */
  readonly refused: number;
  /** Of `input`: ended before sleeping, the input already queued. */
  readonly pending: number;
  /** Whether the runtime's idle wait is still the native one: false once a
   *  wait failed and gave it back (the runtime then waits in its own kqueue,
   *  so the loop must poll again). */
  readonly installed: boolean;
  /** Display-link ticks received (every window's), and waits that ended
   *  for one. */
  readonly ticks: number;
  readonly tickWakes: number;
}

/** The newest display-link tick (`NativeSkiaApp.frame`). `generation` moves
 *  once per new vsync (ticks of several windows for one vsync are one);
 *  `vsync` is the refresh it ticked for and `target` the one a frame drawn
 *  now is shown at (ms, the media clock; 0 before the first tick). `held`:
 *  a window owes the frame of a held resize, and no tick comes until that
 *  frame is drawn. */
export interface NativeFrameTick {
  readonly generation: number;
  readonly vsync: number;
  readonly target: number;
  readonly held: boolean;
}

/** A window's own display-link tick and frame (`NativeSkiaWindow.frameTick`):
 *  the vsync its link last ticked for and the target a frame drawn now is
 *  shown at (ms, media clock; zeros before its first tick or with no link),
 *  when its newest frame was committed (ms; 0 before the first), whether
 *  it owes the OS the frame of a held resize, and its newest frame Metal
 *  reported shown. */
export interface NativeWindowFrame {
  readonly vsync: number;
  readonly target: number;
  readonly committed: number;
  readonly held: boolean;
  readonly shown: NativeShownFrame;
}

/** A window's newest frame Metal reported on screen: when it was
 *  committed, the vsync its display link had ticked for then (the vsync it
 *  was drawn for; 0 with no link), when it was shown, and when the shown
 *  frame before it was (ms, media clock; zeros before the first). */
export interface NativeShownFrame {
  readonly committed: number;
  readonly vsync: number;
  readonly at: number;
  readonly before: number;
}

/** Whether a window's display link runs (`NativeSkiaWindow.frameRate`),
 *  and then at the screen's fastest rate (ProMotion's 120 Hz). */
export type NativeFrameRate = "paused" | "running";

/** One vsync of the passive display link (`NativeSkiaApp.vsyncs`). */
export interface NativeVsync {
  readonly vsync: number;
  readonly target: number;
}

/** One presented frame (`NativeSkiaApp.presents`): when it was handed to
 *  the compositor, and when it reached the screen (0: never). */
export interface NativePresent {
  readonly committed: number;
  readonly shown: number;
}

/** A key press as the system delivers it (`NativeAppMenuTestHooks.press`). */
export interface NativeTestKeyPress {
  readonly window: NativeSkiaWindow;
  /** SDL's scancode and macOS's virtual key code of the key. */
  readonly scancode: number;
  readonly keyCode: number;
  /** The characters the key types, its modifiers aside. */
  readonly characters: string;
  readonly modifiers: readonly ("cmd" | "shift" | "alt" | "ctrl")[];
  /** SDL's key-down alone: no NSEvent, so the menu bar never sees it. */
  readonly sdlOnly?: boolean;
}

/** Test-only menu bar hooks (metal.mm `ys_app_menu_test`). */
export interface NativeAppMenuTestHooks {
  /** NSApp's main menu as JSON, AppKit's own items included. */
  snapshot(): string;
  /** Chooses the item at `path` (indices from the main menu down) as a click
   *  would; false when there is none or it is disabled. */
  choose(path: readonly number[]): boolean;
  /** SDL's key-down for `window`, then the key's NSEvent through NSApp,
   *  where the menu bar's key equivalents take it. */
  press(key: NativeTestKeyPress): void;
}

/** A pointer cursor the app shows: an SDL_SystemCursor, none, or straight
 *  RGBA pixels (at most 256 x 256) with the hotspot inside them. */
export type NativeCursor =
  | { readonly type: "system"; readonly id: number }
  | { readonly type: "hidden" }
  | {
      readonly type: "image";
      readonly rgba: Uint8Array;
      readonly width: number;
      readonly height: number;
      readonly hotX: number;
      readonly hotY: number;
    };
interface NativeAppMembership {
  adopt(handle: number, window: NativeSkiaWindow): void;
  forget(handle: number): void;
}

export interface NativeSkiaWindow {
  /** Test-only; see NativeMetalTestHooks. Absent on every ordinary window. */
  readonly testHooks?: NativeMetalTestHooks;
  /** ANGLE-enabled libraries only. Borrows a worker WebGL surface's newest
   *  published frame (GPU-synchronised), or null when nothing new arrived. */
  importWorkerSurface(surface: number): API.SkiaImage | null;
  textAccessibilityGeometry(
    query:
      | ((
          token: number,
          revision: number,
          start: number,
          end: number,
        ) => { left: number; top: number; width: number; height: number } | null)
      | null,
    hit?:
      | ((
          token: number,
          revision: number,
          x: number,
          y: number,
        ) => { start: number; end: number } | null)
      | null,
  ): void;
  poll(): NativeSkiaStatus;
  events(): NativeSkiaEvent[];
  acquireFrame(geometry: SkiaDesktopGeometry): NativeSkiaAcquiredFrame;
  resize(width: number, height: number): void;
  capture(value: boolean): void;
  relativeMouse(value: boolean): void;
  /** The OS window's number, content origin (screen points) and title. */
  windowInfo(): { id: number; left: number; top: number; title: string };
  /** Where SDL's hit test sends a press: a drag region moves the window, a
   *  resize edge resizes it; first match wins, normal elsewhere. */
  setHitRegions(regions: readonly NativeHitRegion[]): void;
  /** Runs or pauses the window's display link: each tick for a new vsync
   *  wakes the app's native idle wait (`NativeSkiaApp.frame`). False when
   *  the window can have no link (before macOS 14, or its OS window was
   *  already closed natively, as a parent's close takes its children). */
  frameRate(rate: NativeFrameRate): boolean;
  /** Its own link's newest tick and its newest commit: windows on screens
   *  out of phase, or at different rates, tick for vsyncs of their own, and
   *  each is drawn once per vsync of its own screen. */
  frameTick(): NativeWindowFrame;
  /** To the Dock. Window operations are asynchronous: `poll().hidden` and the
   *  app's events follow. */
  minimize(): void;
  maximize(): void;
  restore(): void;
  /** Over the whole of its screen, or back to the place and size it had. */
  fullScreen(on: boolean): void;
  /** To the front without activating the app. */
  raise(): void;
  show(): void;
  hide(): void;
  /** The key window of the active app. */
  focus(): void;
  /** The content area, screen points (top-left origin). */
  setRect(rect: NativeScreenRect): void;
  /** As `setRect`, with the frame changing over a moment, as the OS zooms a
   *  window: each step is a resize the window reports. A window nobody sees
   *  takes the rect at once. */
  animateRect(rect: NativeScreenRect): void;
  /** The name the Dock and the Window menu show. */
  setTitle(title: string): void;
  /** Keeps this window above `parent` and moving with it (null: none);
   *  `modal` blocks the parent's input and needs a parent. */
  setParent(parent: NativeSkiaWindow | null, modal: boolean): void;
  screenRect(): NativeScreenRect;
  /** The window's display, screen points, its scale, its highest
   *  refresh rate in Hz (absent when the host cannot tell), and the part of
   *  the window, in window points, that a notch, rounded corners or a home
   *  indicator leave alone (absent when the host cannot tell). */
  displayBounds(): {
    bounds: NativeScreenRect;
    usable: NativeScreenRect;
    scale: number;
    refreshRate?: number;
    safeArea?: NativeScreenRect;
  };
  /** Shows (or hides) the OS text input — on iOS, the on-screen keyboard —
   *  near `rect`. `textEntry` is how its keyboard treats what is typed
   *  (`text-entry.ts`); absent, prose. */
  textInput(
    rect: { left: number; top: number; width: number; height: number } | null,
    active?: boolean,
    textEntry?: TextEntryTraits,
  ): void;
  textInputActive(): boolean;
  textAccessibility(snapshot: NativeTextAccessibility | null): void;
  /** Publishes the desktop's accessibility tree (accessibility-tree.h), as
   *  the JSON the native bridge validates; "" clears it. */
  accessibilityTree(json: string): void;
  /** Whether anything reads that tree: 0 while nothing does, else a number
   *  that is another one each time a reader begins (it has seen none of it). */
  accessibilityWanted(): number;
  /** Answers the bridge's frame requests: where `widget` of `root` is, in
   *  the window's top-left coordinates, or null; null stops answering. */
  accessibilityTreeFrames(
    frame:
      | ((
          root: number,
          widget: number,
        ) => { left: number; top: number; width: number; height: number } | null)
      | null,
  ): void;
  readClipboardText(): string | null;
  writeClipboardText(text: string): boolean;
  /** The clipboard's HTML, or null when it holds none. */
  readClipboardImage(): Uint8Array | null;
  writeClipboardImage(png: Uint8Array): boolean;
  readClipboardHtml(): string | null;
  /** Offer one piece of content as both plain text and HTML. */
  writeClipboardRich(text: string, html: string): boolean;
  /** Copies a password: nobody is to keep it or to pass it on. */
  writeClipboardSecret(text: string): boolean;
  /** Takes that password off the clipboard, unless something else was copied
   *  since. */
  forgetClipboardSecret(): void;
  /** Whether what is on the clipboard, whoever copied it, is a password. */
  clipboardHoldsSecret(): boolean;
  exportFile(name: string, bytes: Uint8Array): boolean;
  exportFiles(files: readonly FileDragEntry[]): boolean;
  /** Drags files out of the window as they are, a `text/uri-list`; false
   *  where the system has no such drag, or no button is held. */
  dragFiles(list: string): boolean;
  fileExportPending(): boolean;
  /** Hand a finished PDF to the macOS print panel, shown as a sheet on this
   *  window; with `destination`, save the job to that file with no panel.
   *  Poll `printStatus` for the outcome. */
  printPdf(
    pdf: Uint8Array,
    options: { readonly title: string; readonly landscape: boolean; readonly destination?: string },
  ): void;
  /** `pending` while the panel shows, then `printed` or `cancelled`; throws
   *  the failure. */
  printStatus(): "pending" | "printed" | "cancelled";
  dispose(): void;
}

function timed<T>(
  diagnostic: ((operation: string, duration: number) => void) | undefined,
  operation: string,
  call: () => T,
): T {
  if (!diagnostic) return call();
  const begin = performance.now();
  try {
    return call();
  } finally {
    diagnostic(operation, performance.now() - begin);
  }
}

interface NativeOwnedCanvas extends API.SkiaCanvas {
  delete(): void;
}

interface NativeResourceOwner {
  readonly symbols: NativeSkiaBindings["symbols"];
  readonly resources: Set<NativeResource>;
  readonly diagnostic: ((operation: string, duration: number) => void) | undefined;
  disposed(): boolean;
  live(): void;
  status(value: number): number;
  allocated(value: number): number;
}

class NativeResource {
  readonly resourceKind: string = "Resource";
  #owner: NativeResourceOwner;
  #handle: number;
  constructor(owner: NativeResourceOwner, handle: number) {
    this.#owner = owner;
    if (owner.disposed()) {
      if (handle) owner.status(owner.symbols.ys_release(handle));
      throw new Error("Native Skia owner disposed");
    }
    this.#handle = owner.allocated(handle);
    owner.resources.add(this);
  }
  /** Read the private owner brand directly; an instance method/property
   * cannot impersonate another owner's resource. */
  static handleFor(
    value: object | null | undefined,
    owner: NativeResourceOwner,
    foreign = "Foreign Skia resource",
  ): number {
    if (value == null) return 0;
    if (!(value instanceof NativeResource) || value.#owner !== owner) throw new Error(foreign);
    return value.handle;
  }
  get handle(): number {
    this.#owner.live();
    if (!this.#handle) throw new Error("Native Skia resource disposed");
    return this.#handle;
  }
  assertLive(): void {
    this.#owner.live();
    if (!this.#handle) throw new Error("Native Skia resource disposed");
  }
  delete(): void {
    if (!this.#handle) return;
    const h = this.#handle;
    this.#owner.status(this.#owner.symbols.ys_release(h));
    this.#handle = 0;
    this.#owner.resources.delete(this);
  }
}

class Surface extends NativeResource implements API.SkiaSurface {
  override readonly resourceKind = "Surface";
  #context: NativeResourceOwner;
  #makeCanvas: (handle: number) => NativeOwnedCanvas;
  #makeImage: (handle: number) => API.SkiaImage;
  constructor(
    owner: NativeResourceOwner,
    handle: number,
    makeCanvas: (handle: number) => NativeOwnedCanvas,
    makeImage: (handle: number) => API.SkiaImage,
  ) {
    super(owner, handle);
    this.#context = owner;
    this.#makeCanvas = makeCanvas;
    this.#makeImage = makeImage;
  }
  #canvas: NativeOwnedCanvas | undefined;
  width() {
    return this.#context.status(this.#context.symbols.ys_surface_width(this.handle));
  }
  height() {
    return this.#context.status(this.#context.symbols.ys_surface_height(this.handle));
  }
  getCanvas() {
    this.assertLive();
    return (this.#canvas ??= this.#makeCanvas(
      this.#context.symbols.ys_surface_canvas(this.handle),
    ));
  }
  reportBackendTypeIsGPU() {
    return this.#context.status(this.#context.symbols.ys_surface_gpu_backed(this.handle)) === 1;
  }
  flush() {
    timed(this.#context.diagnostic, "surface.flush", () =>
      this.#context.status(this.#context.symbols.ys_surface_flush(this.handle)),
    );
  }
  makeImageSnapshot(bounds?: API.InputIRect) {
    if (!bounds) return this.#makeImage(this.#context.symbols.ys_surface_snapshot(this.handle));
    if (bounds.length !== 4) throw new Error("Invalid snapshot bounds");
    const rect = Int32Array.from(bounds);
    return this.#makeImage(this.#context.symbols.ys_surface_snapshot_rect(this.handle, rect, rect));
  }
  override delete() {
    this.#canvas?.delete();
    super.delete();
  }
  dispose() {
    this.delete();
  }
}

/** An SkPicture, released once by its caller or its owning backend. */
class Picture extends NativeResource implements API.SkiaPicture {
  override readonly resourceKind = "Picture";
  #context: NativeResourceOwner;
  constructor(owner: NativeResourceOwner, handle: number) {
    super(owner, handle);
    this.#context = owner;
  }
  approximateBytesUsed() {
    return this.#context.status(this.#context.symbols.ys_picture_bytes(this.handle));
  }
}

class NativePictureRecorder extends NativeResource implements API.SkiaPictureRecorder {
  override readonly resourceKind = "PictureRecorder";
  #context: NativeResourceOwner;
  #canvas: NativeOwnedCanvas | null = null;
  #makeCanvas: (handle: number) => NativeOwnedCanvas;
  #makePicture: (handle: number) => API.SkiaPicture;
  constructor(
    owner: NativeResourceOwner,
    makeCanvas: (handle: number) => NativeOwnedCanvas,
    makePicture: (handle: number) => API.SkiaPicture,
  ) {
    super(owner, owner.symbols.ys_recorder_create());
    this.#context = owner;
    this.#makeCanvas = makeCanvas;
    this.#makePicture = makePicture;
  }
  beginRecording(bounds: API.InputRect) {
    if (this.#canvas) throw new Error("Recording already begun");
    const r = floats(bounds, 4);
    this.#canvas = this.#makeCanvas(this.#context.symbols.ys_recorder_begin(this.handle, r, r));
    return this.#canvas;
  }
  keepText() {
    this.#context.status(this.#context.symbols.ys_recorder_keep_text(this.handle));
  }
  finishRecordingAsPicture() {
    if (!this.#canvas) throw new Error("Recording not begun");
    const canvas = this.#canvas;
    this.#canvas = null;
    try {
      return this.#makePicture(this.#context.symbols.ys_recorder_finish(this.handle));
    } finally {
      canvas.delete();
    }
  }
  override delete() {
    this.#canvas?.delete();
    this.#canvas = null;
    super.delete();
  }
}

class PdfFile extends NativeResource implements API.SkiaPdfFile {
  override readonly resourceKind = "PdfFile";
  #context: NativeResourceOwner;
  #page: NativeOwnedCanvas | null = null;
  #makeCanvas: (handle: number) => NativeOwnedCanvas;
  #takeBytes: (handle: number) => Uint8Array;
  constructor(
    owner: NativeResourceOwner,
    title: string,
    makeCanvas: (handle: number) => NativeOwnedCanvas,
    takeBytes: (handle: number) => Uint8Array,
  ) {
    super(owner, owner.symbols.ys_pdf_create(title));
    this.#context = owner;
    this.#makeCanvas = makeCanvas;
    this.#takeBytes = takeBytes;
  }
  beginPage(width: number, height: number) {
    return (this.#page = this.#makeCanvas(
      this.#context.symbols.ys_pdf_page(this.handle, width, height),
    ));
  }
  link(bounds: API.InputRect, url: string) {
    if (url.includes("\0")) throw new Error("Invalid link address");
    const r = floats(bounds, 4);
    this.#context.status(this.#context.symbols.ys_pdf_link(this.handle, r, r, url));
  }
  endPage() {
    this.#page?.delete();
    this.#page = null;
    this.#context.status(this.#context.symbols.ys_pdf_end_page(this.handle));
  }
  finish() {
    return this.#takeBytes(this.#context.symbols.ys_pdf_finish(this.handle));
  }
  override delete() {
    this.#page?.delete();
    this.#page = null;
    super.delete();
  }
}

class Paragraph extends NativeResource implements API.SkiaParagraph {
  override readonly resourceKind = "Paragraph";
  #context: NativeResourceOwner;
  constructor(owner: NativeResourceOwner, handle: number) {
    super(owner, handle);
    this.#context = owner;
  }
  #metrics = new Float64Array(7);
  refreshMetrics() {
    this.#context.status(
      this.#context.symbols.ys_paragraph_metrics(this.handle, this.#metrics, this.#metrics),
    );
  }
  layout(width: number) {
    const scratch = new Float64Array(5);
    timed(this.#context.diagnostic, "paragraph.layout", () =>
      this.#context.status(
        this.#context.symbols.ys_paragraph_layout(this.handle, width, scratch, scratch),
      ),
    );
    this.refreshMetrics();
  }
  getHeight() {
    this.assertLive();
    return requiredNumberAt(this.#metrics, 0, "Skia paragraph metrics");
  }
  getAlphabeticBaseline() {
    this.assertLive();
    return requiredNumberAt(this.#metrics, 1, "Skia paragraph metrics");
  }
  getLongestLine() {
    this.assertLive();
    return requiredNumberAt(this.#metrics, 2, "Skia paragraph metrics");
  }
  getMinIntrinsicWidth() {
    this.assertLive();
    return requiredNumberAt(this.#metrics, 3, "Skia paragraph metrics");
  }
  getMaxIntrinsicWidth() {
    this.assertLive();
    return requiredNumberAt(this.#metrics, 4, "Skia paragraph metrics");
  }
  getLineMetrics(): API.SkiaLineMetrics[] {
    const count = this.#context.status(
      this.#context.symbols.ys_paragraph_lines(this.handle, empty, empty),
    );
    const values = new Float64Array(count * 12);
    if (count)
      this.#context.status(this.#context.symbols.ys_paragraph_lines(this.handle, values, values));
    return Array.from({ length: count }, (_, index) => {
      const at = index * 12;
      return {
        startIndex: requiredNumberAt(values, at, "Skia native output"),
        endIndex: requiredNumberAt(values, at + 1, "Skia native output"),
        endExcludingWhitespaces: requiredNumberAt(values, at + 2, "Skia native output"),
        endIncludingNewline: requiredNumberAt(values, at + 3, "Skia native output"),
        isHardBreak: requiredNumberAt(values, at + 4, "Skia native output") !== 0,
        ascent: requiredNumberAt(values, at + 5, "Skia native output"),
        descent: requiredNumberAt(values, at + 6, "Skia native output"),
        height: requiredNumberAt(values, at + 7, "Skia native output"),
        width: requiredNumberAt(values, at + 8, "Skia native output"),
        left: requiredNumberAt(values, at + 9, "Skia native output"),
        baseline: requiredNumberAt(values, at + 10, "Skia native output"),
        lineNumber: requiredNumberAt(values, at + 11, "Skia native output"),
      };
    });
  }
  getNumberOfLines() {
    this.assertLive();
    return requiredNumberAt(this.#metrics, 5, "Skia paragraph metrics");
  }
  unresolvedCodepoints() {
    const count = this.#context.status(
      this.#context.symbols.ys_paragraph_missing(this.handle, empty, empty),
    );
    const result = new Uint32Array(count);
    if (count)
      this.#context.status(this.#context.symbols.ys_paragraph_missing(this.handle, result, result));
    return Array.from(result);
  }
  getGlyphPositionAtCoordinate(x: number, y: number) {
    const result = new Uint32Array(2);
    this.#context.status(
      this.#context.symbols.ys_paragraph_glyph(this.handle, x, y, result, result),
    );
    return {
      pos: requiredNumberAt(result, 0, "Skia native output"),
      affinity: enumeration(requiredNumberAt(result, 1, "Skia native output")),
    };
  }
  getClosestGlyphInfoAtCoordinate(x: number, y: number): API.SkiaGlyphInfo | null {
    const result = new Float64Array(8);
    if (
      !this.#context.status(
        this.#context.symbols.ys_paragraph_glyph_info(this.handle, x, y, result, result),
      )
    )
      return null;
    return {
      graphemeClusterTextRange: {
        start: requiredNumberAt(result, 0, "Skia native output"),
        end: requiredNumberAt(result, 1, "Skia native output"),
      },
      graphemeLayoutBounds: Array.from(result.subarray(2, 6)),
      dir: enumeration(requiredNumberAt(result, 6, "Skia native output")),
      isEllipsis: requiredNumberAt(result, 7, "Skia native output") !== 0,
    };
  }
  #rects(placeholders: boolean, start: number, end: number, height: number, width: number) {
    const count = this.#context.status(
      this.#context.symbols.ys_paragraph_rects(
        this.handle,
        +placeholders,
        start,
        end,
        height,
        width,
        empty,
        empty,
      ),
    );
    const out = new Float32Array(count * 5);
    if (count)
      this.#context.status(
        this.#context.symbols.ys_paragraph_rects(
          this.handle,
          +placeholders,
          start,
          end,
          height,
          width,
          out,
          out,
        ),
      );
    return Array.from({ length: count }, (_, i) => ({
      rect: out.slice(i * 5, i * 5 + 4),
      dir: enumeration(requiredNumberAt(out, i * 5 + 4, "Skia native output")),
    }));
  }
  getRectsForPlaceholders() {
    return this.#rects(true, 0, 0, 0, 0);
  }
  getRectsForRange(
    start: number,
    end: number,
    height: API.RectHeightStyle,
    width: API.RectWidthStyle,
  ) {
    return this.#rects(false, start, end, height.value, width.value);
  }
}

/** Native Skia's shared object API. The host keeps the ABI loaded; resource
 * and window disposal are owned here and independent of library lifetime. */
export function createNativeSkiaFromBindings(
  bindings: NativeSkiaBindings,
  diagnostic?: (operation: string, duration: number) => void,
  options: { readonly systemFontFallback?: boolean } = {},
) {
  const s = bindings.symbols;
  if (s.ys_version() !== 1) throw new Error("Unsupported native Skia ABI");
  let disposed = false;
  const resources = new Set<NativeResource>();
  const windows = new Set<NativeSkiaWindow>();
  const apps = new Set<NativeSkiaApp>();
  // Each live window's native handle, for an app's parent windows.
  const windowHandles = new WeakMap<NativeSkiaWindow, () => number>();
  // Parent and child windows: a child closes with its parent (natively too:
  // SDL destroys a window's popups and parented windows with it).
  const parentOf = new WeakMap<NativeSkiaWindow, NativeSkiaWindow>();
  const childrenOf = new WeakMap<NativeSkiaWindow, Set<NativeSkiaWindow>>();
  // Marks a window closed when the native host closed it with its parent.
  const closedWithParent = new WeakMap<NativeSkiaWindow, () => void>();
  function linkParent(child: NativeSkiaWindow, parent: NativeSkiaWindow | null) {
    const previous = parentOf.get(child);
    if (previous) childrenOf.get(previous)?.delete(child);
    parentOf.delete(child);
    if (!parent) return;
    parentOf.set(child, parent);
    let children = childrenOf.get(parent);
    if (!children) childrenOf.set(parent, (children = new Set()));
    children.add(child);
  }
  const srgb = Object.freeze({ nativeSkiaColorSpace: "sRGB" });
  function error(): Error {
    return new Error(s.ys_error());
  }
  function status(value: number): number {
    if (value < 0 || !Number.isFinite(value)) throw error();
    return value;
  }
  function allocated(value: number): number {
    if (!value) throw error();
    return value;
  }
  function live(): void {
    if (disposed) throw new Error("Native Skia owner disposed");
  }
  function colorSpace(space: API.SkiaColorSpace = srgb): void {
    if (space !== srgb) throw new Error("Foreign or unsupported native color space");
  }
  function imageInfo(info: API.SkiaImageInfo): void {
    colorSpace(info.colorSpace);
    if (info.colorType.value !== 4 || info.alphaType.value !== 3)
      throw new Error("Expected RGBA_8888/Unpremul/sRGB pixel metadata");
    if (
      !Number.isSafeInteger(info.width) ||
      !Number.isSafeInteger(info.height) ||
      info.width < 1 ||
      info.height < 1 ||
      info.width > 16384 ||
      info.height > 16384
    )
      throw new Error("Invalid image dimensions");
  }
  const owner: NativeResourceOwner = {
    symbols: s,
    resources,
    diagnostic,
    disposed: () => disposed,
    live,
    status,
    allocated,
  };
  class Resource extends NativeResource {
    constructor(handle: number) {
      super(owner, handle);
    }
  }
  function handle(value: object | null | undefined): number {
    return NativeResource.handleFor(value, owner);
  }
  class SvgDocument extends Resource implements API.SkiaSvgDocument {
    override readonly resourceKind = "SvgDocument";
    width: number | null = null;
    height: number | null = null;
    render(canvas: API.SkiaCanvas, x: number, y: number, width: number, height: number) {
      status(s.ys_svg_render(handle(canvas), this.handle, x, y, width, height));
    }
  }
  class Paint extends Resource implements API.SkiaPaint {
    override readonly resourceKind = "Paint";
    constructor() {
      super(s.ys_paint_create());
    }
    getColor() {
      const out = new Float32Array(4);
      status(s.ys_paint_get_color(this.handle, out, out));
      return out;
    }
    setColor(value: API.InputColor, space?: API.SkiaColorSpace) {
      colorSpace(space);
      const c = floats4(value);
      status(s.ys_paint_color(this.handle, ...c));
    }
    setAlphaf(value: number) {
      status(s.ys_paint_alpha(this.handle, value));
    }
    setAntiAlias(value: boolean) {
      status(s.ys_paint_antialias(this.handle, +value));
    }
    setStyle(value: API.PaintStyle) {
      status(s.ys_paint_style(this.handle, value.value));
    }
    setBlendMode(value: API.SkiaEnum) {
      status(s.ys_paint_blend(this.handle, value.value));
    }
    setStrokeWidth(value: number) {
      status(s.ys_paint_stroke_width(this.handle, value));
    }
    setStrokeMiter(value: number) {
      status(s.ys_paint_stroke_miter(this.handle, value));
    }
    setStrokeCap(value: API.StrokeCap) {
      status(s.ys_paint_cap(this.handle, value.value));
    }
    setStrokeJoin(value: API.StrokeJoin) {
      status(s.ys_paint_join(this.handle, value.value));
    }
    setShader(value: API.SkiaShader | null) {
      status(s.ys_paint_shader(this.handle, handle(value)));
    }
    setColorFilter(value: API.SkiaColorFilter | null) {
      status(s.ys_paint_color_filter(this.handle, handle(value)));
    }
    setImageFilter(value: API.SkiaImageFilter | null) {
      status(s.ys_paint_image_filter(this.handle, handle(value)));
    }
    setMaskFilter(value: API.SkiaMaskFilter | null) {
      status(s.ys_paint_mask_filter(this.handle, handle(value)));
    }
    setPathEffect(value: API.SkiaPathEffect | null) {
      status(s.ys_paint_path_effect(this.handle, handle(value)));
    }
  }
  class Path extends Resource implements API.SkiaPath {
    override readonly resourceKind = "Path";
    setFillType(value: API.FillType) {
      status(s.ys_path_fill(this.handle, value.value));
    }
  }
  class PathBuilder extends Resource implements API.SkiaPathBuilder {
    override readonly resourceKind = "PathBuilder";
    constructor() {
      super(s.ys_path_builder());
    }
    moveTo(x: number, y: number) {
      status(s.ys_path_move(this.handle, x, y));
      return this;
    }
    lineTo(x: number, y: number) {
      status(s.ys_path_line(this.handle, x, y));
      return this;
    }
    close() {
      status(s.ys_path_close(this.handle));
    }
    quadTo(x1: number, y1: number, x2: number, y2: number) {
      status(s.ys_path_quad(this.handle, x1, y1, x2, y2));
      return this;
    }
    cubicTo(x1: number, y1: number, x2: number, y2: number, x: number, y: number) {
      status(s.ys_path_cubic(this.handle, x1, y1, x2, y2, x, y));
      return this;
    }
    arcToOval(oval: API.InputRect, start: number, sweep: number, move: boolean) {
      const r = floats(oval, 4);
      status(s.ys_path_arc(this.handle, r, r, start, sweep, +move));
      return this;
    }
    conicTo(x1: number, y1: number, x: number, y: number, weight: number) {
      status(s.ys_path_conic(this.handle, x1, y1, x, y, weight));
      return this;
    }
    arcToTangent(x1: number, y1: number, x: number, y: number, radius: number) {
      status(s.ys_path_tangent(this.handle, x1, y1, x, y, radius));
      return this;
    }
    addRect(value: API.InputRect) {
      const r = floats(value, 4);
      status(s.ys_path_add_rect(this.handle, r, r, 0));
      return this;
    }
    addOval(value: API.InputRect) {
      const r = floats(value, 4);
      status(s.ys_path_add_rect(this.handle, r, r, 1));
      return this;
    }
    addRRect(value: API.InputRRect) {
      const r = floats(value, 12);
      status(s.ys_path_add_rect(this.handle, r, r, 2));
      return this;
    }
    addCircle(x: number, y: number, radius: number) {
      status(s.ys_path_add_circle(this.handle, x, y, radius));
      return this;
    }
    addArc(value: API.InputRect, start: number, sweep: number) {
      return this.arcToOval(value, start, sweep, true);
    }
    addVerbsPointsWeights(verbs: Uint8Array, points: Float32Array, weights?: Float32Array) {
      const w = weights ?? new Float32Array(0);
      // ys_path_add_verbs checks the spans and that each value is finite.
      status(s.ys_path_add_verbs(this.handle, verbs, verbs, points, points, w, w));
      return this;
    }
    detach() {
      return new Path(s.ys_path_detach(this.handle));
    }
    detachAndDelete() {
      const result = new Path(s.ys_path_detach(this.handle));
      this.delete();
      return result;
    }
  }
  class Image extends Resource implements API.SkiaImage {
    override readonly resourceKind = "Image";
    width() {
      return status(s.ys_image_width(this.handle));
    }
    height() {
      return status(s.ys_image_height(this.handle));
    }
    makeShaderOptions(
      tx: API.TileMode,
      ty: API.TileMode,
      filter: API.FilterMode,
      mip: API.MipmapMode,
      local: API.InputMatrix = identity,
    ) {
      const m = floats(local, 9);
      return new Resource(
        s.ys_image_shader(this.handle, tx.value, ty.value, filter.value, mip.value, m, m),
      );
    }
    encodeToBytes(format?: API.EncodedImageFormat, quality = 100) {
      if (format && format.value !== 4 && format.value !== 3)
        throw new Error("Native image encoding supports PNG and JPEG");
      const h =
        format?.value === 3
          ? s.ys_image_jpeg(this.handle, Math.round(quality))
          : s.ys_image_png(this.handle);
      return h ? takeBytes(h) : null;
    }
  }
  class Canvas extends Resource implements API.SkiaCanvas {
    override readonly resourceKind = "Canvas";
    getTotalMatrix(): number[] {
      const out = new Float32Array(9);
      status(s.ys_canvas_matrix(this.handle, out, out));
      return Array.from(out);
    }
    drawPicture(picture: API.SkiaPicture) {
      status(s.ys_canvas_picture(this.handle, pictureHandle(picture)));
    }
    quickReject(value: API.InputRect): boolean {
      const r = floats(value, 4);
      const result = s.ys_canvas_quick_reject(this.handle, r, r);
      status(result);
      return result === 1;
    }
    makeSurface(info: API.SkiaImageInfo) {
      colorSpace(info.colorSpace);
      if (info.colorType.value !== 4) throw new Error("Expected RGBA surface");
      const h = s.ys_canvas_surface(this.handle, info.width, info.height, info.alphaType.value);
      return h ? makeSurface(h) : null;
    }
    clear(value: API.InputColor) {
      const c = floats4(value);
      status(s.ys_canvas_clear(this.handle, ...c));
    }
    save() {
      return status(s.ys_canvas_save(this.handle));
    }
    restore() {
      status(s.ys_canvas_restore(this.handle));
    }
    saveLayer(
      paint?: API.SkiaPaint,
      bounds?: API.InputRect | null,
      backdrop?: API.SkiaImageFilter | null,
      flags = 0,
      tile: API.TileMode = enumeration(0),
    ) {
      const b = bounds ? floats(bounds, 4) : emptyFloats;
      return status(
        s.ys_canvas_save_layer(
          this.handle,
          handle(paint),
          b,
          b,
          handle(backdrop),
          flags,
          tile.value,
        ),
      );
    }
    translate(x: number, y: number) {
      status(s.ys_canvas_translate(this.handle, x, y));
    }
    scale(x: number, y: number) {
      status(s.ys_canvas_scale(this.handle, x, y));
    }
    rotate(angle: number, x: number, y: number) {
      status(s.ys_canvas_rotate(this.handle, angle, x, y));
    }
    concat(value: API.InputMatrix) {
      const m = floats(value, 9);
      status(s.ys_canvas_concat(this.handle, m, m));
    }
    clipRect(value: API.InputRect, op: API.ClipOp, aa: boolean) {
      const r = floats(value, 4);
      status(s.ys_clip_rect(this.handle, r, r, op.value, +aa));
    }
    clipRRect(value: API.InputRRect, op: API.ClipOp, aa: boolean) {
      const r = floats(value, 12);
      status(s.ys_clip_rrect(this.handle, r, r, op.value, +aa));
    }
    clipPath(path: API.SkiaPath, op: API.ClipOp, aa: boolean) {
      status(s.ys_clip_path(this.handle, handle(path), op.value, +aa));
    }
    drawPaint(paint: API.SkiaPaint) {
      status(s.ys_canvas_paint(this.handle, handle(paint)));
    }
    drawArc(
      value: API.InputRect,
      start: number,
      sweep: number,
      center: boolean,
      paint: API.SkiaPaint,
    ) {
      const r = floats(value, 4);
      status(s.ys_canvas_arc(this.handle, r, r, start, sweep, +center, handle(paint)));
    }
    drawPoints(mode: API.SkiaEnum, xy: Float32Array, paint: API.SkiaPaint) {
      status(s.ys_canvas_points(this.handle, mode.value, xy, xy, handle(paint)));
    }
    restoreToCount(count: number) {
      status(s.ys_canvas_restore_count(this.handle, count));
    }
    skew(sx: number, sy: number) {
      this.concat([1, sx, 0, sy, 1, 0, 0, 0, 1]);
    }
    drawRect(value: API.InputRect, paint: API.SkiaPaint) {
      const r = floats(value, 4);
      status(s.ys_canvas_rect(this.handle, r, r, handle(paint)));
    }
    drawOval(value: API.InputRect, paint: API.SkiaPaint) {
      const r = floats(value, 4);
      status(s.ys_canvas_oval(this.handle, r, r, handle(paint)));
    }
    drawRRect(value: API.InputRRect, paint: API.SkiaPaint) {
      const r = floats(value, 12);
      status(s.ys_canvas_rrect(this.handle, r, r, handle(paint)));
    }
    drawDRRect(outer: API.InputRRect, inner: API.InputRRect, paint: API.SkiaPaint) {
      const a = floats(outer, 12),
        b = floats(inner, 12);
      status(s.ys_canvas_drrect(this.handle, a, a, b, b, handle(paint)));
    }
    drawCircle(x: number, y: number, radius: number, paint: API.SkiaPaint) {
      status(s.ys_canvas_circle(this.handle, x, y, radius, handle(paint)));
    }
    drawLine(x: number, y: number, x2: number, y2: number, paint: API.SkiaPaint) {
      status(s.ys_canvas_line(this.handle, x, y, x2, y2, handle(paint)));
    }
    drawPath(path: API.SkiaPath, paint: API.SkiaPaint) {
      status(s.ys_canvas_path(this.handle, handle(path), handle(paint)));
    }
    drawParagraph(paragraph: API.SkiaParagraph, x: number, y: number) {
      status(s.ys_paragraph_paint(handle(paragraph), this.handle, x, y));
    }
    drawImage(image: API.SkiaImage, x: number, y: number, paint?: API.SkiaPaint | null) {
      status(s.ys_canvas_draw_image(this.handle, handle(image), x, y, handle(paint)));
    }
    drawImageRectOptions(
      image: API.SkiaImage,
      source: API.InputRect,
      dest: API.InputRect,
      filter: API.FilterMode,
      mip: API.MipmapMode,
      paint?: API.SkiaPaint | null,
    ) {
      const a = floats(source, 4),
        b = floats(dest, 4);
      status(
        s.ys_canvas_image_rect(
          this.handle,
          handle(image),
          a,
          a,
          b,
          b,
          filter.value,
          mip.value,
          handle(paint),
        ),
      );
    }
    readPixels(x: number, y: number, info: API.SkiaImageInfo) {
      // Documents read straight RGBA; a premultiplied read is the damage
      // verifier's scratch comparison (`yore.skia.damageVerify`).
      const alpha = info.alphaType.value;
      imageInfo(alpha === 2 ? { ...info, alphaType: enumeration(3) } : info);
      const out = new Uint8Array(info.width * info.height * 4);
      return status(s.ys_canvas_read(this.handle, x, y, info.width, info.height, out, out, alpha))
        ? out
        : null;
    }
    writePixels(
      pixels: Uint8Array | number[],
      width: number,
      height: number,
      x: number,
      y: number,
      alpha = enumeration(3),
      color = enumeration(4),
      space: API.SkiaColorSpace = srgb,
    ) {
      imageInfo({ width, height, colorType: color, alphaType: alpha, colorSpace: space });
      const bytes = byteView(pixels);
      return !!status(s.ys_canvas_write(this.handle, x, y, width, height, bytes, bytes));
    }
  }
  function pictureHandle(picture: API.SkiaPicture): number {
    if (!(picture instanceof Picture)) throw new Error("Foreign Skia picture");
    return NativeResource.handleFor(picture, owner, "Foreign Skia picture");
  }
  function makeCanvas(handle: number): NativeOwnedCanvas {
    return new Canvas(handle);
  }
  function makeImage(handle: number): API.SkiaImage {
    return new Image(handle);
  }
  /** What a native byte result holds, which is then released. */
  function takeBytes(handle: number): Uint8Array {
    const data = new Resource(handle);
    try {
      const bytes = new Uint8Array(status(s.ys_bytes_size(data.handle)));
      status(s.ys_bytes_copy(data.handle, bytes, bytes));
      return bytes;
    } finally {
      data.delete();
    }
  }
  function makePicture(handle: number): API.SkiaPicture {
    return new Picture(owner, handle);
  }
  function makeSurface(handle: number): Surface {
    return new Surface(owner, handle, makeCanvas, makeImage);
  }
  /** CanvasKit's PictureRecorder owns its canvas until finish or deletion. */
  class PictureRecorder extends NativePictureRecorder {
    constructor() {
      super(owner, makeCanvas, makePicture);
    }
  }
  class TextStyle {
    readonly value: API.SkiaTextStyle;
    constructor(value: API.SkiaTextStyle) {
      this.value = structuredClone(value);
    }
  }
  class ParagraphStyle {
    readonly value: API.SkiaParagraphStyle;
    constructor(value: API.SkiaParagraphStyle) {
      this.value = structuredClone(value);
    }
  }
  function textStyle(value: API.SkiaTextStyle): Resource {
    const black = [0, 0, 0, 1];
    const values = Float64Array.from([
      value.fontSize ?? 14,
      value.fontStyle?.weight?.value ?? 400,
      value.fontStyle?.width?.value ?? 5,
      value.fontStyle?.slant?.value ?? 0,
      value.heightMultiplier ?? NaN,
      +(value.halfLeading ?? false),
      value.letterSpacing ?? 0,
      value.decoration ?? 0,
      value.decorationStyle?.value ?? 0,
      value.decorationThickness ?? 1,
      +(value.backgroundColor !== undefined),
      ...floats(value.color ?? black, 4),
      ...floats(value.decorationColor ?? black, 4),
      ...floats(value.backgroundColor ?? black, 4),
      value.baselineShift ?? 0,
      ...(value.shadows?.length
        ? [
            value.shadows.length,
            ...value.shadows.flatMap((shadow) => [
              ...floats(shadow.color ?? black, 4),
              shadow.offset?.[0] ?? 0,
              shadow.offset?.[1] ?? 0,
              shadow.blurRadius ?? 0,
            ]),
          ]
        : []),
    ]);
    const names = familyBytes(value.fontFamilies);
    const axes = Float64Array.from(
      (value.fontVariations ?? []).flatMap(({ axis, value }) => {
        if (!/^[\x20-\x7e]{4}$/.test(axis)) throw new Error("Invalid font variation tag");
        return [
          ((axis.charCodeAt(0) << 24) |
            (axis.charCodeAt(1) << 16) |
            (axis.charCodeAt(2) << 8) |
            axis.charCodeAt(3)) >>>
            0,
          value,
        ];
      }),
    );
    return new Resource(s.ys_text_style(values, values, names, names, axes, axes));
  }
  class Fonts extends Resource implements API.SkiaTypefaceFontProvider {
    override readonly resourceKind = "Fonts";
    constructor() {
      // Desktop hosts may use OS fonts only after the registered asset stack.
      // Deterministic/test clients retain the strict asset-only default.
      super(options.systemFontFallback ? s.ys_fonts_create_system() : s.ys_fonts_create());
    }
    registerFont(input: unknown, family: string) {
      if (family.includes("\0")) throw new Error("Invalid font family");
      const bytes = byteView(input);
      status(s.ys_fonts_register(this.handle, bytes, bytes, family));
    }
    registerSystemFamily(family: string, alias: string) {
      if (!family || !alias || family.includes("\0") || alias.includes("\0"))
        throw new Error("Invalid system font family or alias");
      return status(s.ys_fonts_register_system(this.handle, family, alias)) === 1;
    }
    countFamilies() {
      return status(s.ys_fonts_count(this.handle));
    }
  }
  // The provider already owns one persistent SkParagraph collection
  // (bindings.cc), with its host's fallback policy; a collection here names it.
  class FontCollection implements API.SkiaFontCollection {
    fonts: Fonts | null = null;
    setDefaultFontManager(fonts: API.SkiaTypefaceFontProvider | null) {
      live();
      if (fonts !== null && !(fonts instanceof Fonts)) throw new Error("Foreign font provider");
      this.fonts = fonts;
    }
    enableFontFallback() {
      live();
    }
    delete() {
      this.fonts = null;
    }
  }
  class Builder extends Resource implements API.SkiaParagraphBuilder {
    override readonly resourceKind = "Builder";
    prepareAsync() {
      status(s.ys_builder_async_prepare(this.handle));
    }
    async buildAsync(layout: { width: number; mode: "fixed" | "intrinsic" | "at-least" }) {
      const modes = { fixed: 0, intrinsic: 1, "at-least": 2 } as const;
      const job = new Resource(
        s.ys_builder_layout_job(this.handle, layout.width, modes[layout.mode]),
      );
      let paragraph: Paragraph | undefined;
      const errors: unknown[] = [];
      try {
        while (!status(s.ys_paragraph_job_ready(job.handle)))
          await new Promise<void>((resolve) => setTimeout(resolve, 1));
        paragraph = new Paragraph(owner, s.ys_paragraph_job_take(job.handle));
        paragraph.refreshMetrics();
      } catch (error) {
        errors.push(error);
      }
      try {
        job.delete();
      } catch (error) {
        errors.push(error);
      }
      if (errors.length) {
        try {
          paragraph?.delete();
        } catch (error) {
          errors.push(error);
        }
        if (errors.length === 1) throw errors[0];
        throw new AggregateError(errors, "Native paragraph job failed");
      }
      if (!paragraph) throw new Error("Native paragraph job produced no paragraph");
      return paragraph;
    }
    addText(text: string) {
      const bytes = encoder.encode(text);
      status(s.ys_builder_text(this.handle, bytes, bytes));
    }
    build() {
      return new Paragraph(
        owner,
        timed(diagnostic, "paragraph.build", () => s.ys_builder_build(this.handle)),
      );
    }
    pop() {
      status(s.ys_builder_pop(this.handle));
    }
    pushStyle(value: object) {
      if (!(value instanceof TextStyle)) throw new Error("Foreign text style");
      const style = textStyle(value.value);
      try {
        status(s.ys_builder_push(this.handle, style.handle));
      } finally {
        style.delete();
      }
    }
    pushPaintStyle(value: object, foreground: API.SkiaPaint, background: API.SkiaPaint) {
      if (!(value instanceof TextStyle)) throw new Error("Foreign text style");
      const style = textStyle(value.value);
      try {
        status(
          s.ys_builder_push_paint(
            this.handle,
            style.handle,
            handle(foreground),
            handle(background),
          ),
        );
      } finally {
        style.delete();
      }
    }
    addPlaceholder(
      width = 0,
      height = 0,
      alignment = enumeration(0),
      baseline = enumeration(0),
      offset = 0,
    ) {
      status(
        s.ys_builder_placeholder(
          this.handle,
          width,
          height,
          alignment.value,
          baseline.value,
          offset,
        ),
      );
    }
  }
  const kit: API.SkiaApi = {
    Paint,
    PictureRecorder,
    PathBuilder,
    TextStyle,
    ParagraphStyle,
    PaintStyle: { Fill: enumeration(0), Stroke: enumeration(1) },
    TileMode: {
      Mirror: enumeration(2),
      Clamp: enumeration(0),
      Repeat: enumeration(1),
      Decal: enumeration(3),
    },
    FilterMode: { Nearest: enumeration(0), Linear: enumeration(1) },
    MipmapMode: { None: enumeration(0) },
    BlendMode: {
      Clear: enumeration(0),
      Src: enumeration(1),
      Dst: enumeration(2),
      SrcOver: enumeration(3),
      DstOver: enumeration(4),
      SrcIn: enumeration(5),
      DstIn: enumeration(6),
      SrcOut: enumeration(7),
      DstOut: enumeration(8),
      SrcATop: enumeration(9),
      DstATop: enumeration(10),
      Xor: enumeration(11),
      Plus: enumeration(12),
      Modulate: enumeration(13),
      Screen: enumeration(14),
      Overlay: enumeration(15),
      Darken: enumeration(16),
      Lighten: enumeration(17),
      ColorDodge: enumeration(18),
      ColorBurn: enumeration(19),
      HardLight: enumeration(20),
      SoftLight: enumeration(21),
      Difference: enumeration(22),
      Exclusion: enumeration(23),
      Multiply: enumeration(24),
      Hue: enumeration(25),
      Saturation: enumeration(26),
      Color: enumeration(27),
      Luminosity: enumeration(28),
    },
    PointMode: { Points: enumeration(0), Lines: enumeration(1), Polygon: enumeration(2) },
    PathOp: {
      Difference: enumeration(0),
      Intersect: enumeration(1),
      Union: enumeration(2),
      XOR: enumeration(3),
    },
    ClipOp: { Difference: enumeration(0), Intersect: enumeration(1) },
    BlurStyle: { Normal: enumeration(0) },
    ColorType: { RGBA_8888: enumeration(4) },
    AlphaType: { Unpremul: enumeration(3), Premul: enumeration(2) },
    ColorSpace: { SRGB: srgb },
    ImageFormat: { PNG: enumeration(4), JPEG: enumeration(3) },
    StrokeCap: { Butt: enumeration(0), Round: enumeration(1), Square: enumeration(2) },
    StrokeJoin: { Miter: enumeration(0), Round: enumeration(1), Bevel: enumeration(2) },
    FillType: { Winding: enumeration(0), EvenOdd: enumeration(1) },
    // SkPath::Verb, as CanvasKit numbers them.
    MOVE_VERB: 0,
    LINE_VERB: 1,
    QUAD_VERB: 2,
    CONIC_VERB: 3,
    CUBIC_VERB: 4,
    CLOSE_VERB: 5,
    FontSlant: { Upright: enumeration(0), Italic: enumeration(1), Oblique: enumeration(2) },
    FontWeight: { Normal: enumeration(400), Bold: enumeration(700) },
    TextAlign: {
      Left: enumeration(0),
      Right: enumeration(1),
      Center: enumeration(2),
      Justify: enumeration(3),
    },
    TextDirection: { RTL: enumeration(0), LTR: enumeration(1) },
    RectHeightStyle: { Max: enumeration(1), Tight: enumeration(0) },
    RectWidthStyle: { Tight: enumeration(0) },
    DecorationStyle: { Dotted: enumeration(2) },
    PlaceholderAlignment: { Baseline: enumeration(0) },
    TextBaseline: { Alphabetic: enumeration(0) },
    UnderlineDecoration: 1,
    textBaselineShift: true,
    LineThroughDecoration: 4,
    get TRANSPARENT() {
      return Float32Array.of(0, 0, 0, 0);
    },
    get BLACK() {
      return Float32Array.of(0, 0, 0, 1);
    },
    get WHITE() {
      return Float32Array.of(1, 1, 1, 1);
    },
    Color(r, g, b, a = 1) {
      const clamp = (v: number) => Math.min(255, Math.max(0, Math.round(v)));
      return Float32Array.of(clamp(r) / 255, clamp(g) / 255, clamp(b) / 255, a);
    },
    Color4f(r, g, b, a = 1) {
      return Float32Array.of(r, g, b, a);
    },
    parseColorString(input, map) {
      const mapped = map?.[input.trim().toLowerCase()];
      if (mapped) return mapped;
      const color = richCssColor(input, (name) => {
        if (name.includes("\0")) return null;
        const rgba = new Uint8Array(4);
        if (status(s.ys_color_named(name, rgba, rgba)) !== 1) return null;
        return {
          rgb: [
            requiredNumberAt(rgba, 0, "Skia native output"),
            requiredNumberAt(rgba, 1, "Skia native output"),
            requiredNumberAt(rgba, 2, "Skia native output"),
          ],
          opacity: requiredNumberAt(rgba, 3, "Skia native output") / 255,
        };
      });
      return kit.Color4f(color.rgb[0] / 255, color.rgb[1] / 255, color.rgb[2] / 255, color.opacity);
    },
    LTRBRect(left, top, right, bottom) {
      return Float32Array.of(left, top, right, bottom);
    },
    XYWHRect(x, y, width, height) {
      return Float32Array.of(x, y, x + width, y + height);
    },
    RRectXY(rect, rx, ry) {
      return Float32Array.of(...floats(rect, 4), rx, ry, rx, ry, rx, ry, rx, ry);
    },
    MakeSurface(width, height) {
      const h = s.ys_surface_raster(width, height);
      return h ? makeSurface(h) : null;
    },
    MakePdf(title) {
      if (title.includes("\0")) throw new Error("Invalid PDF title");
      return new PdfFile(owner, title, makeCanvas, takeBytes);
    },
    MakeImage(info, input, stride) {
      imageInfo(info);
      const bytes = byteView(input);
      const h = s.ys_image_pixels(info.width, info.height, bytes, bytes, stride);
      return h ? new Image(h) : null;
    },
    MakeSVG(fonts, input) {
      const bytes = byteView(input);
      const h = s.ys_svg_make(handle(fonts), bytes, bytes);
      if (!h) throw new Error(`Native SVG document refused: ${error()}`);
      const document = new SvgDocument(h);
      const size = new Float32Array(2);
      status(s.ys_svg_size(h, size, size));
      const width = requiredNumberAt(size, 0, "Skia SVG size");
      const height = requiredNumberAt(size, 1, "Skia SVG size");
      document.width = width >= 0 ? width : null;
      document.height = height >= 0 ? height : null;
      return document;
    },
    fontMetrics(fonts, family, size, weight, slant) {
      if (family.includes("\0")) throw new Error("Invalid font family");
      const out = new Float32Array(3);
      status(s.ys_font_metrics(handle(fonts), family, size, weight, slant.value, out, out));
      return {
        ascent: requiredNumberAt(out, 0, "Skia native output"),
        descent: requiredNumberAt(out, 1, "Skia native output"),
        xHeight: requiredNumberAt(out, 2, "Skia native output"),
      };
    },
    MakeImageFromEncoded(input) {
      const bytes = byteView(input);
      const h = s.ys_image_decode(bytes, bytes);
      return h ? new Image(h) : null;
    },
    Path: {
      MakeFromOp: (a, b, op) => {
        const h = s.ys_path_op(handle(a), handle(b), op.value);
        return h ? new Path(h) : null;
      },
      MakeFromSVGString(text) {
        const h = s.ys_path_svg(text);
        return h ? new Path(h) : null;
      },
    },
    ColorFilter: {
      MakeLuma: () => new Resource(s.ys_filter_luma()),
      MakeBlend(value, mode, space) {
        colorSpace(space);
        const c = floats(value, 4);
        return new Resource(s.ys_filter_blend(c, c, mode.value));
      },
      MakeCompose: (outer, inner) =>
        new Resource(s.ys_filter_compose(handle(outer), handle(inner))),
      MakeMatrix(value) {
        const m = floats(value, 20);
        return new Resource(s.ys_filter_matrix(m, m));
      },
    },
    ImageFilter: {
      MakeDropShadowOnly(x, y, sx, sy, value, input) {
        const c = floats(value, 4);
        return new Resource(s.ys_filter_shadow_only(x, y, sx, sy, c, c, handle(input)));
      },
      MakeBlur(sx, sy, mode, input) {
        return new Resource(s.ys_filter_blur(sx, sy, mode.value, handle(input)));
      },
      MakeDropShadow(x, y, sx, sy, value, input) {
        const c = floats(value, 4);
        return new Resource(s.ys_filter_shadow(x, y, sx, sy, c, c, handle(input)));
      },
    },
    MaskFilter: {
      MakeBlur: (style, sigma, respect) =>
        new Resource(s.ys_mask_blur(style.value, sigma, +respect)),
    },
    PathEffect: {
      MakeCorner: (radius) => {
        const h = s.ys_corner(radius);
        return h ? new Resource(h) : null;
      },
      MakeDash(value, phase = 0) {
        const p = floats(value);
        return new Resource(s.ys_dash(p, p, phase));
      },
    },
    Shader: {
      MakeTwoPointConicalGradient(start, r0, end, r1, value, positions, mode) {
        const xy = Float32Array.of(...floats(start, 2), r0, ...floats(end, 2), r1);
        const c = colors(value),
          p = positions ? floats(positions) : emptyFloats;
        return new Resource(s.ys_gradient_conical(xy, xy, c, c, p, p, mode.value));
      },
      MakeLinearGradient(start, end, value, positions, mode, local, flags = 0, space) {
        colorSpace(space);
        const points = Float32Array.of(...floats(start, 2), ...floats(end, 2)),
          c = colors(value),
          p = positions ? floats(positions) : emptyFloats,
          m = floats(local ?? identity, 9);
        return new Resource(
          s.ys_gradient_linear(points, points, c, c, p, p, mode.value, m, m, flags),
        );
      },
      MakeRadialGradient(center, radius, value, positions, mode, local, flags = 0, space) {
        colorSpace(space);
        const point = floats(center, 2),
          c = colors(value),
          p = positions ? floats(positions) : emptyFloats,
          m = floats(local ?? identity, 9);
        return new Resource(
          s.ys_gradient_radial(
            requiredNumberAt(point, 0, "Skia native output"),
            requiredNumberAt(point, 1, "Skia native output"),
            radius,
            c,
            c,
            p,
            p,
            mode.value,
            m,
            m,
            flags,
          ),
        );
      },
      MakeSweepGradient(
        x,
        y,
        value,
        positions,
        mode,
        local,
        flags = 0,
        start = 0,
        end = 360,
        space,
      ) {
        colorSpace(space);
        const c = colors(value),
          p = positions ? floats(positions) : emptyFloats,
          m = floats(local ?? identity, 9);
        return new Resource(
          s.ys_gradient_sweep(x, y, c, c, p, p, mode.value, m, m, flags, start, end),
        );
      },
    },
    TypefaceFontProvider: { Make: () => new Fonts() },
    FontCollection: { Make: () => new FontCollection() },
    ParagraphBuilder: {
      MakeFromFontCollection(input, collection) {
        if (!(collection instanceof FontCollection)) throw new Error("Foreign font collection");
        if (!collection.fonts) throw new Error("Font collection has no font provider");
        return makeFromFontProvider(input, collection.fonts);
      },
      runAsync(operation, signal) {
        return paragraphLayouts.run(() => {
          live();
          return operation();
        }, signal);
      },
      MakeFromFontProvider(input, fonts) {
        if (!(input instanceof ParagraphStyle)) throw new Error("Foreign paragraph style");
        const value = input.value,
          strut = value.strutStyle,
          text = textStyle(value.textStyle ?? {});
        const values = Float64Array.from([
          +(value.disableHinting ?? false),
          +(value.applyRoundingHack ?? true),
          value.maxLines ?? -1,
          value.textAlign?.value ?? 0,
          +(strut?.strutEnabled ?? false),
          +(strut?.forceStrutHeight ?? false),
          strut?.fontSize ?? 14,
          strut?.fontStyle?.weight?.value ?? 400,
          strut?.fontStyle?.width?.value ?? 5,
          strut?.fontStyle?.slant?.value ?? 0,
          strut?.heightMultiplier ?? NaN,
          strut?.cssLineHeight ?? NaN,
          ...(value.allowEmergencyWrap !== undefined
            ? [
                +(strut?.cssMetrics ?? false),
                value.textDirection?.value ?? 1,
                +value.allowEmergencyWrap,
              ]
            : value.textDirection
              ? [+(strut?.cssMetrics ?? false), value.textDirection.value]
              : strut?.cssMetrics
                ? [1]
                : []),
        ]);
        const names = familyBytes(strut?.fontFamilies),
          ellipsis = encoder.encode(value.ellipsis ?? "");
        try {
          return new Builder(
            s.ys_builder_create(
              handle(fonts),
              text.handle,
              values,
              values,
              names,
              names,
              ellipsis,
              ellipsis,
            ),
          );
        } finally {
          text.delete();
        }
      },
    },
  };
  const makeFromFontProvider = kit.ParagraphBuilder.MakeFromFontProvider.bind(kit.ParagraphBuilder);
  // The native GPU-time instrument (metal.mm GpuAttribution) is opt-in:
  // `YORE_SKIA_GPU_TIME=1` in this process's environment when the window, or
  // the many-window app, is made. Off, Skia draws on the raw Metal queue and
  // nothing is timed.
  function gpuTimeRequested(): boolean {
    return (
      (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env
        ?.YORE_SKIA_GPU_TIME === "1"
    );
  }
  function createWindow(width = 1024, height = 720, failureStage = 0): NativeSkiaWindow {
    live();
    const gpuTime = gpuTimeRequested();
    // The persistent output texture (metal.mm MetalHost::outputMode):
    // `YORE_METAL_OUTPUT_TEXTURE=1` or `=0` when the window is made; otherwise
    // the library's build-time default.
    const outputTexture = (globalThis as { process?: { env?: Record<string, string | undefined> } })
      .process?.env?.YORE_METAL_OUTPUT_TEXTURE;
    const h = allocated(
      s.ys_host_create(
        width,
        height,
        failureStage,
        (gpuTime ? 1 : 0) | (outputTexture === "1" ? 2 : outputTexture === "0" ? 4 : 0),
      ),
    );
    return adoptWindow(h, failureStage === 5, null, null);
  }
  /** Wraps a native window handle. An app's window (`app`) reads its events
   *  through the app and is destroyed with ys_window_destroy. */
  function adoptWindow(
    handle: number,
    withTestHooks: boolean,
    app: NativeAppMembership | null,
    parent: NativeSkiaWindow | null,
  ): NativeSkiaWindow {
    let h = handle;
    // The output texture's surface, wrapped once per native handle: every
    // frame of one geometry revision hands the renderer this same object
    // (it keys its previous frame by the surface).
    let output: Surface | null = null;
    const frameInfo = new Int32Array(2);
    const fullRects = new Int32Array(4);
    let latest: NativeSkiaStatus | undefined;
    const resizeDebug =
      (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env
        ?.YORE_NATIVE_RESIZE_DEBUG === "1";
    const resizeLog = (stage: string, detail: unknown) => {
      if (resizeDebug)
        console.error(
          "[native-resize]",
          stage,
          JSON.stringify(detail, (_key, value: unknown) =>
            value instanceof Error ? { message: value.message, stack: value.stack } : value,
          ),
        );
    };
    // Acquired frame id -> the profiled frame's start, until its GPU time arrives.
    const gpuFrameStarts = new Map<number, number>();
    // Reused by every poll (the desktop polls at least once per frame).
    const pollValues = new Float64Array(29);
    const windowFrameValues = new Float64Array(8);
    const gpuRows = new Float64Array(7 * 32);
    let geometryCallback: NativeSkiaCallback | null = null;
    let frameCallback: NativeSkiaCallback | null = null;
    const geometryFailures: unknown[] = [];
    function checkGeometryFailure() {
      if (!geometryFailures.length) return;
      const errors = geometryFailures.splice(0);
      if (errors.length === 1) throw errors[0];
      throw new AggregateError(errors, "Native text geometry queries failed");
    }
    let workerImport: NativeSkiaWorkerImport | null = null;
    function assertWindow() {
      live();
      if (!h) throw new Error("Native window disposed");
      checkGeometryFailure();
    }
    const hook = (op: number, x = 0, y = 0, out = new Uint8Array(4)) => {
      assertWindow();
      status(s.ys_host_test(h, op, x, y, out, out));
      return out;
    };
    const windowOp = (op: number) => {
      assertWindow();
      status(s.ys_window_op(h, op));
    };
    const testHooks: NativeMetalTestHooks | undefined = withTestHooks
      ? Object.freeze({
          dropNextDrawable: () => void hook(1),
          failNextAcquire: () => void hook(2),
          abandonContext: () => void hook(3),
          drawablePixel: (x: number, y: number) => Array.from(hook(4, x, y)),
          hitTest: (x: number, y: number) => {
            const kind = HIT_REGION_KINDS[requiredNumberAt(hook(5, x, y), 0, "Native hit test")];
            if (!kind) throw new Error("Unknown native hit test result");
            return kind;
          },
          resizeHold: () => {
            const out = hook(6);
            return { waiting: out[0] === 1, open: out[1] === 1 };
          },
          runTrackingLoop: (ms: number) => void hook(7, Math.round(ms)),
          queueNativeEvent: () => void hook(8),
          queueNativeEventAfter: (ms: number) => void hook(9, Math.round(ms)),
          queryAccessibilityFrameAfter: (ms: number) => void hook(10, Math.round(ms)),
          accessibilityFrameAnswer: () => {
            const values = [...new Float64Array(hook(11, 0, 0, new Uint8Array(32)).buffer)];
            return values.every(Number.isFinite) ? values : null;
          },
          screenRate: (hz: number) => void hook(12, Math.round(hz)),
          linkRate: () =>
            requiredNumberAt(
              new Float64Array(hook(13, 0, 0, new Uint8Array(8)).buffer),
              0,
              "Native link rate",
            ),
        })
      : undefined;
    const window: NativeSkiaWindow = {
      testHooks,
      importWorkerSurface(surface) {
        assertWindow();
        const extension = (workerImport ??= bindings.openWorkerSurface());
        const image = extension.symbols.ys_worker_surface_import(h, surface);
        if (image) return new Image(image);
        const failure = s.ys_error();
        if (failure) throw new Error(failure);
        return null;
      },
      exportFile(name, bytes) {
        assertWindow();
        const encoded = encoder.encode(name);
        return status(s.ys_host_file_export(h, encoded, encoded, bytes, bytes)) === 1;
      },
      exportFiles(files) {
        assertWindow();
        const chunks: Uint8Array[] = [];
        type Entry = { name: string; size?: number; children?: Entry[] };
        function encode(files: readonly FileDragEntry[]): Entry[] {
          return files.map((file) => {
            if ("children" in file) return { name: file.name, children: encode(file.children) };
            chunks.push(file.bytes);
            return { name: file.name, size: file.bytes.length };
          });
        }
        const metadata = encoder.encode(JSON.stringify(encode(files)));
        const bytes = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0));
        let offset = 0;
        for (const chunk of chunks) {
          bytes.set(chunk, offset);
          offset += chunk.length;
        }
        return status(s.ys_host_files_export(h, metadata, metadata, bytes, bytes)) === 1;
      },
      dragFiles(list) {
        assertWindow();
        const bytes = encoder.encode(list);
        return status(s.ys_host_files_drag(h, bytes, bytes)) === 1;
      },
      fileExportPending() {
        assertWindow();
        return status(s.ys_host_file_export_pending(h)) === 1;
      },
      printPdf(pdf, { title, landscape, destination = "" }) {
        assertWindow();
        const name = encoder.encode(title),
          path = encoder.encode(destination);
        status(s.ys_host_print_pdf(h, pdf, pdf, name, name, path, path, landscape ? 1 : 0));
      },
      printStatus() {
        assertWindow();
        const value = status(s.ys_host_print_status(h));
        return value === 2 ? "pending" : value === 1 ? "printed" : "cancelled";
      },
      poll() {
        assertWindow();
        const v = pollValues;
        status(s.ys_host_poll(h, v, v));
        const gpuFrames: NativeGpuFrameTiming[] = [];
        for (;;) {
          const rows = gpuRows;
          const n = status(s.ys_host_gpu_frames(h, rows, rows));
          for (let i = 0; i < n; i++) {
            const timing = gpuTimingRow(rows.subarray(i * 7, i * 7 + 7));
            gpuFrames.push(timing);
            const start = gpuFrameStarts.get(timing.frame);
            if (start !== undefined) {
              gpuFrameStarts.delete(timing.frame);
              noteSkiaGpuTime(start, timing.busyMs, timing.frameMs);
            }
          }
          if (n < 32) break;
        }
        checkGeometryFailure();
        const [width, height, logicalWidth, logicalHeight, displayScale] = [0, 1, 6, 7, 27].map(
          (at) => requiredNumberAt(v, at, "Skia native output"),
        ) as [number, number, number, number, number];
        // A display names its scale. A window's pixels were rounded on each
        // side by itself: the smaller ratio is the one that fits both.
        const scale =
          displayScale > 0
            ? displayScale
            : logicalWidth > 0 && logicalHeight > 0
              ? Math.min(width / logicalWidth, height / logicalHeight)
              : 1;
        const previousRevision = latest?.revision;
        latest = {
          geometry: {
            surfacePixels: { width, height },
            geometry: { width: logicalWidth, height: logicalHeight, scale },
          },
          revision: requiredNumberAt(v, 2, "Skia native output"),
          submitted: requiredNumberAt(v, 3, "Skia native output"),
          completed: requiredNumberAt(v, 4, "Skia native output"),
          inFlight: requiredNumberAt(v, 5, "Skia native output"),
          presentedAt: requiredNumberAt(v, 8, "Skia native output"),
          presentedFrame: requiredNumberAt(v, 9, "Skia native output"),
          nativeNow: requiredNumberAt(v, 10, "Skia native output"),
          dark: requiredNumberAt(v, 11, "Skia native output") !== 0,
          reducedMotion: requiredNumberAt(v, 12, "Skia native output") !== 0,
          hidden: requiredNumberAt(v, 13, "Skia native output") !== 0,
          focused: requiredNumberAt(v, 14, "Skia native output") !== 0,
          unseen: requiredNumberAt(v, 28, "Skia native output") !== 0,
          gpuLatencyMs: requiredNumberAt(v, 15, "Skia native output"),
          gpuFrameMs: requiredNumberAt(v, 16, "Skia native output"),
          gpuBusyMs: requiredNumberAt(v, 17, "Skia native output"),
          gpuIdleGapMs: requiredNumberAt(v, 18, "Skia native output"),
          gpuTimedFrames: requiredNumberAt(v, 22, "Skia native output"),
          gpuFrames,
          outputTexture: requiredNumberAt(v, 23, "Skia native output") !== 0,
          skippedPresents: requiredNumberAt(v, 24, "Skia native output"),
          displaySync: requiredNumberAt(v, 25, "Skia native output") !== 0,
          droppedPresents: requiredNumberAt(v, 26, "Skia native output"),
        };
        if (previousRevision !== latest.revision) resizeLog("geometry", latest);
        return latest;
      },
      events() {
        assertWindow();
        if (app) throw new Error("An app window's events are read from its app");
        return drainEvents((values, text) => s.ys_host_event(h, values, values, text, text));
      },
      acquireFrame(expected) {
        assertWindow();
        const now = window.poll();
        if (
          expected.surfacePixels.width !== now.geometry.surfacePixels.width ||
          expected.surfacePixels.height !== now.geometry.surfacePixels.height ||
          expected.geometry.width !== now.geometry.geometry.width ||
          expected.geometry.height !== now.geometry.geometry.height ||
          expected.geometry.scale !== now.geometry.geometry.scale
        ) {
          resizeLog("acquire-mismatch", { expected, actual: now });
          throw new NativeSkiaGeometryChanged("Native frame geometry changed before acquisition");
        }
        let receipt: NativeResource;
        let surface: Surface;
        let bufferAge: 0 | 1;
        try {
          // A failed acquire answers 0 and leaves `frameInfo` as the frame
          // before wrote it: nothing it says is this frame's, so the handle
          // is checked (and the native error thrown) before the info is read.
          const frameHandle = allocated(s.ys_frame_acquire(h, now.revision, frameInfo, frameInfo));
          bufferAge = frameInfo[0] === 1 ? 1 : 0;
          const outputHandle = requiredNumberAt(frameInfo, 1, "Acquired frame output");
          if (!outputHandle) {
            // The direct path draws on the frame receipt itself.
            surface = makeSurface(frameHandle);
            receipt = surface;
          } else {
            receipt = new Resource(frameHandle);
            try {
              // A new handle: a new texture (a geometry revision) or a new
              // handle over it. The old one is the host's no longer.
              if (output?.handle !== outputHandle) {
                output?.dispose();
                output = null;
                output = makeSurface(outputHandle);
              }
            } catch (error) {
              receipt.delete();
              throw error;
            }
            surface = output;
          }
          // The profiled frame this one belongs to, for its GPU time later.
          const start = currentSkiaFrameStart();
          if (start !== undefined) {
            if (gpuFrameStarts.size >= 64) gpuFrameStarts.clear();
            gpuFrameStarts.set(receipt.handle, start);
          }
        } catch (error) {
          resizeLog("acquire-failed", { status: now, error });
          if (isDeviceLost(error)) throw new NativeSkiaDeviceLost(error.message, { cause: error });
          if (isAcquireGeometryFailure(error))
            throw new NativeSkiaGeometryChanged(error.message, { cause: error });
          throw error;
        }
        const id = receipt.handle;
        let released = false;
        return Object.freeze({
          id,
          surface,
          bufferAge,
          retained: receipt !== surface,
          present(damage: OutputDamage = FULL_DAMAGE) {
            if (released) throw new Error("Frame released");
            let rects = fullRects,
              count = -1;
            if (damage.kind === "rects") {
              count = damage.rects.length;
              rects = new Int32Array(Math.max(1, count) * 4);
              damage.rects.forEach((r, i) => {
                rects.set(
                  [Math.floor(r.left), Math.floor(r.top), Math.ceil(r.right), Math.ceil(r.bottom)],
                  i * 4,
                );
              });
            }
            try {
              return status(s.ys_frame_present(id, rects, rects, count)) === 1;
            } catch (error) {
              resizeLog("present-failed", { frame: id, acquired: now, error });
              if (isDeviceLost(error))
                throw new NativeSkiaDeviceLost(error.message, { cause: error });
              if (isPresentGeometryFailure(error) && window.poll().revision !== now.revision)
                throw new NativeSkiaGeometryChanged(error.message, { cause: error });
              throw error;
            }
          },
          release() {
            if (released) return;
            // The direct path's surface is the receipt; the output texture's
            // surface outlives the frame.
            if (receipt === surface) surface.dispose();
            else receipt.delete();
            released = true;
          },
        });
      },
      resize(w, height) {
        assertWindow();
        status(s.ys_host_resize(h, w, height));
      },
      windowInfo() {
        assertWindow();
        const result = new Float64Array(4);
        let title = new Uint8Array(256);
        status(s.ys_host_window_info(h, result, result, title, title));
        if (requiredNumberAt(result, 3, "Skia native output") > title.length) {
          title = new Uint8Array(requiredNumberAt(result, 3, "Skia native output"));
          status(s.ys_host_window_info(h, result, result, title, title));
        }
        return {
          id: requiredNumberAt(result, 0, "Skia native output"),
          left: requiredNumberAt(result, 1, "Skia native output"),
          top: requiredNumberAt(result, 2, "Skia native output"),
          title: decoder.decode(
            title.subarray(0, requiredNumberAt(result, 3, "Skia native output")),
          ),
        };
      },
      setHitRegions(regions) {
        assertWindow();
        const rects = new Float32Array(regions.length * 4);
        const kinds = new Int32Array(regions.length);
        regions.forEach((region, i) => {
          rects.set([region.x, region.y, region.width, region.height], i * 4);
          kinds[i] = HIT_REGION_KINDS.indexOf(region.kind);
        });
        status(s.ys_window_set_hit_regions(h, rects, rects, kinds, kinds));
      },
      frameRate(rate) {
        assertWindow();
        const result = s.ys_window_frame_rate(h, FRAME_RATES.indexOf(rate));
        status(result);
        return result === 1;
      },
      frameTick() {
        assertWindow();
        const count = status(s.ys_window_frame(h, windowFrameValues, windowFrameValues));
        const value = (index: number) =>
          index < count
            ? requiredNumberAt(windowFrameValues, index, "Skia native window frame")
            : 0;
        return {
          vsync: value(0),
          target: value(1),
          committed: value(2),
          held: value(3) !== 0,
          shown: { committed: value(4), vsync: value(5), at: value(6), before: value(7) },
        };
      },
      minimize() {
        windowOp(0);
      },
      maximize() {
        windowOp(1);
      },
      restore() {
        windowOp(2);
      },
      fullScreen(on) {
        windowOp(on ? 7 : 8);
      },
      raise() {
        windowOp(3);
      },
      show() {
        windowOp(4);
      },
      hide() {
        windowOp(5);
      },
      focus() {
        windowOp(6);
      },
      setRect(rect) {
        assertWindow();
        status(
          s.ys_window_set_rect(
            h,
            Math.round(rect.x),
            Math.round(rect.y),
            Math.round(rect.width),
            Math.round(rect.height),
          ),
        );
      },
      animateRect(rect) {
        assertWindow();
        status(
          s.ys_window_animate_rect(
            h,
            Math.round(rect.x),
            Math.round(rect.y),
            Math.round(rect.width),
            Math.round(rect.height),
          ),
        );
      },
      setTitle(title) {
        assertWindow();
        if (title.includes("\0")) throw new Error("Window title contains NUL");
        const bytes = encoder.encode(title);
        status(s.ys_window_set_title(h, bytes, bytes));
      },
      setParent(parent, modal) {
        assertWindow();
        status(s.ys_window_set_parent(h, parent ? handleOfWindow(parent) : 0, modal ? 1 : 0));
        linkParent(window, parent);
      },
      screenRect() {
        assertWindow();
        const v = new Float64Array(4);
        status(s.ys_window_rect(h, v, v));
        return rectAt(v, 0);
      },
      displayBounds() {
        assertWindow();
        // A tenth value asks for the refresh rate, and four more for the
        // window's safe area; a library that predates them leaves them 0
        // (unknown).
        const v = new Float64Array(14);
        status(s.ys_window_display(h, v, v));
        const refreshRate = v[9] ?? 0;
        const safeArea = rectAt(v, 10);
        return {
          bounds: rectAt(v, 0),
          usable: rectAt(v, 4),
          scale: requiredNumberAt(v, 8, "Skia native display"),
          ...(refreshRate > 0 ? { refreshRate } : {}),
          ...(safeArea.width > 0 && safeArea.height > 0 ? { safeArea } : {}),
        };
      },
      textInput(rect, active = rect !== null, textEntry = PROSE_TEXT_ENTRY) {
        assertWindow();
        const values = new Float64Array(rect ? [rect.left, rect.top, rect.width, rect.height] : []);
        status(s.ys_host_text_input(h, active ? packTextEntry(textEntry) : 0, values, values));
      },
      textInputActive() {
        assertWindow();
        return status(s.ys_host_text_input_active(h)) !== 0;
      },
      accessibilityTree(json) {
        assertWindow();
        const bytes = encoder.encode(json);
        status(s.ys_host_accessibility_tree(h, bytes, bytes));
        checkGeometryFailure();
      },
      accessibilityWanted() {
        assertWindow();
        return status(s.ys_host_accessibility_wanted(h));
      },
      accessibilityTreeFrames(frame) {
        assertWindow();
        const next = frame
          ? bindings.frameCallback((root: number, widget: number, output: NativeSkiaOutput) => {
              try {
                const rect = frame(root, widget);
                if (!rect) return 0;
                const values: Float4 = [rect.left, rect.top, rect.width, rect.height];
                if (!values.every(Number.isFinite) || rect.width < 0 || rect.height < 0)
                  throw new Error("Invalid accessible frame");
                output(...values);
                return 1;
              } catch (error) {
                // Exceptions cannot unwind through AppKit; surface it on the
                // next host boundary.
                geometryFailures.push(error);
                return -1;
              }
            })
          : null;
        try {
          status(next ? next.register(h) : bindings.clearFrameCallback(h));
        } catch (error) {
          next?.close();
          throw error;
        }
        frameCallback?.close();
        frameCallback = next;
      },
      textAccessibility(snapshot) {
        assertWindow();
        const bytes = encoder.encode(snapshot ? JSON.stringify(snapshot) : "");
        status(s.ys_host_text_accessibility(h, bytes, bytes));
        checkGeometryFailure();
      },
      textAccessibilityGeometry(query, hit) {
        assertWindow();
        const next =
          query || hit
            ? bindings.geometryCallback(
                (
                  kind: number,
                  token: number,
                  revision: number,
                  start: number,
                  end: number,
                  output: NativeSkiaOutput,
                ) => {
                  try {
                    if (kind === 1) {
                      const range = hit?.(token, revision, start, end);
                      if (!range) return 0;
                      if (
                        !Number.isSafeInteger(range.start) ||
                        !Number.isSafeInteger(range.end) ||
                        range.start < 0 ||
                        range.end < range.start
                      )
                        throw new Error("Invalid native text hit range");
                      output(range.start, range.end, 0, 0);
                      return 1;
                    }
                    if (kind !== 0) return 0;
                    const rect = query?.(token, revision, start, end);
                    if (!rect) return 0;
                    const values: Float4 = [rect.left, rect.top, rect.width, rect.height];
                    if (!values.every(Number.isFinite) || rect.width < 0 || rect.height < 0)
                      throw new Error("Invalid native text geometry");
                    output(...values);
                    return 1;
                  } catch (error) {
                    // Exceptions cannot unwind through AppKit. Surface the exact
                    // failure on the next host boundary, including thrown undefined.
                    geometryFailures.push(error);
                    return -1;
                  }
                },
              )
            : null;
        try {
          status(next ? next.register(h) : bindings.clearGeometryCallback(h));
        } catch (error) {
          next?.close();
          throw error;
        }
        geometryCallback?.close();
        geometryCallback = next;
      },
      readClipboardText() {
        assertWindow();
        const dataHandle = s.ys_host_clipboard_read(h);
        if (!dataHandle) return null;
        const data = new Resource(dataHandle);
        try {
          const bytes = new Uint8Array(status(s.ys_bytes_size(data.handle)));
          if (bytes.length) status(s.ys_bytes_copy(data.handle, bytes, bytes));
          return decoder.decode(bytes);
        } finally {
          data.delete();
        }
      },
      writeClipboardText(text) {
        assertWindow();
        if (text.includes("\0")) throw new Error("Clipboard text contains NUL");
        const bytes = encoder.encode(text + "\0");
        return status(s.ys_host_clipboard_write(h, bytes, bytes)) === 1;
      },
      readClipboardImage() {
        assertWindow();
        const dataHandle = s.ys_host_clipboard_read_png(h);
        if (!dataHandle) return null;
        const data = new Resource(dataHandle);
        try {
          const bytes = new Uint8Array(status(s.ys_bytes_size(data.handle)));
          if (bytes.length) status(s.ys_bytes_copy(data.handle, bytes, bytes));
          return bytes;
        } finally {
          data.delete();
        }
      },
      writeClipboardImage(png) {
        assertWindow();
        return status(s.ys_host_clipboard_write_png(h, png, png)) === 1;
      },
      readClipboardHtml() {
        assertWindow();
        const dataHandle = s.ys_host_clipboard_read_html(h);
        if (!dataHandle) return null;
        const data = new Resource(dataHandle);
        try {
          const bytes = new Uint8Array(status(s.ys_bytes_size(data.handle)));
          if (bytes.length) status(s.ys_bytes_copy(data.handle, bytes, bytes));
          return decoder.decode(bytes);
        } finally {
          data.delete();
        }
      },
      writeClipboardRich(text, html) {
        assertWindow();
        if (text.includes("\0") || html.includes("\0"))
          throw new Error("Clipboard content contains NUL");
        const plain = encoder.encode(text + "\0"),
          markup = encoder.encode(html + "\0");
        return status(s.ys_host_clipboard_write_rich(h, plain, plain, markup, markup)) === 1;
      },
      writeClipboardSecret(text) {
        assertWindow();
        if (text.includes("\0")) throw new Error("Clipboard text contains NUL");
        const bytes = encoder.encode(text + "\0");
        return status(s.ys_host_clipboard_write_secret(h, bytes, bytes)) === 1;
      },
      forgetClipboardSecret() {
        assertWindow();
        status(s.ys_host_clipboard_forget_secret(h));
      },
      clipboardHoldsSecret() {
        assertWindow();
        return status(s.ys_host_clipboard_holds_secret(h)) === 1;
      },
      capture(value) {
        assertWindow();
        status(s.ys_host_capture(h, +value));
      },
      relativeMouse(value) {
        assertWindow();
        status(s.ys_host_relative_mouse(h, +value));
      },
      dispose() {
        if (!h) return;
        // Children first: SDL destroys them with this window.
        const errors: unknown[] = [];
        for (const child of childrenOf.get(window) ?? [])
          try {
            child.dispose();
          } catch (error) {
            errors.push(error);
          }
        // The output texture's handle holds the host: release it first.
        output?.dispose();
        output = null;
        status(app ? s.ys_window_destroy(h) : s.ys_host_close(h));
        // A child that could not close itself was closed with this window.
        for (const child of childrenOf.get(window) ?? []) closedWithParent.get(child)?.();
        forget();
        if (errors.length) throw new AggregateError(errors, "Native child window cleanup failed");
        checkGeometryFailure();
      },
    };
    /** Drops this window's local state once its native handle is closed. */
    function forget() {
      if (!h) return;
      output?.dispose();
      output = null;
      app?.forget(h);
      h = 0;
      windows.delete(window);
      linkParent(window, null);
      workerImport?.close();
      workerImport = null;
      geometryCallback?.close();
      geometryCallback = null;
      frameCallback?.close();
      frameCallback = null;
    }
    closedWithParent.set(window, () => {
      for (const child of childrenOf.get(window) ?? []) closedWithParent.get(child)?.();
      forget();
    });
    linkParent(window, parent);
    windows.add(window);
    windowHandles.set(window, () => {
      assertWindow();
      return h;
    });
    app?.adopt(h, window);
    try {
      window.poll();
      return window;
    } catch (initializationError) {
      try {
        window.dispose();
      } catch (cleanupError) {
        throw new AggregateError(
          [initializationError, cleanupError],
          "Native window initialization and rollback failed",
        );
      }
      throw initializationError;
    }
  }
  /** Reads queued events through `take` (ys_host_event or ys_app_event). */
  function drainEvents(
    take: (values: Float64Array, text: Uint8Array) => number,
  ): NativeSkiaEvent[] {
    const events: NativeSkiaEvent[] = [];
    for (;;) {
      const values = new Float64Array(16);
      let text = new Uint8Array(256);
      let result = status(take(values, text));
      if (!result) break;
      if (result === 2) {
        text = new Uint8Array(requiredNumberAt(values, 12, "Skia native output"));
        result = status(take(values, text));
      }
      if (result !== 1) throw new Error("Native event changed during transfer");
      events.push({
        values,
        text: decoder.decode(text.subarray(0, requiredNumberAt(values, 12, "Skia native output"))),
      });
    }
    return events;
  }
  const windowKinds = { normal: 0, utility: 4, menu: 8, tooltip: 16 } as const;
  /** An app of many windows sharing one Skia context and one event queue
   *  (metal.mm MetalApp). One per process, beside no `createWindow` window.
   *  `failureStage` as `createWindow`'s, applied to each window (5: test hooks). */
  function createApp(failureStage = 0): NativeSkiaApp {
    live();
    // Its windows share one queue, so the instrument is the app's.
    let a = allocated(s.ys_app_create(failureStage, gpuTimeRequested() ? 1 : 0));
    const members = new Map<number, NativeSkiaWindow>();
    const membership: NativeAppMembership = {
      adopt: (handle, window) => void members.set(handle, window),
      forget: (handle) => void members.delete(handle),
    };
    const statusValues = new Float64Array(3);
    // As many pairs as the passive link's ring holds (native_loop.rs).
    const vsyncValues = new Float64Array(512 * 2);
    const frameValues = new Float64Array(4);
    function assertApp() {
      live();
      if (!a) throw new Error("Native app disposed");
    }
    const empty = new Uint8Array(0);
    function menuTestHooks(): NativeAppMenuTestHooks {
      const input = (value: unknown) => encoder.encode(JSON.stringify(value));
      return {
        snapshot() {
          assertApp();
          let out = new Uint8Array(4096);
          let result = status(s.ys_app_menu_test(a, 1, empty, empty, out, out));
          if (result === 3) {
            out = new Uint8Array(new DataView(out.buffer).getUint32(0, true));
            result = status(s.ys_app_menu_test(a, 1, empty, empty, out, out));
          }
          if (result !== 1) throw new Error("Native menu snapshot changed during transfer");
          const end = out.indexOf(0);
          return decoder.decode(out.subarray(0, end < 0 ? out.length : end));
        },
        choose(path) {
          assertApp();
          const bytes = input(path);
          return status(s.ys_app_menu_test(a, 2, bytes, bytes, empty, empty)) === 1;
        },
        press(key) {
          assertApp();
          const bytes = input({
            window: handleOfWindow(key.window),
            scancode: key.scancode,
            keyCode: key.keyCode,
            characters: key.characters,
            modifiers: key.modifiers,
            sdlOnly: key.sdlOnly === true,
          });
          status(s.ys_app_menu_test(a, 3, bytes, bytes, empty, empty));
        },
      };
    }
    const app: NativeSkiaApp = {
      createWindow(options) {
        assertApp();
        const parent = options.parent ? handleOfWindow(options.parent) : 0;
        const kind = options.kind ?? "normal";
        if ((kind === "menu" || kind === "tooltip") && !options.parent)
          throw new Error(`A ${kind} window needs a parent`);
        const flags =
          (options.borderless ? 1 : 0) |
          (options.resizable ? 2 : 0) |
          windowKinds[kind] |
          (options.hidden ? 32 : 0) |
          (options.seeThrough ? 64 : 0) |
          (options.takesKeyboard === false ? 128 : 0);
        const handle = allocated(
          s.ys_window_create(
            a,
            options.width,
            options.height,
            flags,
            parent,
            options.offset?.x ?? 0,
            options.offset?.y ?? 0,
          ),
        );
        return adoptWindow(handle, failureStage === 5, membership, options.parent ?? null);
      },
      events() {
        assertApp();
        return drainEvents((values, text) => s.ys_app_event(a, values, values, text, text)).map(
          (event) => {
            const handle = requiredNumberAt(event.values, 15, "Skia native event window");
            return { ...event, window: handle === 0 ? null : (members.get(handle) ?? null) };
          },
        );
      },
      pending() {
        assertApp();
        const count = s.ys_app_pending(a);
        status(count);
        return count;
      },
      vsyncs(newest = vsyncValues.length / 2) {
        assertApp();
        const values = vsyncValues.subarray(0, Math.min(vsyncValues.length, newest * 2));
        const count = status(s.ys_loop_vsyncs(values, values));
        const vsyncs: NativeVsync[] = [];
        for (let index = 0; index < count; index++)
          vsyncs.push({
            vsync: requiredNumberAt(vsyncValues, index * 2, "Skia native vsync"),
            target: requiredNumberAt(vsyncValues, index * 2 + 1, "Skia native vsync"),
          });
        return vsyncs;
      },
      presents() {
        assertApp();
        const presents: NativePresent[] = [];
        for (;;) {
          const count = s.ys_loop_presents(vsyncValues, vsyncValues);
          status(count);
          for (let index = 0; index < count; index++)
            presents.push({
              committed: requiredNumberAt(vsyncValues, index * 2, "Skia native present"),
              shown: requiredNumberAt(vsyncValues, index * 2 + 1, "Skia native present"),
            });
          if (count * 2 < vsyncValues.length) return presents;
        }
      },
      mediaNow() {
        assertApp();
        return s.ys_loop_now();
      },
      frame() {
        assertApp();
        const count = status(s.ys_loop_frame(frameValues, frameValues));
        const value = (index: number) =>
          index < count ? requiredNumberAt(frameValues, index, "Skia native frame tick") : 0;
        return {
          generation: value(0),
          vsync: value(1),
          target: value(2),
          held: value(3) !== 0,
        };
      },
      installLoopWait(wake) {
        assertApp();
        return installIdleWait(wake);
      },
      status() {
        assertApp();
        status(s.ys_app_poll(a, statusValues, statusValues));
        return {
          dark: requiredNumberAt(statusValues, 0, "Skia native app status") !== 0,
          reducedMotion: requiredNumberAt(statusValues, 1, "Skia native app status") !== 0,
          active: requiredNumberAt(statusValues, 2, "Skia native app status") !== 0,
        };
      },
      setCursor(cursor) {
        assertApp();
        const result =
          cursor.type === "image"
            ? s.ys_app_cursor(
                a,
                0,
                cursor.rgba,
                cursor.rgba,
                cursor.width,
                cursor.height,
                cursor.hotX,
                cursor.hotY,
              )
            : s.ys_app_cursor(
                a,
                cursor.type === "hidden" ? -1 : cursor.id,
                empty,
                empty,
                0,
                0,
                0,
                0,
              );
        status(result);
        return result === 1;
      },
      replyTerminate(allow) {
        assertApp();
        const answered = s.ys_app_reply_terminate(a, allow ? 1 : 0);
        status(answered);
        return answered;
      },
      setMenu(description) {
        assertApp();
        const bytes = encoder.encode(description);
        status(s.ys_app_set_menu(a, bytes, bytes));
      },
      ...(failureStage === 5 ? { menuTestHooks: menuTestHooks() } : {}),
      dispose() {
        if (!a) return;
        const errors: unknown[] = [];
        for (const window of members.values())
          try {
            window.dispose();
          } catch (error) {
            errors.push(error);
          }
        if (errors.length) throw new AggregateError(errors, "Native app window cleanup failed");
        status(s.ys_app_close(a));
        a = 0;
        apps.delete(app);
      },
    };
    apps.add(app);
    return app;
  }
  function rectAt(values: Float64Array, at: number): NativeScreenRect {
    return {
      x: requiredNumberAt(values, at, "Skia native rect"),
      y: requiredNumberAt(values, at + 1, "Skia native rect"),
      width: requiredNumberAt(values, at + 2, "Skia native rect"),
      height: requiredNumberAt(values, at + 3, "Skia native rect"),
    };
  }
  function handleOfWindow(window: NativeSkiaWindow): number {
    const handle = windowHandles.get(window);
    if (!handle) throw new Error("Foreign native window");
    return handle();
  }
  const effects: SkiaEffectMeshBackend = {
    program(vertex, fragment) {
      if (vertex.includes("\0") || fragment.includes("\0"))
        throw new Error("Effect program contains NUL");
      return new Resource(s.ys_effect_program(vertex, fragment));
    },
    buffer(canvas, vertices) {
      return new Resource(s.ys_effect_buffer(handle(canvas), vertices, vertices));
    },
    draw(canvas, program, buffer, parameters, image, noise, additive) {
      status(
        s.ys_effect_draw(
          handle(canvas),
          handle(program),
          handle(buffer),
          parameters,
          parameters,
          handle(image),
          handle(noise),
          +additive,
        ),
      );
    },
  };
  /** The picked paths a finished file panel reports, `{"paths":[...]}`. */
  function panelPaths(bytes: Uint8Array): string[] {
    const end = bytes.indexOf(0);
    const parsed: unknown = JSON.parse(
      decoder.decode(bytes.subarray(0, end < 0 ? undefined : end)),
    );
    const paths: unknown =
      parsed && typeof parsed === "object" && "paths" in parsed ? parsed.paths : null;
    if (!Array.isArray(paths) || !paths.every((path) => typeof path === "string"))
      throw new Error("File panel reported malformed paths");
    return paths;
  }
  /** The native idle wait on the main thread (`ys_loop_install`): for an
   *  app (`NativeSkiaApp.installLoopWait`) or a lone window's host (the iOS
   *  app's one full-screen window), whose input wakes it alike. */
  function installIdleWait(wake: () => void): NativeLoopWait {
    if (!bindings.loopWake) throw new Error("this runtime cannot install the native idle wait");
    const callback = bindings.loopWake(wake);
    if (callback.install() !== 1) {
      callback.close();
      throw error();
    }
    const values = new Float64Array(16);
    let closed = false;
    return {
      stats() {
        const count = status(s.ys_loop_stats(values, values));
        const value = (index: number) =>
          index < count ? requiredNumberAt(values, index, "Skia native loop stats") : 0;
        return {
          waits: value(0),
          descriptor: value(1),
          timeout: value(2),
          input: value(3),
          sleptThrough: value(4),
          asleepMs: value(5),
          refused: value(6),
          pending: value(7),
          installed: value(8) !== 0,
          ticks: value(9),
          tickWakes: value(10),
        };
      },
      close() {
        if (closed) return;
        closed = true;
        status(s.ys_loop_uninstall() === 1 ? 1 : -1);
        callback.close();
      },
    };
  }
  return {
    kit,
    effects,
    createWindow,
    createApp,
    /** The native idle wait for a lone window (`createWindow`): see
     *  `NativeSkiaApp.installLoopWait`. Throws, saying why, when the runtime
     *  has no idle-wait hook. */
    installLoopWait(wake: () => void): NativeLoopWait {
      live();
      return installIdleWait(wake);
    },
    /** The host handle of one of this owner's windows: what a file panel
     *  takes to open as a sheet on it (`openFilePanel`'s `host`). */
    windowHandle(window: NativeSkiaWindow): number {
      live();
      return handleOfWindow(window);
    },
    /** Takes over an image the native library made for its caller (a Wayland
     *  client's picture, `ys_wl_image`). */
    adoptImage(image: number): API.SkiaImage {
      live();
      return new Image(allocated(image));
    },
    /** A surface on the GPU, in the Skia context `window` is drawn with. */
    makeGpuSurface(window: NativeSkiaWindow, width: number, height: number): API.SkiaSurface {
      live();
      return makeSurface(allocated(s.ys_surface_gpu(handleOfWindow(window), width, height)));
    },
    /** Starts an Open or Save panel for a JSON request (built by
     *  `sdk/platform/native/macos/file-panels.ts`): a sheet on the window
     *  whose host handle is `host`, or free-standing when it is 0. One panel
     *  at a time; poll `filePanelStatus`. */
    openFilePanel(request: string, host = 0): void {
      live();
      const bytes = encoder.encode(request);
      status(s.ys_host_file_panel_open(host, bytes, bytes));
    },
    /** The showing panel's outcome: `pending`, then the paths picked or
     *  `cancelled`. Reading an outcome frees the slot for the next panel;
     *  throws when no panel was opened. */
    filePanelStatus():
      | { readonly state: "pending" | "cancelled" }
      | { readonly state: "picked"; readonly paths: string[] } {
      live();
      let out = new Uint8Array(16 * 1024);
      for (;;) {
        const value = status(s.ys_host_file_panel_status(out, out));
        if (value === 0) return { state: "pending" };
        if (value === 2) return { state: "cancelled" };
        if (value === 1) return { state: "picked", paths: panelPaths(out) };
        if (value !== 3) throw new Error(`Unknown file panel status ${String(value)}`);
        out = new Uint8Array(new DataView(out.buffer).getUint32(0, true));
      }
    },
    /** Closes the showing panel as if cancelled; false when none shows. */
    cancelFilePanel(): boolean {
      live();
      return status(s.ys_host_file_panel_cancel()) === 1;
    },
    /** Moves an item to the Trash; its path there. */
    trash(path: string): string {
      live();
      const bytes = encoder.encode(path);
      const out = new Uint8Array(64 * 1024);
      const length = status(s.ys_host_trash(bytes, bytes, out, out));
      return decoder.decode(out.subarray(0, length));
    },
    /** Replays GpuAttribution (metal.mm) over a scripted arrival order, for
     * tests: `["span", created, start, end]` or `["frame", id, markerStart,
     * markerEnd, presentStart, presentEnd, flushed, committed]`, seconds. */
    gpuTimeReplay(
      events: readonly (
        | readonly ["span", number, number, number]
        | readonly ["frame", number, number, number, number, number, number, number]
      )[],
    ): NativeGpuFrameTiming[] {
      const input = new Float64Array(events.length * 8);
      events.forEach((event, i) => {
        if (event[0] === "span") input.set([0, event[1], event[2], event[3]], i * 8);
        else
          input.set(
            [1, event[1], event[2], event[3], event[4], event[5], event[6], event[7]],
            i * 8,
          );
      });
      const out = new Float64Array(Math.max(1, events.length) * 7);
      const n = status(s.ys_gpu_time_replay(input, input, events.length, out, out));
      return Array.from({ length: n }, (_, i) => gpuTimingRow(out.subarray(i * 7, i * 7 + 7)));
    },
    get resources() {
      return resources.size;
    },
    get resourceKinds(): Record<string, number> {
      const counts: Record<string, number> = {};
      for (const resource of resources) {
        const kind = resource.resourceKind;
        counts[kind] = (counts[kind] ?? 0) + 1;
      }
      return counts;
    },
    dispose() {
      if (disposed) return;
      const errors: unknown[] = [];
      for (const resource of resources)
        try {
          resource.delete();
        } catch (error) {
          errors.push(error);
        }
      for (const window of windows)
        try {
          window.dispose();
        } catch (error) {
          errors.push(error);
        }
      for (const app of apps)
        try {
          app.dispose();
        } catch (error) {
          errors.push(error);
        }
      if (errors.length) throw new AggregateError(errors, "Native Skia cleanup failed");
      disposed = true;
    },
  };
}
