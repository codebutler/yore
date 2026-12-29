// sdk/system/files/internal/type-detect.js — VFS-level file-type detection for entries that carry no
// useful type/creator metadata or have contested extensions (terminal-written
// blobs, user-added ROMs, files on read-only mounts). A provider CHAIN: VFS plugins
// (sdk/system/files/internal/plugins.ts — format-specific inspectors like classic-mac) get first
// claim; the terminal fallback reads the head of the file through the normal
// VFS seam (openReadSource — works on every backing: userFS, mounted ISOs, network
// shares) and identifies it with REAL libmagic (sdk/system/files/internal/magic.js → the vendored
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

import { promiseFrom } from "../../../std/promise.ts";
import { readBlob, readFork } from "../../files.ts";
import { boundFileSystem } from "./files-binding.ts";
import { pluginsClaiming, loadPlugin, type PluginIo } from "./plugins.ts";
import { sniffMagic } from "./magic.ts";
import { SNIFF_HEAD_BYTES } from "./magic-contract.ts";
import type { GlyphIcon, GlyphSpec } from "../../../platform/renderer/glyph-contract.ts";

// kind → glyph class, same families external-drop assigns at import time
// (matches vfs/mime.js's iconForMime, plus the archive family).
const ICON_BY_KIND: Partial<Record<string, GlyphIcon>> = {
  image: "px-image",
  audio: "px-volume-1",
  video: "px-video",
  doc: "px-file-text",
  archive: "px-archive",
};

// A glyph spec: a px-* class string, or a composited icon object (a raster
// `fileImg`, or a `{ base, inside }` overlay) — the same shape paintGlyph and
// icon-glyph's GlyphSpec accept.
export type DetectionIcon = GlyphSpec | null;

export interface Detection {
  mime: string;
  description: string;
  kind: string | null;
  icon: DetectionIcon;
  openWith?: string;
  section?: { title: string; fields: Record<string, string>; covers?: string[] };
}

// The subset of a VFS entry detection reads. Plugins receive the whole entry
// (including plugin metadata such as macType/forks), so this only
// names what the chain itself touches.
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
  const key = `${entry.id || entry.path}:${String(entry.size ?? "")}`;
  let hit = cache.get(key);
  if (!hit) {
    hit = detect(entry);
    cache.set(key, hit);
    // Don't pin failures — a transient read error shouldn't stick all session.
    hit.catch(() => cache.delete(key));
  }
  return hit;
}

/** What is read of a file on another computer: past the deepest signature
 *  told from (a disk volume's, at 64 KB), and sent in one answer. */
const FAR_HEAD_BYTES = 128 * 1024;

// The bounded readers handed to plugin inspect() — plugins never import
// the VFS themselves (keeps them headless-importable for bun tests).
const isFar = async (path: string) => (await boundFileSystem().readHead?.(path, 0)) !== undefined;
const pluginIo: PluginIo = {
  isFar,
  // A file that is far away is told by its start alone: a plugin that wants
  // all of it leaves it to the next in the chain.
  readBlob: async (path) => ((await isFar(path)) ? null : readBlob(path)),
  readFork,
  /** First n bytes of the entry's main stream as a Uint8Array. */
  async readHead(path: string, n = SNIFF_HEAD_BYTES) {
    const length = Math.min(Math.max(0, n), SNIFF_HEAD_BYTES);
    if (!length) return null;
    const far = await boundFileSystem().readHead?.(path, Math.min(length, FAR_HEAD_BYTES));
    if (far !== undefined) return far?.length ? far : null;
    const source = await boundFileSystem().openReadSource(path);
    if (source instanceof Blob) {
      if (!source.size) return null;
      return new Uint8Array(await source.slice(0, length).arrayBuffer());
    }
    try {
      const chunks: Uint8Array[] = [];
      let offset = 0;
      while (offset < Math.min(length, source.size)) {
        const chunk = await source.read(offset, Math.min(65536, length - offset));
        if (!chunk.length) break;
        chunks.push(chunk);
        offset += chunk.length;
      }
      if (!offset) return null;
      const head = new Uint8Array(offset);
      let written = 0;
      for (const chunk of chunks) {
        head.set(chunk, written);
        written += chunk.length;
      }
      return head;
    } finally {
      await source.close();
    }
  },
};

