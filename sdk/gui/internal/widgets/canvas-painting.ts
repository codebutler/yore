// A Canvas that paints: its surface handed to a drawing thread (a Wren
// program's VM worker), where the Paint event's Painter draws immediate-mode.
// The renderer chooses a transferred surface or replay of command frames.
// This is the page's half — when to ask for a frame, the Update/Paint split,
// pacing — and it never sees a pixel.
//
// Frames follow .claude/rules/workers.md:
//   - display-paced (a compositor shows the surface): each frame the thread
//     draws is committed (`workerFrameCommitted`), and the next animated
//     frame waits for the frame callback that follows the commit — so a
//     window nobody presents draws nothing, and is owed a Paint when it is
//     presented again;
//   - self-paced (the browser presents the surface itself): the page's frame
//     clock drives animation, paused while the window is suspended.
// A frame asked for while the previous one is still being handled is
// skipped, not queued: at most one more is remembered.
//
// The renderer drops the surface of a canvas taken out of its window
// (`release`); mounted again, the canvas claims a new one and its picture is
// drawn there (`remounted`). The handlers, the retained picture and a painter
// worker's state are the canvas's, and outlive the surface.
//
// `localStorage["yore.wrench.frameDebug"]="1"` traces every frame
// (`[wrench-frame]`).

import type { Painter } from "../../drawing.ts";
// Loaded for its side effect: it hands Painter's maker to painters.ts.
import "../../drawing.ts";
import { makePainter } from "../painters.ts";
import { effect } from "../../../std/signal.ts";
import { flagLog } from "../../../platform/perf-debug.ts";
import type {
  DrawingAppearance,
  DrawingFrameTiming,
  DrawingSurfaceSize,
  DrawingThread,
} from "../../../platform/drawing/thread.ts";
import { frameStatsEnabled, recordCanvasFrame } from "../../../platform/drawing/frame-stats.ts";
import type { PictureCommand, PixelsSpec } from "../../../platform/drawing/surfaces.ts";
import { canvasModes, type Canvas } from "./canvas.ts";
import { mountedEnvironmentOf } from "../../environment.ts";
import { displayScale } from "../display-scale.ts";

import { Window } from "./window.ts";
import { windowDrawing } from "../window-drawing.ts";
import { pictureThread } from "../picture-thread.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import type { WidgetNode } from "../../widget-kernel.ts";
import { ACCENT_IDS, themePalette } from "../../../platform/theme-palette.ts";
import { Listeners } from "../listeners.ts";

/** What a Canvas's Paint event carries. */
export interface CanvasPaintEvent {
  /** Draws this frame of the canvas's picture (only during this event). */
  readonly painter: Painter;
}

/** What a Canvas's Update event carries. */
export interface CanvasUpdateEvent {
  /** Seconds since the last Update (0 the first time). */
  readonly elapsed: number;
  /** When this frame started, in milliseconds on the desktop's clock. */
  readonly now: number;
}

type Want = "none" | "paint" | "update";

let fixedBackingOf: (canvas: Canvas) => { width: number; height: number } | null = () => null;

/** Canvas tells this module the backing an app fixed (Canvas.backing). */
export function provideFixedBacking(
  read: (canvas: Canvas) => { width: number; height: number } | null,
): void {
  fixedBackingOf = read;
}

/** The backing an app fixed for a canvas (`Canvas.backing`), if any: the
 *  pixels its painter draws in, at density 1 (a test run's painter). */
export function fixedBacking(canvas: Canvas): { width: number; height: number } | null {
  return fixedBackingOf(canvas);
}

const dbg = (...values: unknown[]) => {
  flagLog("yore.wrench.frameDebug", "wrench-frame", ...values);
};

