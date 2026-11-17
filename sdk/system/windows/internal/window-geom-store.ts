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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readAll(): Record<string, unknown> {
  try {
    // JSON.parse("null") → null → {}: same result the untyped
    // JSON.parse(null) coercion produced for a missing key.
    const parsed: unknown = JSON.parse(readLocalStorage(STORAGE_KEY) ?? "null");
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writeAll(all: Record<string, unknown>) {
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
  if (
    !isRecord(g) ||
    typeof g.left !== "number" ||
    typeof g.top !== "number" ||
    typeof g.width !== "number" ||
    typeof g.height !== "number"
  )
    return null;
  return { left: g.left, top: g.top, width: g.width, height: g.height };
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
  Reflect.deleteProperty(all, key);
  writeAll(all);
}
