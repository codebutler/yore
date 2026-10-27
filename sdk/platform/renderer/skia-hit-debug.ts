// Enable before reload: localStorage["yore.skia.hitDebug"] = "1".
// yoreSkiaHits.dump() reports retained point walks and same-point reuses.
import { storageHost } from "../storage-host.ts";

interface HitStats {
  reused: number;
  walked: number;
  visited: number;
  walkMs: number;
}
interface HitEvent {
  at: number;
  root: number;
  visited: number;
  ms: number;
  pointChanged: boolean;
  sceneChanged: boolean;
  hitChanged: boolean;
  layoutChanged: boolean;
  changedIds: number | null;
}

let stats: HitStats | null | undefined;

function fresh(): HitStats {
  return { reused: 0, walked: 0, visited: 0, walkMs: 0 };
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
        events: [] as HitEvent[],
        reset() {
          stats = fresh();
        },
        dump() {
          const current = stats!;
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

export function noteHitReuse(): void {
  if (stats) stats.reused++;
}

export function noteHitWalk(visited: number, elapsedMs: number, detail?: Omit<HitEvent, "at" | "visited" | "ms">): void {
  if (!stats) return;
  stats.walked++;
  stats.visited += visited;
  stats.walkMs += elapsedMs;
  if (detail) {
    const events = (globalThis as { yoreSkiaHits?: { events: HitEvent[] } }).yoreSkiaHits?.events;
    events?.push({ at: performance.now(), visited, ms: elapsedMs, ...detail });
    if (events && events.length > 2000) events.shift();
  }
}
