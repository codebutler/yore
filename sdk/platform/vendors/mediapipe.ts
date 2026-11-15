// sdk/platform/vendors/mediapipe.ts — MediaPipe Selfie Segmentation vendor
// wrapper: the browser camera's person/background separation
// (sdk/platform/browser-camera.ts). Lazy-load-on-first-use plus a background
// pump over the capture's own <video>; the third-party glue (a plain
// <script> global shipping no types) stays here. A mask goes out as straight
// RGBA pixels (alpha 255 where a person is), read once per new mask (#1803).
//
// Per CLAUDE.md, third-party JS comes in as a global <script> rather than
// esm.run. The script tag is appended at first use so boot stays cheap for
// anyone who never picks NO BG.

import type { CameraPixels } from "../camera.ts";

const ASSET_BASE = new URL("../../../vendor/mediapipe-selfie", import.meta.url).href;

interface SegmenterResults {
  segmentationMask?: CanvasImageSource;
}
interface Segmenter {
  setOptions(opts: { modelSelection: number }): void;
  onResults(cb: (results: SegmenterResults) => void): void;
  initialize?(): Promise<void>;
  send(opts: { image: HTMLVideoElement }): Promise<void>;
}
interface SegmenterCtor {
  new (opts: { locateFile: (file: string) => string }): Segmenter;
}
interface SelfieWindow extends Window {
  SelfieSegmentation?: SegmenterCtor;
}

let scriptPromise: Promise<void> | null = null;
let segmenter: Segmenter | null = null;
let latestMask: CanvasImageSource | null = null;
let latestPixels: CameraPixels | null = null;
let reader: OffscreenCanvasRenderingContext2D | null = null;
let videoEl: HTMLVideoElement | null = null;
let loopId: number | null = null;
let inFlight = false;
let active = false;

function loadScript(): Promise<void> {
  if (scriptPromise) return scriptPromise;
  scriptPromise = new Promise<void>((resolve, reject) => {
    const s = document.createElement("script");
    s.src = `${ASSET_BASE}/selfie_segmentation.js`;
    s.onload = () => {
      resolve();
    };
    s.onerror = () => {
      reject(new Error("Failed to load selfie_segmentation.js"));
    };
    document.head.appendChild(s);
  });
  return scriptPromise;
}

async function ensureSegmenter(): Promise<Segmenter> {
  if (segmenter) return segmenter;
  await loadScript();
  const Ctor = (window as SelfieWindow).SelfieSegmentation;
  if (!Ctor) throw new Error("SelfieSegmentation global missing after load");
  segmenter = new Ctor({ locateFile: (file) => `${ASSET_BASE}/${file}` });
  segmenter.setOptions({ modelSelection: 1 }); // landscape model — faster
  segmenter.onResults((results: SegmenterResults | null | undefined) => {
    if (!results?.segmentationMask) return;
    const previous = latestMask;
    latestMask = results.segmentationMask;
    latestPixels = null;
    // A transferred ImageBitmap is ours to release once replaced.
    if (previous && previous !== latestMask && "close" in previous) previous.close();
  });
  // initialize() pulls the model/WASM via locateFile. Doing it eagerly
  // here keeps the first segmenter.send() call from blocking a frame.
  await segmenter.initialize?.();
  return segmenter;
}

export async function start(video: HTMLVideoElement): Promise<void> {
  videoEl = video;
  active = true;
  try {
    await ensureSegmenter();
  } catch (err) {
    console.warn("[cam/seg] init failed:", err);
    active = false;
    return;
  }
  pump();
}

function pump(): void {
  if (!active) return;
  if (loopId !== null) return;
  const run = () => {
    tick().catch((error: unknown) => {
      console.warn("[cam/seg] tick failed:", error);
    });
  };
  const tick = async () => {
    loopId = null;
    if (!active || !segmenter || !videoEl || !videoEl.videoWidth) {
      if (active) loopId = setTimeout(run, 100);
      return;
    }
    if (inFlight) {
      loopId = setTimeout(run, 16);
      return;
    }
    inFlight = true;
    try {
      await segmenter.send({ image: videoEl });
    } catch {
      /* transient errors are common during teardown */
    }
    inFlight = false;
    if (isActive()) loopId = setTimeout(run, 50); // ~20fps segmentation
  };
  loopId = setTimeout(run, 0);
}

export function stop(): void {
  active = false;
  if (loopId !== null) {
    clearTimeout(loopId);
    loopId = null;
  }
  // Keep `segmenter` around so re-enabling NO BG is instant; just drop
  // the cached mask so consumers don't show stale output.
  latestMask = null;
  latestPixels = null;
}

/** The newest mask as straight RGBA at its own size, or null before one. */
export function maskPixels(): CameraPixels | null {
  if (latestPixels || !latestMask) return latestPixels;
  const source = latestMask as CanvasImageSource & { width: number; height: number };
  const width = Math.round(source.width),
    height = Math.round(source.height);
  if (!width || !height) return null;
  if (!reader || reader.canvas.width !== width || reader.canvas.height !== height)
    reader = new OffscreenCanvas(width, height).getContext("2d", { willReadFrequently: true });
  if (!reader) return null;
  reader.clearRect(0, 0, width, height);
  reader.drawImage(source, 0, 0, width, height);
  const image = reader.getImageData(0, 0, width, height);
  latestPixels = { width, height, data: new Uint8Array(image.data.buffer) };
  return latestPixels;
}
export function isActive(): boolean {
  return active;
}
export function isLoading(): boolean {
  return !!scriptPromise && !segmenter;
}
