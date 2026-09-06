// Renderer-private native realization for the retained CameraSource widget.

import { createCameraFrame } from "./camera-frame.ts";
import type { CameraConstraints, CameraFrame } from "./renderer/camera-source-contract.ts";

export class CameraUnsupportedError extends Error {
  constructor() {
    super("camera API unavailable");
    this.name = "MediaUnsupportedError";
  }
}

export class CameraSource {
  readonly #frame: CameraFrame;
  #stream: MediaStream | null = null;
  #generation = 0;

  constructor(private readonly video: HTMLVideoElement) {
    video.autoplay = true;
    video.muted = true;
    video.playsInline = true;
    video.setAttribute("playsinline", "");
    this.#frame = createCameraFrame(video);
  }

  frame(): CameraFrame {
    return this.#frame;
  }

  async start(constraints: CameraConstraints): Promise<void> {
    if (this.#stream) return;
    if (!navigator.mediaDevices?.getUserMedia) throw new CameraUnsupportedError();
    const generation = ++this.#generation;
    const stream = await navigator.mediaDevices.getUserMedia({
      video: {
        width: { ideal: constraints.idealWidth ?? 320 },
        height: { ideal: constraints.idealHeight ?? 240 },
      },
      audio: !!constraints.audio,
    });
    if (generation !== this.#generation) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }
    this.#stream = stream;
    this.video.srcObject = stream;
    await new Promise<void>((resolve) => {
      if (this.video.readyState >= 2) return resolve();
      this.video.addEventListener("loadeddata", () => resolve(), { once: true });
    });
    try {
      await this.video.play();
    } catch {
      // The app's retained no-signal overlay owns user-facing errors.
    }
  }

  stop(): void {
    this.#generation += 1;
    if (this.#stream) {
      for (const track of this.#stream.getTracks()) track.stop();
      this.#stream = null;
    }
    this.video.srcObject = null;
  }

  dispose(): void {
    this.stop();
    try {
      this.video.pause();
    } catch {
      // Best-effort native teardown.
    }
  }
}