export class CanvasPainting {
  readonly #canvas: Canvas;
  readonly #paints = new Listeners<(e: CanvasPaintEvent) => void>();
  readonly #updates = new Listeners<(e: CanvasUpdateEvent) => void>();
  #thread: DrawingThread | null = null;
  /** The thread came with the handlers, not from the window or the host. */
  #ownThread = false;
  #surface: number | null = null;
  #size: DrawingSurfaceSize | null = null;
  #displayPaced = false;
  #animate = false;
  #frame = 0;
  /** Where the current frame is: nothing running, Update running, Paint running. */
  #phase: "idle" | "update" | "paint" = "idle";
  #committed = false;
  #pending: Want = "none";
  /** What was asked for while the canvas was between two parents. */
  #owed: Want = "none";
  #lastUpdate: number | null = null;
  #tick: (() => void) | null = null;
  #window: Window | null = null;
  /** What the claimed surface subscribed to. */
  #cleanups: (() => void)[] = [];
  #warned = false;
  /** A retained picture drawn whole in the thread instead of Paint events
   *  (a Shape's figure), when set. */
  #picture: readonly PictureCommand[] | null = null;
  /** The thread runs the Update and Paint handlers itself (a TypeScript
   *  app's painter worker): frames are asked of it, not fired here. */
  #remote = false;
  /** The backing the app fixed before the surface was handed over
   *  (`Canvas.backing`): the surface keeps that pixel size, and the painter
   *  draws in those pixels at density 1, whatever the box's size. */
  #fixed: { readonly width: number; readonly height: number } | null = null;
  #owned: (() => void) | null = null;
  /** A designer preview may paint this surface in a different mode from the desktop. */
  #previewColorScheme: "light" | "dark" | null = null;
  /** Frame stats (platform/drawing/frame-stats.ts), kept only with its flag
   *  (nothing below is touched while it is off):
   *  when the running frame was first wanted and sent, when the next one
   *  was first wanted, and how many refreshes folded into the running one. */
  #askedAt = 0;
  #sentAt = 0;
  #nextAskedAt: number | null = null;
  #skipped = 0;
  /** Asks for the picture (`refresh`, a resize, the first attach), counted;
   *  the ask the running Paint answers; the last ask a finished Paint
   *  answered. `whenPainted` waits for the last one to reach the first. */
  #asks = 0;
  #paintingAsk = 0;
  #paintedAsk = 0;
  /** The last ask whose Paint is on screen (two display frames after it
   *  finished), and whether that wait is running. */
  #presentedAsk = 0;
  #presenting = false;
  #painted: (() => void)[] = [];

  constructor(canvas: Canvas) {
    this.#canvas = canvas;
  }

  get animating(): boolean {
    return this.#animate;
  }

  onPaint(handler: (e: CanvasPaintEvent) => void, thread: DrawingThread | undefined): void {
    this.#paints.add(handler);
    if (thread && !this.#thread) {
      this.#thread = thread;
      this.#ownThread = true;
    }
    this.#claim();
  }

  onUpdate(handler: (e: CanvasUpdateEvent) => void): void {
    this.#updates.add(handler);
  }

