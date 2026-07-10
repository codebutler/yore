// sys-driver.ts — Internals' platform-API boundary. DOM-typed and NOT listed
// in tsconfig.nodom.json's "files" — but the no-DOM gate (scripts/check-app-
// nodom.mjs) still type-checks it TRANSITIVELY (it's imported by the DOM-free
// views, and a tsc program shares one `lib` across every file it pulls in,
// listed or not — see the weave frame-nav.ts precedent). Most of what this
// file touches (`navigator`, `performance`, `PerformanceObserver`,
// `requestAnimationFrame`) already resolves under the gate's `webworker` lib,
// so those are spelled directly. Only `localStorage` and `window` are
// Window-only globals genuinely absent from `webworker` — those go through
// `globalScope` (an untyped `globalThis` cast) so the identifiers never
// appear as bare names, which keeps this file compiling clean under BOTH the
// no-DOM gate's lib and the root tsconfig's real `dom` lib. What's left is
// pure platform-API glue — a focused, named, typed driver (the "genuine DOM/
// imperative machinery" carve-out in gui-apps.md) — driven from the DOM-free
// views via plain function calls, never a `.hostEl()` escape hatch (the
// views need no DOM node here, just data + callbacks).

import { PerfBucketTracker, type PerfSample, type PerfNumbers } from "./store.ts";

// Untyped on purpose (see file header): never spell `localStorage`/`window`
// as bare identifiers, so this compiles under both the no-DOM gate's
// `webworker` lib (where they don't exist) and the root tsconfig's `dom` lib.
const globalScope = globalThis as any;

// ── Registry (localStorage) ────────────────────────────────────────────

export function readAllKeys(): string[] {
  const ls = globalScope.localStorage;
  const keys: string[] = [];
  for (let i = 0; i < ls.length; i++) {
    const k = ls.key(i);
    if (k != null) keys.push(k);
  }
  return keys.sort();
}

export function getItem(key: string): string | null {
  return globalScope.localStorage.getItem(key);
}

export function setItem(key: string, value: string): void {
  globalScope.localStorage.setItem(key, value);
}

export function removeItem(key: string): void {
  globalScope.localStorage.removeItem(key);
}

/** Fires on any localStorage mutation (including from other tabs/windows). */
export function onStorageChange(fn: () => void): () => void {
  globalScope.addEventListener("storage", fn);
  return () => globalScope.removeEventListener("storage", fn);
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
interface PerfEnabledNavigator extends Navigator {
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
    const deviceMemory = (navigator as PerfEnabledNavigator).deviceMemory ?? null;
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

interface ConnectionInfo extends EventTarget {
  effectiveType?: string;
  downlink?: number;
  rtt?: number;
}
interface NetworkAwareNavigator extends Navigator {
  connection?: ConnectionInfo;
}

export function networkStatus(): {
  online: boolean;
  effectiveType: string | null;
  downlink: number | null;
  rtt: number | null;
} {
  const conn = (navigator as NetworkAwareNavigator).connection;
  return {
    online: navigator.onLine,
    effectiveType: conn?.effectiveType ?? null,
    downlink: conn?.downlink ?? null,
    rtt: conn?.rtt ?? null,
  };
}

export function onNetworkChange(fn: () => void): () => void {
  globalScope.addEventListener("online", fn);
  globalScope.addEventListener("offline", fn);
  const conn = (navigator as NetworkAwareNavigator).connection;
  conn?.addEventListener?.("change", fn);
  return () => {
    globalScope.removeEventListener("online", fn);
    globalScope.removeEventListener("offline", fn);
    conn?.removeEventListener?.("change", fn);
  };
}
