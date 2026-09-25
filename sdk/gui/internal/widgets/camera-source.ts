// Retained camera source. Camera acquisition and the hidden native video live
// in the renderer; consumers receive a drawable frame capability, never a DOM
// node or MediaStream.

import type { CameraConstraints, CameraFrame } from "../../../platform/renderer/types.ts";
import { Widget } from "./widget.ts";

export class CameraSource extends Widget {
  #requestSequence = 0;
  readonly #requests = new Map<number, { resolve: () => void; reject: (error: Error) => void }>();

  constructor() {
    super("media-player");
    this.content({ mediaType: "video", mediaControls: false, cameraSource: true });
    this.absolute().inset().opacity(0).noPointer();
    this.onCameraStartResultEvent((event) => {
      const request = this.#requests.get(event.requestId);
      if (!request) return;
      this.#requests.delete(event.requestId);
      if (event.error) {
        const error = new Error(event.error.message);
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
