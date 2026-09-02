// Renderer-private wrappers for native image sources. The public capability is
// deliberately limited to live dimensions plus drawing into a supplied 2D
// target; there is no native-node escape hatch.

import type { CameraFrame, DrawableFrame, FrameTarget } from "./renderer/camera-source-contract.ts";

const cameraVideos = new WeakMap<CameraFrame, HTMLVideoElement>();

function draw(source: CanvasImageSource, target: FrameTarget, coordinates: number[]): void {
  const context = target as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
  if (coordinates.length === 2) {
    context.drawImage(source, coordinates[0], coordinates[1]);
    return;
  }
  if (coordinates.length === 4) {
    context.drawImage(source, coordinates[0], coordinates[1], coordinates[2], coordinates[3]);
    return;
  }
  if (coordinates.length === 8) {
    context.drawImage(
      source,
      coordinates[0],
      coordinates[1],
      coordinates[2],
      coordinates[3],
      coordinates[4],
      coordinates[5],
      coordinates[6],
      coordinates[7],
    );
    return;
  }
  throw new Error(`drawable frame: expected 2, 4, or 8 coordinates; got ${coordinates.length}`);
}

export function createCameraFrame(video: HTMLVideoElement): CameraFrame {
  const frame: CameraFrame = {
    get width() {
      return video.videoWidth;
    },
    get height() {
      return video.videoHeight;
    },
    drawTo(target, ...coordinates) {
      draw(video, target, coordinates);
    },
  };
  cameraVideos.set(frame, video);
  return frame;
}

export function cameraFrameVideo(frame: CameraFrame): HTMLVideoElement {
  const video = cameraVideos.get(frame);
  if (!video) throw new Error("camera frame was not created by the retained renderer");
  return video;
}

export function createDrawableFrame(source: CanvasImageSource): DrawableFrame {
  return {
    drawTo(target, ...coordinates) {
      draw(source, target, coordinates);
    },
  };
}
