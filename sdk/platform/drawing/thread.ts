// A drawing thread runs application Paint handlers. DOM hands its surface to
// that thread, and browser Skia leases it one whose frames come back as
// snapshots; a renderer that can do neither receives whole pictures and
// replays them during presentation. Every transport shares commit and
// frame-callback pacing.
//
// Closed values only: sizes, a colour snapshot, callbacks.

import type { CanvasWorkerTransfer } from "../renderer/canvas-values-contract.ts";
import type { ThemePalette } from "../theme-palette.ts";
import type { PictureCommand, PixelsSpec } from "./surfaces.ts";
import type { PainterCommand } from "./recording-surface.ts";
import type { JsonValue } from "../../std/json-value.ts";

/** A surface's size: CSS pixels and the device scale under them. */
export interface DrawingSurfaceSize {
  readonly width: number;
  readonly height: number;
  readonly density: number;
}

/** What a theme colour resolves to on this desktop right now. */
export interface DrawingAppearance {
  readonly colorScheme: "light" | "dark";
  readonly palette: ThemePalette;
}

/** The renderer chooses direct ownership or a stream of complete pictures. */
export type DrawingTarget =
  | CanvasWorkerTransfer
  | { readonly type: "drawing-command-stream"; readonly displayPaced: true };

export interface DrawingPicture {
  readonly frame: number;
  readonly size: DrawingSurfaceSize;
  readonly appearance: DrawingAppearance;
  readonly picture: readonly PictureCommand[];
}

/** What the thread tells the canvas about its surface. */
export interface DrawingSurfaceEvents {
  /** A frame drawn there reached the surface (display-paced surfaces only):
   *  the canvas's `workerFrameCommitted()`. */
  committed(): void;
  picture(value: DrawingPicture): void;
  /** The thread finished a piece of work (an event handler ran): a frame
   *  the canvas asked for is done, drawn or not. A thread that times its
   *  frames says how long this one took. */
  idle(timing?: DrawingFrameTiming): void;
}

/** A drawing thread's own timing of one frame (painter-worker-runtime.ts):
 *  the program's messages handled since its previous frame, the handlers,
 *  and the surface flush (which submits GPU work and does not wait for it). */
export interface DrawingFrameTiming {
  readonly messageMs: number;
  readonly runMs: number;
  readonly flushMs: number;
}

/** A frame the canvas asks a thread that runs its own handlers for. */
export type DrawingFrame =
  | { readonly kind: "update"; readonly elapsed: number; readonly now: number }
  | { readonly kind: "paint"; readonly frame: number; readonly size: DrawingSurfaceSize };

/** What a page tells the worker that holds its surfaces. */
export type SurfaceRequest =
  | {
      readonly type: "surface";
      readonly op: "attach";
      readonly surface: number;
      readonly target: DrawingTarget;
      readonly size: DrawingSurfaceSize;
      readonly appearance: DrawingAppearance;
      /** The site's root URL (CanvasKit, fonts): a Blob worker has none. */
      readonly root: string;
      /** Trace the drawing (yore.wrench.frameDebug): a worker has no storage. */
      readonly trace?: boolean;
      /** CanvasKit as the page compiled it (kit-module.ts), when it has: the
       *  worker instantiates it rather than fetching and compiling its own. */
      readonly kitModule?: WebAssembly.Module;
      /** Draw it in software (`DrawingSurfaceOptions.software`). */
      readonly software?: boolean;
    }
  | {
      readonly type: "surface";
      readonly op: "resize";
      readonly surface: number;
      readonly size: DrawingSurfaceSize;
    }
  | {
      readonly type: "surface";
      readonly op: "appearance";
      readonly surface: number;
      readonly appearance: DrawingAppearance;
    }
  | { readonly type: "surface"; readonly op: "detach"; readonly surface: number }
  | {
      readonly type: "surface";
      readonly op: "picture";
      readonly surface: number;
      readonly frame: number;
      readonly picture: readonly PictureCommand[];
    }
  | {
      /** Read what the surface shows now, answered with `request`. */
      readonly type: "surface";
      readonly op: "read";
      readonly surface: number;
      readonly request: number;
    };

/** How a surface is drawn. */
export interface DrawingSurfaceOptions {
  /** Draw in software, with no WebGL context: for a surface that only ever
   *  shows a retained picture (a Shape's figure or line).
   *  A browser keeps only so many WebGL contexts alive and silently loses the
   *  oldest past that, so a form of many small pictures cannot each have one. */
  readonly software?: boolean;
}

export interface DrawingThread {
  /** Present when the thread draws nothing: why (a packaged app's Wren worker
   *  has no drawing surface). A canvas refuses a Paint handler with it and
   *  never hands its surface over. */
  readonly unavailable?: string;
  /** Hand a canvas's surface to the thread. Returns the id its painters name. */
  attach(
    transfer: DrawingTarget,
    size: DrawingSurfaceSize,
    appearance: DrawingAppearance,
    events: DrawingSurfaceEvents,
    options?: DrawingSurfaceOptions,
  ): number;
  resize(surface: number, size: DrawingSurfaceSize): void;
  /** Draw a whole retained picture as frame `frame` of the surface (a
   *  Shape's figure): no program code runs; `committed` follows. */
  picture(surface: number, frame: number, picture: readonly PictureCommand[]): void;
  appearance(surface: number, appearance: DrawingAppearance): void;
  /** Present when the thread can read back: what the surface shows now, as
   *  straight RGBA at its pixel size, after every request sent before it (a
   *  picture just sent is in it). Rejects for a surface it does not hold. */
  read?(surface: number): Promise<PixelsSpec>;
  detach(surface: number): void;
  /** Present when the thread can record: a surface on the thread whose
   *  frames are kept as PainterCommands instead of drawn (a test reads what a
   *  Paint handler drew; a painter made for it is sent to the program as
   *  usual). Images are kept with their bytes. Returns the id its painters
   *  name. */
  record?(): number;
  /** End frame `frame` of a recording surface (its painter draws no more)
   *  and answer what it drew. Ask once the Paint that drew it has run. */
  recorded?(surface: number, frame: number): Promise<readonly PainterCommand[]>;
  /** Present when the thread runs the canvas's Update and Paint itself (a
   *  TypeScript app's painter worker): the canvas asks for each frame here
   *  instead of firing handlers of its own, and hears `idle` when the
   *  thread has run it. */
  frame?(surface: number, frame: DrawingFrame): void;
}

/** A TypeScript app's painter worker, as the page holds it
 *  (painter-worker-host.ts): the canvas's drawing thread, plus the app's
 *  own messages both ways. */
export interface PainterWorkerHost {
  readonly thread: DrawingThread;
  /** Send the app's worker a message (its state: what to draw). */
  post(data: JsonValue): void;
  onMessage(fn: (data: JsonValue) => void): () => void;
  /** The worker failed: a handler threw, or the worker died. */
  onError(fn: (message: string) => void): () => void;
  terminate(): void;
}