  /** Hand the surface, and the Update and Paint handlers with it, to a
   *  thread that runs them (a painter worker). `release` ends that thread
   *  when the canvas goes. */
  remote(thread: DrawingThread, release: () => void): void {
    if (this.#thread || this.#paints.size) throw new Error("Canvas: it already paints");
    this.#thread = thread;
    this.#ownThread = true;
    this.#remote = true;
    this.#owned = release;
    this.#claim();
  }

  animate(on: boolean): void {
    if (this.#animate === on) return;
    this.#animate = on;
    this.#lastUpdate = null;
    if (on) this.#request("update");
  }

  refresh(): void {
    this.#asks++;
    this.#request("paint");
  }

  /** Resolves once the canvas has caught up: a Paint has finished that
   *  answers every ask so far (refresh, resize, the first attach), including
   *  any made after this call before it settles. */
  whenPainted(): Promise<void> {
    // A retained picture is drawn whole by its thread, with no Paint to wait for.
    if (this.#picture) return Promise.resolve();
    if (this.#asks > 0 && this.#presentedAsk >= this.#asks && this.#phase === "idle")
      return Promise.resolve();
    const wait = new Promise<void>((resolve) => this.#painted.push(resolve));
    // Painted but not on screen yet: wait for that, not for another Paint.
    if (this.#caughtUp()) this.#present();
    return wait;
  }

  #caughtUp(): boolean {
    return (
      this.#asks > 0 &&
      this.#paintedAsk >= this.#asks &&
      this.#phase === "idle" &&
      this.#pending === "none"
    );
  }

  previewColorScheme(mode: "light" | "dark" | null): void {
    if (this.#previewColorScheme === mode) return;
    this.#previewColorScheme = mode;
    if (this.#surface === null) return;
    const thread = this.#thread;
    if (!thread) throw new TypeError("Canvas: a claimed surface needs a drawing thread");
    thread.appearance(this.#surface, this.#appearance());
    this.#request("paint");
  }

  /** Show a whole retained picture, drawn in the thread (and again after a
   *  resize or a theme change, which resolve its colours anew). With no
   *  thread of its own or its window's program's (design time, a
   *  main-thread VM), the desktop's shared picture worker draws it. */
  picture(commands: readonly PictureCommand[]): void {
    this.#picture = commands;
    if (!this.#claim()) this.#request("paint");
  }

  /** What the canvas shows now, as straight RGBA at its pixel size: read by
   *  the thread that draws it, after the frames already asked for. */
  read(): Promise<PixelsSpec> {
    if (this.#surface === null)
      return Promise.reject(new Error("Canvas: nothing is drawn on it yet"));
    if (!this.#thread?.read)
      return Promise.reject(new Error("Canvas: its drawing thread cannot read pixels back"));
    return this.#thread.read(this.#surface);
  }

  /** The retained picture shown (or about to be), if any (test harnesses). */
  shownPicture(): readonly PictureCommand[] | null {
    return this.#picture;
  }

  #sendPicture(): void {
    const picture = this.#picture;
    if (this.#surface === null || !picture) return;
    const frame = ++this.#frame;
    const thread = this.#thread;
    if (!thread) throw new TypeError("Canvas: a claimed picture needs a drawing thread");
    thread.picture(this.#surface, frame, picture);
    dbg(`picture frame=${String(frame)} (${String(picture.length)} steps)`);
  }

  /** The canvas's box changed (CSS pixels). */
  resized(width: number, height: number): void {
    if (!(width > 0 && height > 0)) return;
    if (this.#surface === null) this.#fixed = fixedBackingOf(this.#canvas);
    if (this.#fixed) {
      // The pixels are the app's; the box only scales them.
      this.#size ??= { ...this.#fixed, density: 1 };
      this.#claim();
      return;
    }
    const density = this.#density();
    const next = { width, height, density };
    const same =
      this.#size &&
      this.#size.width === width &&
      this.#size.height === height &&
      this.#size.density === density;
    this.#size = next;
    if (!this.#claim() && this.#surface !== null && !same) {
      const thread = this.#thread;
      if (!thread) throw new TypeError("Canvas: resizing a claimed surface needs a drawing thread");
      thread.resize(this.#surface, next);
      this.#asks++;
      this.#request("paint");
    }
  }

  /** The display is ready for the next frame (display-paced surfaces). */
  frameDue(): void {
    if (this.#animate) this.#request("update");
  }

  /** The renderer dropped the surface with the canvas: let the thread's end
   *  of it go, and forget the frame that was on its way there (whoever waits
   *  for it waits no longer). */
  release(): void {
    for (const fn of this.#cleanups.splice(0)) fn();
    this.#densityWatched = false;
    this.#tick?.();
    this.#tick = null;
    const surface = this.#surface;
    if (surface === null) return;
    this.#surface = null;
    this.#phase = "idle";
    this.#pending = this.#owed = "none";
    this.#committed = false;
    this.#lastUpdate = null;
    this.#window = null;
    this.#nextAskedAt = null;
    this.#skipped = 0;
    this.#thread?.detach(surface);
    // A window's or the host's thread is looked up again where it is next shown.
    if (!this.#ownThread) this.#thread = null;
    for (const resolve of this.#painted.splice(0)) resolve();
    dbg(`release surface=${String(surface)}`);
  }

  /** The canvas is in a window again. */
  remounted(): void {
    // Laid out at the size it had, it may hear no resize to claim from.
    if (this.#surface === null && this.#size && !this.#fixed)
      this.#size = { ...this.#size, density: this.#density() };
    if (this.#claim()) return;
    const owed = this.#owed;
    this.#owed = "none";
    if (owed !== "none") this.#request(owed);
  }

  dispose(): void {
    // Nothing will be painted: no one waits for it.
    for (const resolve of this.#painted.splice(0)) resolve();
    this.release();
    this.#owned?.();
    this.#owned = null;
  }

  #density(): number {
    // A window moved to a display of another scale draws at its density:
    // the backing is remade when the display changes.
    if (!this.#densityWatched) {
      const environment = mountedEnvironmentOf(this.#canvas);
      if (environment) {
        this.#densityWatched = true;
        this.#cleanups.push(
          environment.services.geometry.subscribe(() => {
            const size = this.#size;
            if (size && !this.#fixed && size.density !== displayScale(this.#canvas))
              this.resized(size.width, size.height);
          }),
        );
      }
    }
    return displayScale(this.#canvas);
  }
  #densityWatched = false;

  /** Hand the surface over once there is a thread, a painter and a size.
   *  True when it did so now. */
  #claim(): boolean {
    if (this.#surface !== null || (!this.#paints.size && !this.#picture && !this.#remote))
      return false;
    const size = this.#size;
    if (!size || this.#canvas.lifecycle !== "mounted") return false;
    // The thread the handler came with, else the window's program's; a
    // picture with neither is drawn by the host's picture thread.
    this.#thread ??=
      windowDrawing(this.#canvas) ?? (this.#picture && !this.#paints.size ? pictureThread() : null);
    if (!this.#thread) {
      // A program with no thread of its own (a main-thread VM) cannot draw:
      // say so once, where a developer looks, and leave the canvas blank.
      if (!this.#warned)
        console.warn("[canvas] this program has no drawing thread; its Paint never runs.");
      this.#warned = true;
      return false;
    }
    const transfer = canvasModes(this.#canvas).beginDrawing(
      Math.max(1, Math.round(size.width * size.density)),
      Math.max(1, Math.round(size.height * size.density)),
    );
    this.#displayPaced = transfer.displayPaced;
    // A canvas that only shows a retained picture is drawn in software: no
    // WebGL context of its own (thread.ts's DrawingSurfaceOptions). So is one
    // whose owner asked (paper: print content).
    const software =
      (!!this.#picture && !this.#paints.size && !this.#remote) ||
      canvasModes(this.#canvas).drawsInSoftware();
    // An answer about a surface released since is not about the next one.
    let surface: number | null = null;
    const current = () => surface === null || this.#surface === surface;
    surface = this.#surface = this.#thread.attach(
      transfer,
      size,
      this.#appearance(),
      {
        picture: (value) => {
          if (current()) canvasModes(this.#canvas).drawingPicture(value);
        },
        committed: () => {
          if (!current()) return;
          this.#committed = true;
          // The browser presents a self-paced surface itself: nothing to report.
          if (this.#displayPaced) canvasModes(this.#canvas).workerFrameCommitted();
        },
        idle: (timing) => {
          if (current()) this.#idle(timing);
        },
      },
      { software },
    );
    const prefs = widgetKernel(this.#canvas).environment?.services.preferences;
    if (prefs)
      this.#cleanups.push(
        prefs.subscribe(() => {
          if (this.#surface === null) return;
          const thread = this.#thread;
          if (!thread) throw new TypeError("Canvas: a claimed surface needs a drawing thread");
          thread.appearance(this.#surface, this.#appearance());
          // A theme colour now paints differently: the same state, redrawn.
          this.#request("paint");
        }),
      );
    this.#window = this.#findWindow();
    if (this.#window && !this.#displayPaced) {
      const win = this.#window;
      const stop = effect(() => {
        if (!win.isSuspended() && this.#animate && this.#phase === "idle") this.#schedule();
      });
      this.#cleanups.push(stop);
    }
    dbg(
      `attach surface=${String(this.#surface)} ${String(size.width)}x${String(size.height)}@${String(size.density)} displayPaced=${String(this.#displayPaced)}`,
    );
    this.#asks++;
    this.#request(this.#animate ? "update" : "paint");
    return true;
  }

  #findWindow(): Window | null {
    for (let n = this.#canvas.parent; n; n = n.parent) if (n instanceof Window) return n;
    return null;
  }

  /** The scheme the canvas's subtree paints in (`Widget.colorScheme` on it or
   *  an ancestor), as the rest of that subtree does; none: the desktop's. */
  #subtreeColorScheme(): "light" | "dark" | null {
    for (let n: WidgetNode | null = this.#canvas; n; n = n.parent) {
      const mode = widgetKernel(n).state.paint.colorScheme;
      if (mode) return mode;
    }
    return null;
  }

  #appearance(): DrawingAppearance {
    const prefs = widgetKernel(this.#canvas).environment?.services.preferences.read();
    if (!prefs) throw new Error("Canvas: painting needs a mounted canvas");
    const mode = this.#previewColorScheme ?? this.#subtreeColorScheme() ?? prefs.colorScheme;
    if (mode === prefs.colorScheme) return { colorScheme: mode, palette: prefs.palette };
    const accent = ACCENT_IDS.find((id) =>
      themePalette(prefs.colorScheme, id).accent.rgb.every(
        (channel, index) => channel === prefs.palette.accent.rgb[index],
      ),
    );
    return { colorScheme: mode, palette: accent ? themePalette(mode, accent) : prefs.palette };
  }

  #now(): number {
    return widgetKernel(this.#canvas).environment?.services.scheduler.now() ?? Date.now();
  }

  #request(want: Want): void {
    if (this.#surface === null) return;
    // Between two parents: `remounted` asks, if the surface stays.
    if (this.#canvas.lifecycle !== "mounted") {
      if (want === "update" || this.#owed === "none") this.#owed = want;
      return;
    }
    if (this.#picture) {
      this.#sendPicture();
      return;
    }
    if (this.#phase !== "idle") {
      if (want === "update" || this.#pending === "none") this.#pending = want;
      if (frameStatsEnabled()) {
        this.#nextAskedAt ??= performance.now();
        this.#skipped++;
      }
      dbg(`skip ${want} (frame ${String(this.#frame)} running)`);
      return;
    }
    this.#committed = false;
    ++this.#frame;
    if (frameStatsEnabled()) {
      this.#askedAt = this.#nextAskedAt ?? performance.now();
      this.#nextAskedAt = null;
    }
    if (want === "update" && (this.#updates.size || this.#remote)) {
      const now = this.#now();
      const elapsed = this.#lastUpdate === null ? 0 : (now - this.#lastUpdate) / 1000;
      this.#lastUpdate = now;
      // Paint follows once the thread has run Update (`#idle`), so state
      // changes land before the frame is drawn and one frame is in flight.
      this.#phase = "update";
      const e: CanvasUpdateEvent = { elapsed, now };
      if (this.#remote) {
        const thread = this.#thread;
        if (!thread?.frame)
          throw new TypeError("Canvas: a remote drawing thread needs frame dispatch");
        thread.frame(this.#surface, { kind: "update", ...e });
      } else for (const fn of this.#updates.values()) fn(e);
      dbg(`update frame=${String(this.#frame)}`);
      return;
    }
    this.#paint();
  }

  #paint(): void {
    this.#phase = "paint";
    this.#paintingAsk = this.#asks;
    if (frameStatsEnabled()) this.#sentAt = performance.now();
    const size = this.#size;
    const surface = this.#surface;
    if (!size || surface === null)
      throw new TypeError("Canvas: painting requires a sized, claimed surface");
    if (this.#remote) {
      const thread = this.#thread;
      if (!thread?.frame)
        throw new TypeError("Canvas: a remote drawing thread needs frame dispatch");
      thread.frame(surface, { kind: "paint", frame: this.#frame, size });
    } else {
      const painter = makePainter(surface, this.#frame, size.width, size.height, size.density);
      const e: CanvasPaintEvent = { painter };
      for (const fn of this.#paints.values()) fn(e);
    }
    dbg(`paint frame=${String(this.#frame)}`);
  }

  /** The thread finished a piece of work: Update's (paint next) or Paint's
   *  (the frame is done, drawn or not). */
  #idle(timing?: DrawingFrameTiming): void {
    if (this.#phase === "idle") return;
    if (this.#phase === "update") {
      if (this.#surface !== null) this.#paint();
      return;
    }
    this.#phase = "idle";
    if (frameStatsEnabled()) {
      // Folded refreshes count against the frame that was running.
      const skipped = this.#skipped - (this.#pending !== "none" ? 1 : 0);
      recordCanvasFrame({
        canvas: this.#canvas.id,
        askedAt: this.#askedAt,
        sentAt: this.#sentAt,
        doneAt: performance.now(),
        messageMs: timing?.messageMs ?? null,
        runMs: timing?.runMs ?? null,
        flushMs: timing?.flushMs ?? null,
        flushed: this.#committed,
        skipped: Math.max(0, skipped),
        displayPaced: this.#displayPaced,
      });
    }
    this.#skipped = 0;
    dbg(`done frame=${String(this.#frame)} committed=${String(this.#committed)}`);
    this.#paintedAsk = this.#paintingAsk;
    // Caught up with every ask (a resize after the call clears the surface,
    // so the Paint it asks for is waited for too).
    if (this.#painted.length && this.#paintedAsk >= this.#asks && this.#pending === "none")
      this.#present();
    if (this.#pending !== "none") {
      const want = this.#pending;
      this.#pending = "none";
      this.#request(want);
      return;
    }
    // A display-paced frame that reached the surface is followed by a frame
    // callback (`frameDue`); anything else waits on the page's clock.
    if (this.#animate && !(this.#displayPaced && this.#committed)) this.#schedule();
  }

  /** Resolves `waiters` once the frame just drawn is on screen: a worker's
   *  canvas shows a commit at the next display frame, not when the worker
   *  says it is done (a print in between finds the canvas empty). */
  #present(): void {
    if (this.#presenting) return;
    this.#presenting = true;
    const ask = this.#paintedAsk;
    const done = () => {
      this.#presenting = false;
      this.#presentedAsk = Math.max(this.#presentedAsk, ask);
      // An ask made meanwhile is waited for by its own Paint.
      if (this.#presentedAsk >= this.#asks)
        for (const resolve of this.#painted.splice(0)) resolve();
      else if (this.#painted.length && this.#caughtUp()) this.#present();
    };
    const scheduler = widgetKernel(this.#canvas).environment?.services.scheduler;
    if (!scheduler) {
      done();
      return;
    }
    scheduler.frame(() => scheduler.frame(done));
  }

  #schedule(): void {
    if (this.#tick || !this.#animate) return;
    if (!this.#displayPaced && this.#window?.isSuspended()) return;
    const scheduler = widgetKernel(this.#canvas).environment?.services.scheduler;
    if (!scheduler) return;
    const cancel = scheduler.frame(() => {
      this.#tick = null;
      if (!this.#displayPaced && this.#window?.isSuspended()) return;
      this.#request("update");
    });
    this.#tick = cancel;
  }
}
