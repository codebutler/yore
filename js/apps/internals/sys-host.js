// sys-host.js — the DOM/browser-API boundary for Internals' toolkit view.
//
// Plain JS (outside tsconfig.nodom.json's no-DOM gate) because it touches
// globals the app's webworker-only lib doesn't resolve: `localStorage` (a
// Window-only synchronous API — not available to workers, so not typed
// under the nodom gate's `webworker` lib), a `requestAnimationFrame` sampling
// loop, `PerformanceObserver` longtask entries, `performance.memory` (a
// Chromium-only extension typed on the main-thread `Performance`, not the
// worker one), and `navigator.connection`/`navigator.storage`. Mirrors the
// established "dom-host.js" split (js/apps/gui-apps.md "DOM-owning machinery
// that genuinely can't be expressed... goes in a dom-host.js reached via
// hostEl escape hatches"): the DOM-owning machinery lives here as plain
// functions; view.ts only ever calls these, never touches the globals
// directly.

// DataTable wraps the shared <cb-table> component, which isn't
// self-contained (see its doc comment in sdk/gui/toolkit.ts) — the
// consuming app must adopt its stylesheet itself (passed through
// toolkitApp's `styles` opt in index.ts).
import { importCss } from "../../css-import.js";
export const tableSheet = importCss(import.meta.url, "../../../css/cb-table.css");

// ── Registry (localStorage) ────────────────────────────────────────────

export function readAllKeys() {
  const keys = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k != null) keys.push(k);
  }
  return keys.sort();
}

export function getItem(key) {
  return localStorage.getItem(key);
}

export function setItem(key, value) {
  localStorage.setItem(key, value);
}

export function removeItem(key) {
  localStorage.removeItem(key);
}

/** Fires on any localStorage mutation (including from other tabs/windows). */
export function onStorageChange(fn) {
  window.addEventListener("storage", fn);
  return () => window.removeEventListener("storage", fn);
}

// ── Performance sampling ───────────────────────────────────────────────
//
// Drives a rAF loop + 500ms bucket commits (worst-case-per-bucket, so brief
// spikes stay visible) — the exact cadence the classic Performance tab used.
// `onSample(snapshot)` fires once per committed bucket; `onNumbers(stats)`
// fires every 500ms with the numeric-strip data. Returns a stop function.

const FRAME_BUF = 120;
const BUCKET_MS = 500;

export function startPerfMonitor({ onSample, onNumbers }) {
  const frames = new Float32Array(FRAME_BUF); // ms per frame (bucket max)
  const memHist = new Float32Array(FRAME_BUF); // heap fraction 0..1
  let frameIdx = 0;
  let frameCount = 0;
  let lastT = performance.now();
  let bucketStart = lastT;
  let bucketMax = 0;
  let lastFrame = 0;
  let longTaskCount = 0;
  let raf = 0;
  let stopped = false;

  function currentHeapPct() {
    const m = /** @type {any} */ (performance).memory;
    if (m && m.totalJSHeapSize) return m.usedJSHeapSize / m.totalJSHeapSize;
    return 0;
  }

  function commitBucket() {
    const heap = currentHeapPct();
    frames[frameIdx] = bucketMax;
    memHist[frameIdx] = heap;
    frameIdx = (frameIdx + 1) % FRAME_BUF;
    frameCount++;
    bucketMax = 0;
    onSample({
      frames: frames.slice(),
      memHist: memHist.slice(),
      frameIdx,
      frameCount,
      shownFrameTime: frames[(frameIdx - 1 + FRAME_BUF) % FRAME_BUF],
      shownHeapPct: heap,
    });
  }

  function tick(t) {
    if (stopped) return;
    const dt = t - lastT;
    lastT = t;
    lastFrame = dt;
    if (dt > bucketMax) bucketMax = dt;
    while (t - bucketStart >= BUCKET_MS) {
      commitBucket();
      bucketStart += BUCKET_MS;
    }
    raf = requestAnimationFrame(tick);
  }
  raf = requestAnimationFrame(tick);

  let longTaskObs = null;
  if (typeof PerformanceObserver === "function") {
    try {
      longTaskObs = new PerformanceObserver((list) => {
        longTaskCount += list.getEntries().length;
      });
      longTaskObs.observe({ entryTypes: ["longtask"] });
    } catch {
      longTaskObs = null;
    }
  }

  function refreshNumbers() {
    const cores = navigator.hardwareConcurrency || 0;
    let peak = 0;
    for (let i = 0; i < frameCount && i < FRAME_BUF; i++) {
      if (frames[i] > peak) peak = frames[i];
    }
    const fps = lastFrame > 0 ? 1000 / lastFrame : 0;
    const m = /** @type {any} */ (performance).memory;
    const deviceMemory = /** @type {any} */ (navigator).deviceMemory ?? null;
    onNumbers({
      lastFrame,
      fps,
      peak,
      cores,
      longTaskCount,
      heap:
        m && m.totalJSHeapSize
          ? { used: m.usedJSHeapSize, total: m.totalJSHeapSize, limit: m.jsHeapSizeLimit }
          : null,
      deviceMemory,
    });
  }
  refreshNumbers();
  const numTick = setInterval(refreshNumbers, 500);

  return function stop() {
    stopped = true;
    cancelAnimationFrame(raf);
    clearInterval(numTick);
    if (longTaskObs) {
      try {
        longTaskObs.disconnect();
      } catch {
        /* ignore */
      }
    }
  };
}

// ── Storage estimate (File System tab) ─────────────────────────────────

export async function storageEstimate() {
  if (!navigator.storage?.estimate) return null;
  try {
    const est = await navigator.storage.estimate();
    return { usage: est.usage || 0, quota: est.quota || 0 };
  } catch (e) {
    return { error: String(e && e.message ? e.message : e) };
  }
}

// ── Network status (Network → Status sub-tab) ──────────────────────────

export function networkStatus() {
  const conn = /** @type {any} */ (navigator).connection;
  return {
    online: navigator.onLine,
    effectiveType: conn?.effectiveType ?? null,
    downlink: conn?.downlink ?? null,
    rtt: conn?.rtt ?? null,
  };
}

export function onNetworkChange(fn) {
  window.addEventListener("online", fn);
  window.addEventListener("offline", fn);
  const conn = /** @type {any} */ (navigator).connection;
  if (conn?.addEventListener) conn.addEventListener("change", fn);
  return () => {
    window.removeEventListener("online", fn);
    window.removeEventListener("offline", fn);
    if (conn?.removeEventListener) conn.removeEventListener("change", fn);
  };
}
