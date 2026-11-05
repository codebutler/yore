import { noteSkiaPicture, type SkiaPictureKind } from "./skia-performance.ts";
// Enable before reload: localStorage["yore.skia.pictureDebug"] = "1".
// Installed by the desktop's first draw, even before any window opens.
import { storageHost } from "../storage-host.ts";
import type { WidgetId } from "./types.ts";
import { maskPictures, windowPictures } from "./skia-picture-budget.ts";

type Outcome = "recorded" | "reused" | "damaged" | "direct" | "allocationFailed" | "held";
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
    enabled: setPictureCaching,
    memory: () => ({
      bytes: windowPictures.bytes,
      limit: windowPictures.limit,
      windows: windowPictures.size,
      evictions: windowPictures.evictions,
      maskBytes: maskPictures.bytes,
      maskLimit: maskPictures.limit,
      masks: maskPictures.size,
      maskEvictions: maskPictures.evictions,
    }),
    dump: () => {
      const rows = [...records].map(([frame, counts]) => ({ frame, ...counts }));
      console.log("[skia-picture] window raster cache", rows);
      return rows;
    },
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
/** Turn window picture caching on or off: `yoreSkiaPictures.enabled`, and
 *  tests that need every root painted live. */
export function setPictureCaching(on: boolean): void {
  caching = on;
}
export function noteWindowPicture(
  id: WidgetId,
  outcome: Outcome,
  kind: SkiaPictureKind = "window",
): void {
  noteSkiaPicture(id, kind, outcome);
  if (!enabled) return;
  const counts = records.get(id) ?? {
    recorded: 0,
    reused: 0,
    damaged: 0,
    direct: 0,
    allocationFailed: 0,
    held: 0,
  };
  counts[outcome]++;
  records.set(id, counts);
}
export function forgetWindowPicture(id: WidgetId): void {
  records.delete(id);
}
