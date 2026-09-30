// The page's side of a drawing thread: where a Canvas that paints hands its
// surface (sdk/gui/internal/widgets/canvas-painting.ts), and what it hears
// back. A Wren program's VM worker is one (sdk/wren/worker-client.ts); the
// thread runs the CanvasKit surface (canvaskit-surface.ts) and the program's
// Painter calls draw on it with no trip to the page.
//
// Closed values only: sizes, a colour snapshot, callbacks.

import type { CanvasWorkerTransfer } from "../renderer/canvas-values-contract.ts";
import type { ThemePalette } from "../theme-palette.ts";
import type { PictureCommand } from "./surfaces.ts";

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

/** What the thread tells the canvas about its surface. */
export interface DrawingSurfaceEvents {
  /** A frame drawn there reached the surface (display-paced surfaces only):
   *  the canvas's `workerFrameCommitted()`. */
  committed(): void;
  /** The thread finished a piece of work (an event handler ran): a frame
   *  the canvas asked for is done, drawn or not. */
  idle(): void;
}

export interface DrawingThread {
  /** Hand a canvas's surface to the thread. Returns the id its painters name. */
  attach(
    transfer: CanvasWorkerTransfer,
    size: DrawingSurfaceSize,
    appearance: DrawingAppearance,
    events: DrawingSurfaceEvents,
  ): number;
  resize(surface: number, size: DrawingSurfaceSize): void;
  /** Draw a whole retained picture as frame `frame` of the surface (a
   *  PictureBox's pen drawing): no program code runs; `committed` follows. */
  picture(surface: number, frame: number, picture: readonly PictureCommand[]): void;
  appearance(surface: number, appearance: DrawingAppearance): void;
  detach(surface: number): void;
}
