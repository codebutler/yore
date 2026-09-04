// Renderer-private registry for opaque image-frame values. Programs can carry
// dimensions and identity, but only renderer code can recover the native image.

import {
  drawableFrame,
  type CameraFrame,
  type DrawableFrame,
} from "./renderer/camera-source-contract.ts";

const cameraVideos = new WeakMap<CameraFrame, HTMLVideoElement>();
const frameSources = new WeakMap<DrawableFrame, CanvasImageSource>();

export function createCameraFrame(video: HTMLVideoElement): CameraFrame {
  const frame: CameraFrame = {
    type: "drawable-frame",
    [drawableFrame]: true,
    get width() {
      return video.videoWidth;
    },
    get height() {
      return video.videoHeight;
    },
  };
  cameraVideos.set(frame, video);
  frameSources.set(frame, video);
  return frame;
}

export function cameraFrameVideo(frame: CameraFrame): HTMLVideoElement {
  const video = cameraVideos.get(frame);
  if (!video) throw new Error("camera frame was not created by the retained renderer");
  return video;
}

export function createDrawableFrame(source: CanvasImageSource): DrawableFrame {
  const frame: DrawableFrame = { type: "drawable-frame", [drawableFrame]: true };
  frameSources.set(frame, source);
  return frame;
}

export function drawableFrameSource(frame: DrawableFrame): CanvasImageSource {
  const source = frameSources.get(frame);
  if (!source) throw new Error("drawable frame was not created by the renderer");
  return source;
}
