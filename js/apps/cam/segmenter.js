// MediaPipe Selfie Segmentation, lazily loaded and pumped from a single
// background loop. The script + WASM (~5 MB) only download when a filter
// that needs the mask is first selected; once loaded the model is kept
// in memory until the page unloads.
//
// Per CLAUDE.md, third-party JS comes in as a global <script> rather
// than esm.run. We append the tag at first use so boot stays cheap for
// anyone who never picks NO BG.

// Vendored locally (issue #72) so pc is self-contained + offline and
// COEP-safe — MediaPipe pulls its wasm/model assets from this base via
// locateFile.
const ASSET_BASE = new URL("../../../vendor/mediapipe-selfie", import.meta.url).href;

let scriptPromise = null;
let segmenter = null;
let latestMask = null;
let videoEl = null;
let loopId = null;
let inFlight = false;
let active = false;

function loadScript() {
  if (scriptPromise) return scriptPromise;
  scriptPromise = new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = `${ASSET_BASE}/selfie_segmentation.js`;
    s.onload = () => resolve();
    s.onerror = (_e) => reject(new Error("Failed to load selfie_segmentation.js"));
    document.head.appendChild(s);
  });
  return scriptPromise;
}

async function ensureSegmenter() {
  if (segmenter) return segmenter;
  await loadScript();
  const Ctor = window.SelfieSegmentation;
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

export async function start(video) {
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

function pump() {
  if (!active) return;
  if (loopId) return;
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

export function stop() {
  active = false;
  if (loopId) {
    clearTimeout(loopId);
    loopId = null;
  }
  // Keep `segmenter` around so re-enabling NO BG is instant; just drop
  // the cached mask so consumers don't show stale output.
  latestMask = null;
}

export function getMask() {
  return latestMask;
}
export function isActive() {
  return active;
}
export function isLoading() {
  return !!scriptPromise && !segmenter;
}
