// A TypeScript app's painter worker, as the page holds it: what
// `Canvas.painterWorker(url)` returns. The worker runs the canvas's Update and
// Paint (sdk/gui/drawing-worker.ts); this carries the app's messages to it
// and back, and reports its failures. It ends with the canvas.

import type { JsonValue } from "../../../std/json-value.ts";
import type { PainterWorkerHost } from "../../../platform/drawing/thread.ts";

let wrap: (host: PainterWorkerHost) => PainterWorker;

/** Internal: the Canvas makes them. */
export function painterWorkerOf(host: PainterWorkerHost): PainterWorker {
  return wrap(host);
}

/** The worker a canvas's Update and Paint run in, seen from the page. */
export class PainterWorker {
  readonly #host: PainterWorkerHost;

  private constructor(host: PainterWorkerHost) {
    this.#host = host;
  }

  static {
    wrap = (host) => new PainterWorker(host);
  }

  /** Send the worker a message: its `WorkerCanvas.onMessage` (what to draw). */
  post(data: JsonValue): this {
    this.#host.post(data);
    return this;
  }

  /** A message the worker sent with `WorkerCanvas.post`. */
  onMessage(handler: (data: JsonValue) => void): this {
    this.#host.onMessage(handler);
    return this;
  }

  /** The worker failed: a handler threw (its stack), or the worker stopped. */
  onError(handler: (message: string) => void): this {
    this.#host.onError(handler);
    return this;
  }
}
