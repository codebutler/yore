// js/type-detect.js — VFS-level file-type detection for entries that carry no
// useful type/creator metadata (extension-less files, terminal-written blobs,
// files on read-only mounts). A provider CHAIN: VFS plugins
// (js/vfs/plugins.js — format-specific inspectors like classic-mac) get first
// claim; the terminal fallback reads the head of the file through the normal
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
// in folder-view (Filer + file picker) and the Desktop, file-opener's
// mime/openWith fallback, and the Info window's plugin section.

import { readBlob, readFork } from "./vfs/index.ts";
import { pluginsClaiming, loadPlugin } from "./vfs/plugins.js";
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

// A glyph spec: a px-* class string, or a composited icon object (a raster
// `fileImg`, or a `{ base, inside }` overlay) — the same shape paintGlyph and
// icon-glyph's GlyphSpec accept.
export type DetectionIcon =
  | string
  | { fileImg?: string; base?: string; inside?: string; [k: string]: unknown }
  | null;

export interface Detection {
  mime: string;
  description: string;
  kind: string | null;
  icon: DetectionIcon;
  openWith?: string;
  section?: { title: string; fields: Record<string, string>; covers?: string[] };
}

// The subset of a VFS entry detection reads.
interface DetectEntry {
  type?: string;
  path?: string | null;
  id?: string;
  size?: number;
}

const cache: Map<string, Promise<Detection | null>> = new Map();

/**
 * Detect the content type of a generic `file` entry. Resolves null for
 * non-file entries, unreadable paths, and content nothing identifies.
 * Concurrent calls for the same record share one in-flight detection.
 * @param entry a VFS entry (from stat/list)
 */
export function detectEntry(entry: DetectEntry | null | undefined): Promise<Detection | null> {
  if (!entry || entry.type !== "file" || !entry.path) return Promise.resolve(null);
  const key = `${entry.id || entry.path}:${entry.size ?? ""}`;
  let hit = cache.get(key);
  if (!hit) {
    hit = detect(entry);
    cache.set(key, hit);
    // Don't pin failures — a transient read error shouldn't stick all session.
    hit.catch(() => cache.delete(key));
  }
  return hit;
}

// The bounded readers handed to plugin inspect() — plugins never import
// the VFS themselves (keeps them headless-importable for bun tests).
const pluginIo = {
  readBlob,
  readFork,
  /** First n bytes of the entry's main stream as a Uint8Array. */
  async readHead(path: string, n = SNIFF_HEAD_BYTES) {
    const blob = await readBlob(path);
    if (!blob || !blob.size) return null;
    return new Uint8Array(await blob.slice(0, n).arrayBuffer());
  },
};

async function detect(entry: DetectEntry): Promise<Detection | null> {
  if (!entry.path) return null;
  // 1. Plugin providers, in table order. A plugin failure falls through
  //    rather than aborting the chain — libmagic still gets its shot.
  for (const p of pluginsClaiming(entry)) {
    try {
      const mod = await loadPlugin(p);
      const det = await mod.inspect?.(entry, pluginIo);
      if (det) {
        return {
          mime: det.mime || "application/octet-stream",
          description: det.description || "",
          kind: det.kind ?? null,
          icon: det.icon ?? (det.kind && ICON_BY_KIND[det.kind]) ?? null,
          ...(det.openWith ? { openWith: det.openWith } : {}),
          ...(det.section ? { section: det.section } : {}),
        };
      }
    } catch (err) {
      console.warn("[type-detect] plugin", p.id, "failed on", entry.path, err);
    }
  }

  // 2. Terminal fallback: libmagic content sniff.
  const head = await pluginIo.readHead(entry.path);
  if (!head) return null;
  const sniff = await sniffMagic(head);
  if (!sniff) return null;
  return { ...sniff, icon: (sniff.kind && ICON_BY_KIND[sniff.kind]) || null };
}
