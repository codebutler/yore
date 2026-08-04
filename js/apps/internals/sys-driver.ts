// sys-driver.ts — Internals' platform-API boundary. DOM-free per #627/#807:
// `navigator`/`performance`/`requestAnimationFrame`/`PerformanceObserver`/
// `setInterval` are all declared standalone by the no-DOM (es2022+webworker)
// lib, so the Performance/Network/File-System reads below stay right here.
// The two globals that lib genuinely can't type — `localStorage` and
// `window` itself — are routed through the loose `js/browser-env.ts` seam
// (outside js/apps/, so it's exempt from the no-DOM gate — the same posture
// js/audio.js's AudioContext/GainNode seam already uses); this file only
// ever calls its plain, DOM-free-signature functions, never `window`/
// `localStorage` directly.

import { PerfBucketTracker, type PerfSample, type PerfNumbers } from "./store.ts";
import {
  readAllKeys as lsReadAllKeys,
  getItem as lsGetItem,
  setItem as lsSetItem,
  removeItem as lsRemoveItem,
  onStorageChange as lsOnStorageChange,
  onWindowNetworkEvents,
} from "../../browser-env.ts";

// ── Registry (localStorage) ────────────────────────────────────────────

export function readAllKeys(): string[] {
  return lsReadAllKeys();
}

export function getItem(key: string): string | null {
  return lsGetItem(key);
}

export function setItem(key: string, value: string): void {
  lsSetItem(key, value);
}

export function removeItem(key: string): void {
  lsRemoveItem(key);
}

/** Fires on any localStorage mutation (including from other tabs/windows). */
export function onStorageChange(fn: () => void): () => void {
  return lsOnStorageChange(fn);
}

// ── Performance sampling ───────────────────────────────────────────────
//
// Drives a rAF loop + the PerfBucketTracker's 500ms bucket commits (the
// exact cadence the classic Performance tab used). `onSample(snapshot)`
// fires once per committed bucket; `onNumbers(stats)` fires every 500ms
// with the numeric-strip data. Returns a stop function.

interface PerformanceMemory {
  usedJSHeapSize: number;
  totalJSHeapSize: number;
  jsHeapSizeLimit: number;
}
// Standalone (no `extends Navigator`/`extends WorkerNavigator`): this file
// compiles under BOTH the no-DOM lib (nodom.json, direct) and the full-DOM
// lib (drivers.json, transitively reached via app-registry's dynamic
// `import()` graph) — `Navigator` and `WorkerNavigator` each exist under
// only one of the two, so a base-extending interface would break the other
// compilation. Bouncing the cast through `unknown` (see below) makes it
// independent of whichever concrete type `navigator` resolves to.
interface PerfEnabledNavigator {
  deviceMemory?: number;
}

export function startPerfMonitor(opts: {
  onSample: (s: PerfSample) => void;
  onNumbers: (n: PerfNumbers) => void;
}): () => void {
  const { onSample, onNumbers } = opts;
  const tracker = new PerfBucketTracker();
  let lastT = performance.now();
  let bucketStart = lastT;
  let longTaskCount = 0;
  let raf = 0;
  let stopped = false;

  function currentHeapPct(): number {
    const m = (performance as Performance & { memory?: PerformanceMemory }).memory;
    if (m && m.totalJSHeapSize) return m.usedJSHeapSize / m.totalJSHeapSize;
    return 0;
  }

  function tick(t: number): void {
    if (stopped) return;
    const dt = t - lastT;
    lastT = t;
    tracker.recordFrame(dt);
    while (t - bucketStart >= 500) {
      onSample(tracker.commitBucket(currentHeapPct()));
      bucketStart += 500;
    }
    raf = requestAnimationFrame(tick);
  }
  raf = requestAnimationFrame(tick);

  let longTaskObs: PerformanceObserver | null = null;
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

  function refreshNumbers(): void {
    const cores = navigator.hardwareConcurrency || 0;
    const m = (performance as Performance & { memory?: PerformanceMemory }).memory;
    const deviceMemory = (navigator as unknown as PerfEnabledNavigator).deviceMemory ?? null;
    onNumbers({
      lastFrame: tracker.lastFrameMs,
      fps: tracker.lastFrameMs > 0 ? 1000 / tracker.lastFrameMs : 0,
      peak: tracker.peak(),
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

export async function storageEstimate(): Promise<
  { usage: number; quota: number } | { error: string } | null
> {
  if (!navigator.storage?.estimate) return null;
  try {
    const est = await navigator.storage.estimate();
    return { usage: est.usage || 0, quota: est.quota || 0 };
  } catch (e) {
    return { error: String(e && (e as Error).message ? (e as Error).message : e) };
  }
}

// ── Network status (Network → Status sub-tab) ──────────────────────────

// Standalone (no `extends EventTarget`/`extends WorkerNavigator`) for the
// same dual-compilation reason as `PerfEnabledNavigator` above — only the
// two methods this file actually calls are declared.
interface ConnectionInfo {
  effectiveType?: string;
  downlink?: number;
  rtt?: number;
  addEventListener?: (type: string, fn: () => void) => void;
  removeEventListener?: (type: string, fn: () => void) => void;
}
interface NetworkAwareNavigator {
  connection?: ConnectionInfo;
}

export function networkStatus(): {
  online: boolean;
  effectiveType: string | null;
  downlink: number | null;
  rtt: number | null;
} {
  const conn = (navigator as unknown as NetworkAwareNavigator).connection;
  return {
    online: navigator.onLine,
    effectiveType: conn?.effectiveType ?? null,
    downlink: conn?.downlink ?? null,
    rtt: conn?.rtt ?? null,
  };
}

export function onNetworkChange(fn: () => void): () => void {
  const offWindow = onWindowNetworkEvents(fn);
  const conn = (navigator as unknown as NetworkAwareNavigator).connection;
  conn?.addEventListener?.("change", fn);
  return () => {
    offWindow();
    conn?.removeEventListener?.("change", fn);
  };
}
