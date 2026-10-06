/**
 * The inside of a TypeScript app's painter worker: the module a
 * `Canvas.painterWorker(url)` names, where the canvas's Update and Paint run
 * and its `Painter` draws on the canvas's surface. Nothing is drawn on the
 * page's thread, and a frame's draws never cross back to it.
 *
 * The worker keeps its own state. The page sends it what to draw with
 * `PainterWorker.post(data)`, which arrives at `onMessage`, and then asks for
 * a picture with `canvas.refresh()`; messages and frames arrive in the order
 * the page sent them. The frames themselves are the page's to pace, as for
 * any painting canvas: Paint on first show, resize, theme change and
 * `refresh()`, and Update then Paint every display frame while the canvas
 * animates (see `Canvas`). Colours are `Color` values, so a theme token
 * resolves in the worker, and a theme or accent change repaints.
 *
 * The worker is DOM-free, like app code: it uses only the drawing API.
 *
 * @example
 * ```ts
 * // apps/<app>/face-worker.ts — named by the view with
 * // canvas.painterWorker(new URL("./face-worker.ts", import.meta.url))
 * import { workerCanvas } from "../../sdk/gui/drawing-worker.ts";
 * import { Paint } from "../../sdk/gui/drawing.ts";
 * import { Color } from "../../sdk/std/color.ts";
 *
 * const canvas = workerCanvas();
 * const hand = new Paint().stroke(3).color(Color.accent);
 * let angle = 0;
 * canvas.onMessage((data) => {
 *   if (typeof data === "number") angle = data;
 * });
 * canvas.onPaint(({ painter }) => {
 *   painter.clear(Color.window);
 *   painter.save();
 *   painter.translate(painter.width / 2, painter.height / 2);
 *   painter.rotate(angle);
 *   painter.drawLine(0, 0, 0, -painter.height / 3, hand);
 *   painter.restore();
 * });
 * ```
 *
 * @module
 */

import type { JsonValue } from "../std/json-value.ts";
import {
  servePainterWorker,
  type PainterWorkerPort,
} from "../platform/drawing/painter-worker-runtime.ts";
// Loaded for its side effect: it hands Painter's maker to painters.ts.
import "./drawing.ts";
import { makePainter } from "./internal/painters.ts";
import type { CanvasPaintEvent, CanvasUpdateEvent } from "./internal/widgets/canvas-painting.ts";

// Declared before the class: its static block assigns it.
let make: () => WorkerCanvas;

/** The canvas a painter worker draws for, seen from inside the worker. */
export class WorkerCanvas {
  readonly #paints: ((e: CanvasPaintEvent) => void)[] = [];
  readonly #updates: ((e: CanvasUpdateEvent) => void)[] = [];
  readonly #messages: ((data: JsonValue) => void)[] = [];
  readonly #port: PainterWorkerPort;

  private constructor() {
    this.#port = servePainterWorker({
      update: (_surface, elapsed, now) => {
        const e: CanvasUpdateEvent = { elapsed, now };
        for (const fn of this.#updates) fn(e);
      },
      paint: (surface, frame, size) => {
        const e: CanvasPaintEvent = {
          painter: makePainter(surface, frame, size.width, size.height, size.density),
        };
        for (const fn of this.#paints) fn(e);
      },
      message: (data) => {
        for (const fn of this.#messages) fn(data);
      },
    });
  }

  static {
    make = () => new WorkerCanvas();
  }

  /** The canvas needs its picture: draw all of it with `e.painter`. */
  onPaint(handler: (e: CanvasPaintEvent) => void): this {
    this.#paints.push(handler);
    return this;
  }

  /** A new frame is starting while the canvas animates: move things on by
   *  `e.elapsed` seconds (Paint follows). */
  onUpdate(handler: (e: CanvasUpdateEvent) => void): this {
    this.#updates.push(handler);
    return this;
  }

  /** A message the page sent with `PainterWorker.post`. */
  onMessage(handler: (data: JsonValue) => void): this {
    this.#messages.push(handler);
    return this;
  }

  /** Send the page a message (its `PainterWorker.onMessage`). */
  post(data: JsonValue): void {
    this.#port.post(data);
  }
}

let canvas: WorkerCanvas | null = null;

/** This worker's canvas (one per painter worker). */
export function workerCanvas(): WorkerCanvas {
  return (canvas ??= make());
}
