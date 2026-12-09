// sys-driver.ts — Internals' platform-API boundary. DOM-free per #627/#807:
// `navigator`/`performance`/`requestAnimationFrame`/`PerformanceObserver`/
// `setInterval` are all declared standalone by the no-DOM (es2022+webworker)
// lib, so the Performance/Network/File-System reads below stay right here.
// The two globals that lib genuinely can't type — `localStorage` and
// `window` itself — are routed through the sdk/platform seam
// (outside apps/, so it's exempt from the no-DOM gate — the same posture
// sdk/system/audio/device.ts's AudioContext/GainNode seam already uses); this file only
// ever calls its plain, DOM-free-signature functions, never `window`/
// `localStorage` directly.

import { PerfBucketTracker, type PerfSample, type PerfNumbers } from "./store.ts";
import {
  readAllKeys as lsReadAllKeys,
  getItem as lsGetItem,
  setItem as lsSetItem,
  removeItem as lsRemoveItem,
  onStorageChange as lsOnStorageChange,
} from "../../sdk/system/prefs/local-storage.ts";
import {
  heapStats,
  heapPct,
  deviceMemory,
  networkStatus as platformNetworkStatus,
  onNetworkChange as platformOnNetworkChange,
} from "../../sdk/system/environment/host.ts";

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
    return heapPct();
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
    const heap = heapStats();
    const deviceMemoryVal = deviceMemory();
    onNumbers({
      lastFrame: tracker.lastFrameMs,
      fps: tracker.lastFrameMs > 0 ? 1000 / tracker.lastFrameMs : 0,
      peak: tracker.peak(),
      cores,
      longTaskCount,
      heap,
      deviceMemory: deviceMemoryVal,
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
  if (typeof navigator === "undefined") return null;
  const storage: StorageManager | null = "storage" in navigator ? navigator.storage : null;
  if (storage == null || typeof Reflect.get(storage, "estimate") !== "function") return null;
  try {
    const est = await storage.estimate();
    return {
      usage: est.usage || 0,
      quota: est.quota || 0,
    };
  } catch (e) {
    return { error: String(e && (e as Error).message ? (e as Error).message : e) };
  }
}

// ── Network status (Network → Status sub-tab) ──────────────────────────

export function networkStatus(): {
  online: boolean;
  effectiveType: string | null;
  downlink: number | null;
  rtt: number | null;
} {
  return platformNetworkStatus();
}

export function onNetworkChange(fn: () => void): () => void {
  // sdk/system/environment/host.ts's onNetworkChange already registers exactly
  // one `online`, one `offline`, and one `connection.change` listener — the
  // same set the pre-#807 version wired directly. Delegate to it alone;
  // don't add a second registration here.
  return platformOnNetworkChange(fn);
}
