// Per-window geometry persistence. Stores {left, top, width, height} in
// localStorage keyed by a string identity (typically `${app}` for
// singletons or `${app}:${instanceKey}` for multi-window apps). The keys
// are minted by mountWindow from the same fields it uses for window
// caching, so a window that's eligible for cache deduplication is also
// eligible for geometry restore.
//
// Apps with their own geometry storage (Stickies persists into the VFS
// record) opt out via `rememberGeom: false` in the mount manifest.

import { readLocalStorage, writeLocalStorage } from "../../../platform/storage.ts";

const STORAGE_KEY = "yore.window-geoms";

type GeomRecord = { left: number; top: number; width: number; height: number };

function readAll(): Record<string, GeomRecord | undefined> {
  try {
    // JSON.parse("null") → null → {}: same result the untyped
    // JSON.parse(null) coercion produced for a missing key.
    return JSON.parse(readLocalStorage(STORAGE_KEY) ?? "null") || {};
  } catch {
    return {};
  }
}

function writeAll(all: Record<string, GeomRecord | undefined>) {
  try {
    writeLocalStorage(STORAGE_KEY, JSON.stringify(all));
  } catch {
    /* private mode, quota, etc. */
  }
}

export function loadGeom(key: string | number) {
  if (!key) return null;
  const all = readAll();
  const g = all[key];
  if (!g || typeof g !== "object") return null;
  return g;
}

export function saveGeom(key: string | number, geom: GeomRecord) {
  if (!key) return;
  const all = readAll();
  all[key] = geom;
  writeAll(all);
}

export function forgetGeom(key: string) {
  if (!key) return;
  const all = readAll();
  if (!(key in all)) return;
  delete all[key];
  writeAll(all);
}
