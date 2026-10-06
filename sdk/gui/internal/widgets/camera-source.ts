// Retained camera source. Camera acquisition and the hidden native video live
// in the renderer; consumers receive a drawable frame capability, never a DOM
// node or MediaStream.

import type { CameraConstraints, CameraFrame } from "../../../platform/renderer/types.ts";
import { effect, signal, type ReadSignal } from "../../../std/signal.ts";
import { Box } from "./box.ts";
import { EmptyNote } from "./empty-note.ts";
import { Widget } from "./widget.ts";

let frameOf: (source: CameraSource) => CameraFrame;

/** A camera's live picture, for a Canvas's camera surface to draw (internal:
 *  programs use sdk/gui/canvas-surface.ts's `cameraSourceFrame`). */
export function cameraFrameOf(source: CameraSource): CameraFrame {
  return frameOf(source);
}

/** The picture itself: the renderer's native video and its capability, a
 *  part of a CameraSource. */
class CameraVideo extends Widget {
  #requestSequence = 0;
  readonly #requests = new Map<number, { resolve: () => void; reject: (error: Error) => void }>();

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

  start(constraints: CameraConstraints): Promise<void> {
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

  stop(): void {
    if (this.lifecycle !== "mounted") return;
    const result = this.invokeRenderer({
      type: "camera-source",
      id: this.id,
      action: { type: "stop" },
    });
    if (result.type !== "none") throw new Error("renderer returned a camera-source value");
  }

  frame(): CameraFrame {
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

/**
 * The computer's camera, live. `start()` asks the user for the camera and
 * shows what it sees; `stop()` lets it go. Until it runs it can show a note
 * (`empty`).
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
export class CameraSource extends Box {
  static {
    frameOf = (source) => source.#video.frame();
  }

  /** The picture, in a box that can also carry a note (a native video
   *  cannot hold one). */
  readonly #video = new CameraVideo();
  /** Whether the camera is running. */
  readonly #running = signal(false);
  /** "No camera" until it starts, and after it stops. */
  readonly #emptyNote = new EmptyNote(
    () => !this.#running.get(),
    (note) => this.child(note),
  );

  /** A camera view, not started. */
  constructor() {
    super();
    this.relative().child(this.#video.absolute().inset(0));
  }

  /**
   * Starts the camera, asking the user first. Fails with the browser's
   * reason (`NotAllowedError`, `NotFoundError`, `MediaUnsupportedError`…).
   */
  async start(constraints: CameraConstraints = {}): Promise<void> {
    await this.#video.start(constraints);
    this.#running.set(true);
  }

  /** Stops the camera. */
  stop(): this {
    this.#running.set(false);
    this.#video.stop();
    return this;
  }

  /**
   * The note shown while the camera is not running ("" shows none).
   *
   * @wren-design label=Empty_Text
   * @wren-default "No camera"
   */
  empty(text: string): this {
    this.#emptyNote.set(text);
    return this;
  }

  /** The note shown while the camera is not running. */
  getEmpty(): string {
    return this.#emptyNote.get();
  }

  /** Follows a signal of the note shown while the camera is not running (see `empty`). */
  bindEmpty(text: ReadSignal<string>): this {
    return this.own(effect(() => this.empty(text.get())));
  }
}
