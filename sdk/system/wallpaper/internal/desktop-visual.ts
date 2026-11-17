// A TypeScript desktop visual (G5 Stage 2): a full-desktop Canvas on the
// desktop layer, drawn by the app's own painter worker — the registry's
// `{ start, stop, isActive }` for a wallpaper or a screensaver.
//
// The worker (`workerCanvas()` from sdk/gui/drawing-worker.ts) runs the
// visual's Update and Paint: an animated visual moves on in Update and
// draws in Paint, every display frame while the layer is shown. One worker
// per running visual, started with it and ended with it; at most one desktop
// visual runs at a time (the registry stops the last one first).

import { Canvas } from "../../../gui/toolkit.ts";
import { canvasPainterWorker, type PainterWorker } from "../../../gui/canvas-surface.ts";
import { mountDesktopLayer, type DesktopLayer, type DesktopLayerKind } from "./desktop-layer.ts";
import { getObstacleRects } from "./desktop-obstacles.ts";
import { pushHandler } from "../../keyboard.ts";
import { nextFrame } from "../../../gui/environment.ts";
import type { KeySample } from "../../../platform/input.ts";

/** What `obstacles: true` posts the worker: the windows (not minimized),
 *  the taskbar and the desktop icons, as [left, top, right, bottom] in CSS
 *  pixels — at start, then whenever they change (checked 10 times a second). */
export type DesktopObstaclesMessage = {
  readonly kind: "obstacles";
  readonly rects: readonly (readonly [number, number, number, number])[];
};

/** What a visual's key handler can do. */
export interface DesktopVisualControl {
  readonly worker: PainterWorker;
  stop(this: void): void;
}

export interface DesktopVisualOptions {
  readonly kind: DesktopLayerKind;
  /** The painter worker's module (`new URL("./x-worker.ts", import.meta.url)`). */
  readonly worker: URL;
  /** Ask for a frame every display frame (default true). */
  readonly animate?: boolean;
  /** Runs once the worker is up: post it what it needs from the page.
   *  `frame` schedules page-side work for the next display frame on the
   *  desktop's own clock (requestAnimationFrame exists only in a browser). */
  readonly onStart?: (
    worker: PainterWorker,
    frame: (fn: (time: number) => void) => () => void,
  ) => void;
  /** Runs when it stops: end what onStart began. */
  readonly onStop?: () => void;
  /** Keys while it runs (the keyboard broker, below any menu or dialog):
   *  return true for a key it used. */
  readonly onKey?: (key: KeySample, control: DesktopVisualControl) => boolean;
  /** Post the worker the desktop's obstacles (DesktopObstaclesMessage). */
  readonly obstacles?: boolean;
}

/** The registry module shape of a desktop visual. */
export interface DesktopVisual {
  start(): void;
  stop(): void;
  isActive(): boolean;
}

/** A desktop visual whose picture a painter worker draws on the desktop layer. */
export function desktopVisual(options: DesktopVisualOptions): DesktopVisual {
  let layer: DesktopLayer | null = null;
  let cleanups: (() => void)[] = [];

  function stop(): void {
    const was = layer;
    if (!was) return;
    layer = null;
    for (const fn of cleanups.splice(0)) fn();
    options.onStop?.();
    // Disposing the layer disposes the canvas, which ends its worker.
    was.dispose();
  }

  function feedObstacles(worker: PainterWorker): () => void {
    let last = "";
    const post = () => {
      const rects = getObstacleRects().map(
        (r) =>
          [
            Math.round(r.left),
            Math.round(r.top),
            Math.round(r.right),
            Math.round(r.bottom),
          ] as const,
      );
      const key = JSON.stringify(rects);
      if (key === last) return;
      last = key;
      const message: DesktopObstaclesMessage = { kind: "obstacles", rects };
      worker.post(message);
    };
    post();
    const timer = setInterval(post, 100);
    return () => {
      clearInterval(timer);
    };
  }

  return {
    start() {
      if (layer) return;
      const canvas = new Canvas().widthSizing("fill").heightSizing("fill");
      const worker = canvasPainterWorker(canvas, options.worker);
      if (options.animate !== false) canvas.animate(true);
      layer = mountDesktopLayer(canvas, { kind: options.kind });
      cleanups = [];
      if (options.obstacles) cleanups.push(feedObstacles(worker));
      const onKey = options.onKey;
      if (onKey) cleanups.push(pushHandler("desktop-visual", (e) => onKey(e, { worker, stop })));
      options.onStart?.(worker, (fn) => nextFrame(canvas, fn));
    },
    stop,
    isActive: () => layer !== null,
  };
}
