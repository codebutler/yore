// The desktop's camera (#1803): open it, read frames as pixels, and (where the
// host can) a mask that separates a person from the background. A frame is
// straight RGBA a program filters as it likes and draws with
// `Painter.drawPixels`, so a camera picture shows the same on every renderer.
//
// The host realizes it (sdk/platform/camera.ts: the browser's getUserMedia,
// the native desktop's SDL camera). This module is TypeScript-only for now:
// it is not a Wren service.
//
// Example:
//   const camera = await openCamera({ idealWidth: 320, idealHeight: 240 });
//   const frame = await camera.frame();
//   if (frame) canvasPicture(canvas, recordPicture(frame.width, frame.height,
//     (p) => p.drawPixels(frame, 0, 0)));
//   camera.close();

import { cameraHost, type CameraCapture } from "../platform/camera.ts";
import type { Pixels } from "../gui/drawing.ts";

/** How to open the camera. */
export interface CameraOptions {
  /** The width to prefer, in pixels (320 if not given). */
  readonly idealWidth?: number;
  /** The height to prefer, in pixels (240 if not given). */
  readonly idealHeight?: number;
}

let makeCamera: (capture: CameraCapture) => Camera;

/** An open camera. Close it when done: its indicator stays lit until then. */
export class Camera {
  static {
    makeCamera = (capture) => new Camera(capture);
  }

  readonly #capture: CameraCapture;
  #closed = false;

  private constructor(capture: CameraCapture) {
    this.#capture = capture;
  }

  /** The newest frame, straight RGBA at the camera's size; null before the first. */
  async frame(): Promise<Pixels | null> {
    return this.#closed ? null : this.#capture.frame();
  }

  /** Whether this desktop can separate a person from the background. */
  get canSegment(): boolean {
    return this.#capture.segmentation !== null;
  }

  /** Starts or stops separating a person from the background. Throws where
   *  the desktop cannot (`canSegment` is false). */
  segment(on: boolean): void {
    const segmentation = this.#capture.segmentation;
    if (!segmentation) throw new Error("Camera: this desktop cannot separate the background");
    if (on) segmentation.start();
    else segmentation.stop();
  }

  /** Still loading what separates the background: no mask yet. */
  get segmentationLoading(): boolean {
    return this.#capture.segmentation?.loading ?? false;
  }

  /** The newest mask, alpha 255 where a person is, at its own size (stretch
   *  it over the frame); null before the first, or when not segmenting. */
  async mask(): Promise<Pixels | null> {
    return this.#closed ? null : ((await this.#capture.segmentation?.mask()) ?? null);
  }

  /** Releases the camera. */
  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#capture.close();
  }
}

/**
 * Opens the camera (asking the user, where the desktop asks). Rejects with
 * an error whose `name` says why: `NotAllowedError` (permission refused),
 * `NotFoundError` (no camera) or `MediaUnsupportedError` (this desktop has
 * no camera service).
 */
export async function openCamera(options: CameraOptions = {}): Promise<Camera> {
  return makeCamera(await cameraHost().open(options));
}
