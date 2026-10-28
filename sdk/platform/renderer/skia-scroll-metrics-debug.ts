// Enable before reload: localStorage["yore.skia.scrollMetricsDebug"] = "1".
// yoreSkiaScrollMetrics.dump() reports cache reuse and subtree measurements.
import { storageHost } from "../storage-host.ts";

let enabled: boolean | undefined;
let hits = 0;
let misses = 0;
let measureMs = 0;
let legacy = false;
const recentMisses: Array<{ from: string | null; to: string }> = [];

export function scrollMetricsDebugEnabled(): boolean {
  if (enabled !== undefined) return enabled;
  try {
    enabled = storageHost().local.get("yore.skia.scrollMetricsDebug") === "1";
  } catch {
    enabled = false;
  }
  if (enabled)
    (globalThis as { yoreSkiaScrollMetrics?: unknown }).yoreSkiaScrollMetrics = {
      reset: () => {
        hits = misses = measureMs = 0;
        recentMisses.length = 0;
      },
      legacy: (enabled: boolean) => {
        legacy = enabled;
      },
      dump: () => {
        const result = { hits, misses, measureMs: Math.round(measureMs * 100) / 100, recentMisses };
        console.info("[skia-scroll-metrics]", result);
        return result;
      },
    };
  return enabled;
}

/** Diagnostic A/B: restore the conservative threaded cache key. */
export function legacyScrollMetricsKey(): boolean {
  return scrollMetricsDebugEnabled() && legacy;
}

export function noteScrollMetrics(hit: boolean, elapsedMs = 0, from?: string, to?: string): void {
  if (hit) hits++;
  else {
    misses++;
    measureMs += elapsedMs;
    if (to) {
      if (recentMisses.length === 20) recentMisses.shift();
      recentMisses.push({ from: from ?? null, to });
    }
  }
}
