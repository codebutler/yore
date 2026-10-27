// Enable before reload: localStorage["yore.skia.pictureDebug"] = "1".
// Installed by the desktop's first draw, even before any window opens.
import { storageHost } from "../storage-host.ts";
import type { WidgetId } from "./types.ts";
import { windowPictures } from "./skia-picture-budget.ts";

type Outcome = "recorded" | "reused" | "damaged" | "direct" | "allocationFailed";
let enabled: boolean | undefined;
let verifyDamage = false;
let damageDebug = false;
let caching = true;
const records = new Map<WidgetId, Record<Outcome, number>>();
export function installPictureDebug(): void {
  if (enabled !== undefined) return;
  try {
    enabled = storageHost().local.get("yore.skia.pictureDebug") === "1";
    // Each partial repaint of a cached window raster is checked against a
    // full one, pixel for pixel, and a difference is logged (#2026).
    verifyDamage = storageHost().local.get("yore.skia.damageVerify") === "1";
    damageDebug = storageHost().local.get("yore.skia.damageDebug") === "1";
  } catch {
    return;
  }
  if (!enabled) return;
  (globalThis as { yoreSkiaPictures?: unknown }).yoreSkiaPictures = {
    reset: () => records.clear(),
    enabled: (on: boolean) => {
      caching = on;
    },
    memory: () => ({
      bytes: windowPictures.bytes,
      limit: windowPictures.limit,
      windows: windowPictures.size,
    }),
    dump: () => {
      const rows = [...records].map(([frame, counts]) => ({ frame, ...counts }));
      console.log("[skia-picture] window raster cache", rows);
      return rows;
    },
    events: [] as Array<{ at: number; id: WidgetId; outcome: Outcome }>,
  };
}
export function damageVerifyEnabled(): boolean {
  return verifyDamage;
}
export function damageDebugEnabled(): boolean {
  return damageDebug;
}
export function noteDamageDebug(id: WidgetId, event: string, detail?: unknown): void {
  if (damageDebug) console.info(`[skia-damage-debug] window #${id}: ${event}`, detail);
}
export function pictureCachingEnabled(): boolean {
  return caching;
}
export function noteWindowPicture(id: WidgetId, outcome: Outcome): void {
  if (!enabled) return;
  const events = (
    globalThis as {
      yoreSkiaPictures?: { events: Array<{ at: number; id: WidgetId; outcome: Outcome }> };
    }
  ).yoreSkiaPictures?.events;
  if (events) {
    events.push({ at: performance.now(), id, outcome });
    if (events.length > 2000) events.shift();
  }
  const counts = records.get(id) ?? {
    recorded: 0,
    reused: 0,
    damaged: 0,
    direct: 0,
    allocationFailed: 0,
  };
  counts[outcome]++;
  records.set(id, counts);
}
export function forgetWindowPicture(id: WidgetId): void {
  records.delete(id);
}
