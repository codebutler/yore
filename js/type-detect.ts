// js/type-detect.js — VFS-level file-type detection for entries that carry no
// useful type/creator metadata (extension-less files, terminal-written blobs,
// files on read-only mounts). Reads the head of the file through the normal
// VFS seam (readBlob — works on every backing: userFS, mounted ISOs, network
// shares) and identifies it with REAL libmagic (js/magic.js → the vendored
// file/libmagic 5.45 wasm, off-main-thread).
//
// Results are cached in memory only, keyed by record id + size — never
// persisted onto the record (read-only filesystems couldn't take the write,
// and the cache rebuilds cheaply per session). A same-size in-place rewrite
// can serve a stale hit until reload; acceptable for a glimpse-level feature.
//
// Consumers: Quick Look's unknown-file preview, the progressive icon upgrade
// in folder-view (Filer + file picker) and the Desktop, and file-opener's
// mime fallback.

import { readBlob } from "./vfs/index.ts";
import { sniffMagic } from "./magic.ts";
import { SNIFF_HEAD_BYTES } from "./magic-core.ts";

// kind → glyph class, same families external-drop assigns at import time
// (matches vfs/mime.js's iconForMime, plus the archive family).
const ICON_BY_KIND: Record<string, string> = {
  image: "px-image",
  audio: "px-volume-1",
  video: "px-video",
  doc: "px-file-text",
  archive: "px-archive",
};

export type Detection = {
  mime: string;
  description: string;
  kind: string | null;
  icon: string | null;
};

// The slice of a VFS entry (from stat/list) detection reads.
type DetectableEntry = {
  id?: string;
  type?: string;
  path?: string | null;
  size?: number;
} | null;

const cache: Map<string, Promise<Detection | null>> = new Map();

/**
 * Detect the content type of a generic `file` entry. Resolves null for
 * non-file entries, unreadable paths, and content libmagic can't identify.
 * Concurrent calls for the same record share one in-flight detection.
 */
export function detectEntry(entry: DetectableEntry): Promise<Detection | null> {
  if (!entry || entry.type !== "file" || !entry.path) return Promise.resolve(null);
  const key = `${entry.id || entry.path}:${entry.size ?? ""}`;
  let hit = cache.get(key);
  if (!hit) {
    hit = detect(entry.path);
    cache.set(key, hit);
    // Don't pin failures — a transient read error shouldn't stick all session.
    hit.catch(() => cache.delete(key));
  }
  return hit;
}

async function detect(path: string): Promise<Detection | null> {
  const blob = await readBlob(path);
  if (!blob || !blob.size) return null;
  const head = new Uint8Array(await blob.slice(0, SNIFF_HEAD_BYTES).arrayBuffer());
  const sniff = await sniffMagic(head);
  if (!sniff) return null;
  return { ...sniff, icon: (sniff.kind && ICON_BY_KIND[sniff.kind]) || null };
}
