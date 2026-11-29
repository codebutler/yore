// The browser's camera host (sdk/platform/camera.ts): getUserMedia into a
// <video> this host owns (never in a window's DOM), each frame read back as
// straight RGBA through a small 2D canvas, and MediaPipe for separating a
// person from the background. The shell binds it at boot.
//
// A frame read is a drawImage + getImageData of the camera's own size (about
// 300 KB at 320×240): well under the main thread's ~50 ms budget
// (.claude/rules/workers.md), and only on request.

import { promiseFrom } from "../std/promise.ts";
import {
  CameraUnsupportedError,
  type CameraCapture,
  type CameraConstraints,
  type CameraHost,
  type CameraPixels,
} from "./camera.ts";
import * as mediapipe from "./vendors/mediapipe.ts";

async function open(constraints: CameraConstraints): Promise<CameraCapture> {
  const browser: { mediaDevices?: Partial<MediaDevices> } = navigator;
  if (!browser.mediaDevices?.getUserMedia) throw new CameraUnsupportedError();
  const stream = await browser.mediaDevices.getUserMedia({
    video: {
      width: { ideal: constraints.idealWidth ?? 320 },
      height: { ideal: constraints.idealHeight ?? 240 },
    },
    audio: false,
  });
  const video = document.createElement("video");
  video.autoplay = true;
  video.muted = true;
  video.playsInline = true;
  video.srcObject = stream;
  await new Promise<void>((resolve) => {
    if (video.readyState >= 2) {
      resolve();
      return;
    }
    video.addEventListener(
      "loadeddata",
      () => {
        resolve();
      },
      { once: true },
    );
  });
  try {
    await video.play();
  } catch {
    // Autoplay of a muted stream is allowed; a refusal leaves frames null.
  }
  let closed = false;
  let reader: OffscreenCanvasRenderingContext2D | null = null;
  let segmenting = false;
  return {
    frame(): Promise<CameraPixels | null> {
      return promiseFrom(() => {
        const width = video.videoWidth,
          height = video.videoHeight;
        if (closed || !width || !height) return null;
        if (!reader || reader.canvas.width !== width || reader.canvas.height !== height)
          reader = new OffscreenCanvas(width, height).getContext("2d", {
            willReadFrequently: true,
          });
        if (!reader) return null;
        reader.drawImage(video, 0, 0, width, height);
        const image = reader.getImageData(0, 0, width, height);
        return { width, height, data: new Uint8Array(image.data.buffer) };
      });
    },
    segmentation: {
      start() {
        if (closed || segmenting) return;
        segmenting = true;
        void mediapipe.start(video);
      },
      stop() {
        if (!segmenting) return;
        segmenting = false;
        mediapipe.stop();
      },
      get loading() {
        return segmenting && mediapipe.isLoading();
      },
      mask() {
        return promiseFrom(() => {
          return segmenting ? mediapipe.maskPixels() : null;
        });
      },
    },
    close() {
      if (closed) return;
      closed = true;
      if (segmenting) mediapipe.stop();
      segmenting = false;
      for (const track of stream.getTracks()) track.stop();
      video.srcObject = null;
      try {
        video.pause();
      } catch {
        // Best-effort teardown of an element nobody shows.
      }
    },
  };
}

export const browserCameraHost: CameraHost = { open };
