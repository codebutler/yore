// Enable before reload: localStorage["yore.skia.pictureDebug"] = "1".
// yoreSkiaPictures.dump() reports recorded vs reused window rasters.
import { storageHost } from "../storage-host.ts";
import type { WidgetId } from "./types.ts";

let enabled: boolean | undefined;
const records = new Map<WidgetId, { recorded: number; reused: number }>();
export function noteWindowPicture(id: WidgetId, reused: boolean): void {
  if (enabled === undefined) {
    try {
      enabled = storageHost().local.get("yore.skia.pictureDebug") === "1";
    } catch {
      return;
    }
    if (enabled) {
      (globalThis as { yoreSkiaPictures?: unknown }).yoreSkiaPictures = {
        reset: () => records.clear(),
        dump: () => {
          const rows = [...records].map(([frame, counts]) => ({ frame, ...counts }));
          console.log("[skia-picture] window raster cache", rows);
          return rows;
        },
      };
    }
  }
  if (!enabled) return;
  const counts = records.get(id) ?? { recorded: 0, reused: 0 };
  counts[reused ? "reused" : "recorded"]++;
  records.set(id, counts);
}
export function forgetWindowPicture(id: WidgetId): void {
  records.delete(id);
}
