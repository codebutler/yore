// Enable before reload: localStorage["yore.skia.hitDebug"] = "1".
// yoreSkiaHits.dump() reports retained point walks and same-point reuses.
import { storageHost } from "../storage-host.ts";

interface HitStats {
  reused: number;
  spatialReused: number;
  walked: number;
  visited: number;
  walkMs: number;
}

let stats: HitStats | null | undefined;

/** @internal Test-only hook: re-read the flag after scoped storage changes. */
export function resetHitDebugForTests(): void {
  stats = undefined;
  delete (globalThis as { yoreSkiaHits?: unknown }).yoreSkiaHits;
}

function fresh(): HitStats {
  return { reused: 0, spatialReused: 0, walked: 0, visited: 0, walkMs: 0 };
}

export function hitDebugEnabled(): boolean {
  if (stats === undefined) {
    try {
      stats = storageHost().local.get("yore.skia.hitDebug") === "1" ? fresh() : null;
    } catch {
      stats = null;
    }
    if (stats)
      (globalThis as { yoreSkiaHits?: unknown }).yoreSkiaHits = {
        reset() {
          stats = fresh();
        },
        dump() {
          const current = stats;
          if (!current) throw new Error("Skia hit diagnostics are not initialized");
          const result = {
            ...current,
            walkMs: Math.round(current.walkMs * 100) / 100,
          };
          console.info("[skia-hit]", result);
          return result;
        },
      };
  }
  return stats !== null;
}

export function noteHitReuse(spatial = false): void {
  if (stats) {
    stats.reused++;
    if (spatial) stats.spatialReused++;
  }
}

export function noteHitWalk(visited: number, elapsedMs: number): void {
  if (!stats) return;
  stats.walked++;
  stats.visited += visited;
  stats.walkMs += elapsedMs;
}