async function detect(entry: DetectEntry, io: PluginIo = pluginIo): Promise<Detection | null> {
  if (!entry.path) return null;
  // 1. Plugin providers, in table order. A plugin failure falls through
  //    rather than aborting the chain — libmagic still gets its shot.
  for (const p of pluginsClaiming(entry)) {
    try {
      const mod = await loadPlugin(p);
      const det = await mod.inspect?.(entry, io);
      if (det) {
        return {
          mime: det.mime || "application/octet-stream",
          description: det.description || "",
          kind: det.kind ?? null,
          icon: det.icon ?? (det.kind ? ICON_BY_KIND[det.kind] : null) ?? null,
          ...(det.openWith ? { openWith: det.openWith } : {}),
          ...(det.section ? { section: det.section } : {}),
        };
      }
    } catch (err) {
      console.warn("[type-detect] plugin", p.id, "failed on", entry.path, err);
    }
  }

  // 2. Terminal fallback: libmagic content sniff.
  const head = await io.readHead(entry.path);
  if (!head) return null;
  const sniff = await sniffMagic(head);
  if (!sniff) return null;
  return { ...sniff, icon: (sniff.kind && ICON_BY_KIND[sniff.kind]) || null };
}

// A file that isn't a VFS record — its bytes come from somewhere else (a file
// inside an open archive). Everything the detection chain reads, provided
// in-memory: the classic-Mac Finder metadata + resource fork (folded-record
// path), and a lazy data-fork reader (the PE-icon / libmagic paths call it, so
// a big executable is only pulled when a plugin actually claims it).
export interface DetectBytesSource {
  name: string;
  size?: number;
  macType?: string;
  macCreator?: string;
  finderFlags?: number;
  rsrc?: Blob | null;
  readData(): Promise<Blob | null>;
}

/**
 * Run the SAME plugin/libmagic detection chain used for VFS records against
 * loose bytes — so a caller with content that isn't a record (Archiver, a file
 * inside a .sit/.zip) gets identical icons (classic-Mac fork icons, Windows PE
 * icons, mime-family glyphs) from one codepath. Not cached (no stable record
 * id); the caller owns any caching.
 */
export function detectBytes(src: DetectBytesSource): Promise<Detection | null> {
  const entry: Record<string, unknown> = {
    type: "file",
    // A synthetic path — plugins gate on its extension and read through `io`
    // (which ignores the path), never the real VFS.
    path: `mem:/${src.name}`,
    name: src.name,
    origName: src.name,
    size: src.size ?? 0,
  };
  if (typeof src.macType === "string") entry.macType = src.macType;
  if (typeof src.macCreator === "string") entry.macCreator = src.macCreator;
  if (typeof src.finderFlags === "number") entry.finderFlags = src.finderFlags;
  if (src.rsrc) entry.forks = { rsrc: src.rsrc };

  let dataBlob: Blob | null | undefined;
  const loadData = async (): Promise<Blob | null> => {
    if (dataBlob === undefined) dataBlob = await src.readData();
    return dataBlob;
  };
  const io: PluginIo = {
    readBlob: () => loadData(),
    readFork: (_path, name) => promiseFrom(() => (name === "rsrc" ? (src.rsrc ?? null) : null)),
    async readHead(_path, n = SNIFF_HEAD_BYTES) {
      const blob = await loadData();
      if (!blob || !blob.size) return null;
      return new Uint8Array(await blob.slice(0, n).arrayBuffer());
    },
  };
  return detect(entry as DetectEntry, io);
}
