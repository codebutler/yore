// sdk/platform/vendors/mediapipe.ts — MediaPipe Selfie Segmentation vendor
// wrapper (#627 Phase 3 §4/§5). Moved verbatim (same module-level state,
// lazy-load-on-first-use + background-pump shape) from the retired
// js/apps/cam/segmenter.ts driver — cam-window.ts is now DOM-free, so the
// third-party glue (a plain <script> global shipping no types) and its
// HTMLVideoElement/CanvasImageSource surface live here instead, behind a
// typed, DOM-free `MaskFrame` handout (an opaque `unknown` — same posture as
// amp-window.ts's `MidiData` seam) and a `MediaSurface` input (media-host.ts's
// typing trick: the value handed to `start()` IS the real <video> element,
// narrowed — see media-host.ts's module header).
//
// Per CLAUDE.md, third-party JS comes in as a global <script> rather than
// esm.run. The script tag is appended at first use so boot stays cheap for
// anyone who never picks NO BG.

import type { MediaSurface } from "../media-host.ts";

const ASSET_BASE = new URL("../../../vendor/mediapipe-selfie", import.meta.url).href;

/** Opaque handle over a MediaPipe segmentation mask frame — a
 *  `CanvasImageSource` internally, never named outside this file. Consumers
 *  pass it straight into a 2D context's `drawImage` (filters.ts's
 *  `applyNoBg`, whose `mask` parameter is likewise `unknown`). */
export type MaskFrame = unknown;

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
    if (results?.segmentationMask) latestMask = results.segmentationMask;
  });
  // initialize() pulls the model/WASM via locateFile. Doing it eagerly
  // here keeps the first segmenter.send() call from blocking a frame.
  await segmenter.initialize?.();
  return segmenter;
}

// The value handed in is really the platform's <video> element (media-host.ts's
// typing trick — see its module header); narrow it back with a runtime check,
// same posture as canvas.ts's `instanceof HTMLCanvasElement` guard.
function rawVideo(v: MediaSurface): HTMLVideoElement {
  if (!(v instanceof HTMLVideoElement)) {
    throw new Error("mediapipe: expected the platform video element");
  }
  return v;
}

export async function start(video: MediaSurface): Promise<void> {
  videoEl = rawVideo(video);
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
