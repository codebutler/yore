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
let stopMaskWarning: (() => void) | null = null;
export function installPictureDebug(): void {
  if (enabled !== undefined) return;
  let flags: { enabled: boolean; verifyDamage: boolean; damageDebug: boolean };
  try {
    const local = storageHost().local;
    flags = {
      enabled: local.get("yore.skia.pictureDebug") === "1",
      // Each partial repaint of a cached window raster is checked against a
      // full one, pixel for pixel, and a difference is logged (#2026). For
      // the `[skia-damage-detail]` line it also reads the whole backing
      // back before each repaint, so it slows every partial repaint.
      verifyDamage: local.get("yore.skia.damageVerify") === "1",
      damageDebug: local.get("yore.skia.damageDebug") === "1",
    };
  } catch {
    // Not bound yet, or a read that throws: read again at a later draw.
    return;
  }
  ({ enabled, verifyDamage, damageDebug } = flags);
  if (!enabled) return;
  const memory = () => ({
    bytes: windowPictures.bytes,
    limit: windowPictures.limit,
    ceiling: windowPictures.ceiling,
    windows: windowPictures.size,
    evictions: windowPictures.evictions,
    maskBytes: maskPictures.bytes,
    maskLimit: maskPictures.limit,
    maskCeiling: maskPictures.ceiling,
    masks: maskPictures.size,
    maskEvictions: maskPictures.evictions,
  });
  (globalThis as { yoreSkiaPictures?: unknown }).yoreSkiaPictures = {
    reset: () => {
      records.clear();
    },
    enabled: setPictureCaching,
    memory,
    dump: () => {
      const rows = [...records].map(([frame, counts]) => ({ frame, ...counts }));
      console.log("[skia-picture] window raster cache", rows, memory());
      return rows;
    },
  };
  // The mask budget is sized never to evict (skia-picture-budget.ts): an
  // eviction there restores asynchronously and invalidates every window
  // showing the icon. Say so, once.
  let warned = false;
  stopMaskWarning = maskPictures.onEviction(() => {
    if (warned) return;
    warned = true;
    console.warn("[skia-picture] icon mask budget evicted a mask", memory());
  });
}
/** Forget the flags, the counts and the debug view, and turn caching back
 *  on, so the next draw reads storage again (tests). */
export function resetPictureDebug(): void {
  enabled = undefined;
  verifyDamage = damageDebug = false;
  caching = true;
  for (const key of Object.keys(verifyCounts) as (keyof typeof verifyCounts)[])
    verifyCounts[key] = 0;
  delete (globalThis as { yoreSkiaDamageVerify?: unknown }).yoreSkiaDamageVerify;
  records.clear();
  stopMaskWarning?.();
  stopMaskWarning = null;
  delete (globalThis as { yoreSkiaPictures?: unknown }).yoreSkiaPictures;
}
export function damageVerifyEnabled(): boolean {
  return verifyDamage;
}
/** Frames whose damage repaint began with a scroll shift-copy, and what
 *  `yore.skia.damageVerify` found for the frames it checked: a harness reads
 *  `yoreSkiaDamageVerify` (the counts) to refuse an empty run, since a
 *  verify run that checked no shifted frame proves nothing about them. */
const verifyCounts = {
  copiedFrames: 0,
  copies: 0,
  checked: 0,
  mismatches: 0,
  shiftedChecked: 0,
  shiftedMismatches: 0,
};
export function noteScrollCopy(copies: number): void {
  verifyCounts.copiedFrames++;
  verifyCounts.copies += copies;
  if (damageDebug) console.info(`[skia-damage-debug] scroll shift-copy: ${String(copies)} rect(s)`);
  publishVerifyCounts();
}
/** Frames whose repaint began with a scroll shift-copy, since the last
 *  `resetPictureDebug` (tests: whether a frame copied or refused). */
export function scrollCopiedFrames(): number {
  return verifyCounts.copiedFrames;
}
export function noteDamageVerified(shifted: boolean, matches: boolean): void {
  verifyCounts.checked++;
  if (!matches) verifyCounts.mismatches++;
  if (shifted) {
    verifyCounts.shiftedChecked++;
    if (!matches) verifyCounts.shiftedMismatches++;
  }
  publishVerifyCounts();
}
function publishVerifyCounts(): void {
  if (!verifyDamage && !damageDebug) return;
  (globalThis as { yoreSkiaDamageVerify?: unknown }).yoreSkiaDamageVerify = { ...verifyCounts };
}
export function damageDebugEnabled(): boolean {
  return damageDebug;
}
export function noteDamageDebug(id: WidgetId, event: string, detail?: unknown): void {
  if (damageDebug) console.info(`[skia-damage-debug] window #${String(id)}: ${event}`, detail);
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
