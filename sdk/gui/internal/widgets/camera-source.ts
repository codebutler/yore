// Retained camera source. Camera acquisition and the hidden native video live
// in the renderer; consumers receive a drawable frame capability, never a DOM
// node or MediaStream.

import type { CameraConstraints, CameraFrame } from "../../../platform/renderer/types.ts";
import { Widget } from "./widget.ts";

let frameOf: (source: CameraSource) => CameraFrame;

/** A camera's live picture, for a Canvas's camera surface to draw (internal:
 *  programs use sdk/gui/canvas-surface.ts's `cameraSourceFrame`). */
export function cameraFrameOf(source: CameraSource): CameraFrame {
  return frameOf(source);
}

/**
 * The computer's camera, live. `start()` asks the user for the camera and
 * shows what it sees; `stop()` lets it go.
 *
 * @example
 * ```wren
 * import "gui/engines" for CameraSource
 * var camera = CameraSource.new()
 * // camera.start() once it is in a window: the user is asked first.
 * ```
 *
 * @example
 * ```ts
 * import { CameraSource } from "../../sdk/gui/toolkit.ts";
 * const camera = new CameraSource();
 * // Once mounted: rejects with NotAllowedError when the user says no.
 * await camera.start({ idealWidth: 320, idealHeight: 240 });
 * ```
 *
 * @wren-control icon=camera size=320x240 min=40x30
 * @wren-category Engines
 */
export class CameraSource extends Widget {
  static {
    frameOf = (source) => source.#frame();
  }

  #requestSequence = 0;
  readonly #requests = new Map<number, { resolve: () => void; reject: (error: Error) => void }>();

  /** A camera view, not started. */
  constructor() {
    super("media-player");
    this.content({ mediaType: "video", mediaControls: false, cameraSource: true });
    this.onCameraStartResultEvent((event) => {
      const request = this.#requests.get(event.requestId);
      if (!request) return;
      this.#requests.delete(event.requestId);
      if (event.error) {
        const error = Object.assign(new Error(event.error.message), { code: event.error.name });
        error.name = event.error.name;
        request.reject(error);
      } else {
        request.resolve();
      }
    });
    this.own(() => {
      for (const request of this.#requests.values()) {
        request.reject(new Error("camera source disposed"));
      }
      this.#requests.clear();
    });
  }

  /**
   * Starts the camera, asking the user first. Fails with the browser's
   * reason (`NotAllowedError`, `NotFoundError`, `MediaUnsupportedError`…).
   */
  start(constraints: CameraConstraints = {}): Promise<void> {
    if (this.lifecycle !== "mounted") {
      return Promise.reject(new Error("camera source is not mounted"));
    }
    const requestId = ++this.#requestSequence;
    return new Promise<void>((resolve, reject) => {
      this.#requests.set(requestId, { resolve, reject });
      try {
        const result = this.invokeRenderer({
          type: "camera-source",
          id: this.id,
          action: { type: "start", requestId, constraints },
        });
        if (result.type === "none") return;
        this.#requests.delete(requestId);
        reject(new Error("renderer returned a camera-source value"));
      } catch (error) {
        this.#requests.delete(requestId);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  /** Stops the camera. */
  stop(): this {
    if (this.lifecycle !== "mounted") return this;
    const result = this.invokeRenderer({
      type: "camera-source",
      id: this.id,
      action: { type: "stop" },
    });
    if (result.type !== "none") throw new Error("renderer returned a camera-source value");
    return this;
  }

  #frame(): CameraFrame {
    if (this.lifecycle !== "mounted") throw new Error("camera source is not mounted");
    const result = this.invokeRendererResult({
      type: "camera-source",
      id: this.id,
      action: { type: "frame" },
    });
    if (result.type !== "camera-frame") throw new Error("renderer returned no camera frame");
    return result.frame;
  }
}
