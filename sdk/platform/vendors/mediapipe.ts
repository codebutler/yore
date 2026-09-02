// sdk/platform/vendors/mediapipe.ts — MediaPipe Selfie Segmentation vendor
// wrapper (#627 Phase 3 §4/§5). Moved verbatim (same module-level state,
// lazy-load-on-first-use + background-pump shape) from the retired
// js/apps/cam/segmenter.ts driver — cam-window.ts is now DOM-free, so the
// third-party glue (a plain <script> global shipping no types) and its
// HTMLVideoElement/CanvasImageSource surface live here instead. Cam hands in
// the retained renderer's closed CameraFrame capability; the platform unwraps
// it privately for MediaPipe. Masks go back as drawable capabilities rather
// than raw CanvasImageSource values.
//
// Per CLAUDE.md, third-party JS comes in as a global <script> rather than
// esm.run. The script tag is appended at first use so boot stays cheap for
// anyone who never picks NO BG.

import { cameraFrameVideo, createDrawableFrame } from "../camera-frame.ts";
import type { CameraFrame, DrawableFrame } from "../renderer/types.ts";

const ASSET_BASE = new URL("../../../vendor/mediapipe-selfie", import.meta.url).href;

/** Drawable handle over a MediaPipe segmentation mask frame. */
export type MaskFrame = DrawableFrame;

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
let latestMask: MaskFrame | null = null;
let videoEl: HTMLVideoElement | null = null;
let loopId: number | null = null;
let inFlight = false;
let active = false;

function loadScript(): Promise<void> {
  if (scriptPromise) return scriptPromise;
  scriptPromise = new Promise<void>((resolve, reject) => {
    const s = document.createElement("script");
    s.src = `${ASSET_BASE}/selfie_segmentation.js`;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error("Failed to load selfie_segmentation.js"));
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
  segmenter.onResults((results) => {
    if (results?.segmentationMask) latestMask = createDrawableFrame(results.segmentationMask);
  });
  // initialize() pulls the model/WASM via locateFile. Doing it eagerly
  // here keeps the first segmenter.send() call from blocking a frame.
  await segmenter.initialize?.();
  return segmenter;
}

export async function start(frame: CameraFrame): Promise<void> {
  videoEl = cameraFrameVideo(frame);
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
  const tick = async () => {
    loopId = null;
    if (!active || !segmenter || !videoEl || !videoEl.videoWidth) {
      if (active) loopId = setTimeout(tick, 100);
      return;
    }
    if (inFlight) {
      loopId = setTimeout(tick, 16);
      return;
    }
    inFlight = true;
    try {
      await segmenter.send({ image: videoEl });
    } catch {
      /* transient errors are common during teardown */
    }
    inFlight = false;
    if (active) loopId = setTimeout(tick, 50); // ~20fps segmentation
  };
  loopId = setTimeout(tick, 0);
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
}

export function getMask(): MaskFrame | null {
  return latestMask;
}
export function isActive(): boolean {
  return active;
}
export function isLoading(): boolean {
  return !!scriptPromise && !segmenter;
}
