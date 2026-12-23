// Thumbnails: which files show a picture of their content in place of their
// glyph, and that picture as a glyph spec. Filer (icons, list and column
// rows), the file picker and the desktop ask through `upgradeGlyph`.
//
// A file gets one when its content is a picture (an image record, or a file
// detected as a raster image), a movie, a PDF (its first page) or text (a
// Page, a note, a text file — its opening lines greeked on paper). Nothing
// is fetched from a neighbor, wherever their folders are mounted: a peer's
// folder must not pull every picture over YoreNet just to be listed. Very
// large files are skipped too.
//
// The drawing is the host's thumbnail engine (sdk/platform/thumbnails.ts,
// in a worker on the browser host); this module only reads the file and
// picks the source. Results are cached by file, version and device size,
// at most two are made at once, and a request whose every asker went away
// (a tile disposed, a folder left) before it started is dropped.
//
// `localStorage["yore.files.thumbnailDebug"]="1"` traces each request
// (`[thumbnails]`).

import { flagLog } from "../../../platform/perf-debug.ts";
import { pdfEngine } from "../../../platform/pdf.ts";
import {
  hasThumbnailEngine,
  thumbnailEngine,
  type ThumbnailSource,
} from "../../../platform/thumbnails.ts";
import type { GlyphSpec } from "../../../platform/renderer/glyph-contract.ts";
import { desktopEnvironment } from "../../environment/internal/ui-environment.ts";
import { listMounts, readBlob, resolveAlias } from "../../files.ts";
import { realPathOf } from "../../files/internal/files-binding.ts";
import { openReadSource } from "../../files/internal/open-read-source.ts";
import { detectEntry } from "../../files/internal/type-detect.ts";
import { upgradeGlyphSpecWhenDetected } from "../../icons.ts";

/** What this module reads of a file entry. */
export interface ThumbnailEntry {
  readonly type?: string;
  readonly path?: string | null;
  readonly id?: string;
  readonly size?: number;
  readonly modifiedAt?: number;
}

/** Larger files keep their glyph: decoding them for an icon costs too much. */
export const MAX_IMAGE_BYTES = 40 * 1024 * 1024;
export const MAX_PDF_BYTES = 60 * 1024 * 1024;
/** Where a movie would be read whole into memory; elsewhere its size is free. */
export const MAX_READ_MOVIE_BYTES = 100 * 1024 * 1024;
const TEXT_BYTES = 4096;
const TEXT_LINES = 48;
const MAX_RUNNING = 2;
const CACHE_LIMIT = 400;

const log = (...values: unknown[]) => {
  flagLog("yore.files.thumbnailDebug", "thumbnails", ...values);
};

/** Whether the file at `path` is a neighbor's, or a link on the way leads to
 *  one. */
async function onNeighbor(path: string): Promise<boolean> {
  const shared = listMounts().filter((mount) => mount.backend === "neighbors");
  const inShared = (at: string) =>
    shared.some((mount) => at === mount.path || at.startsWith(`${mount.path}/`));
  // By name first: following a neighbor's path would ask the neighbor.
  if (!shared.length || inShared(path)) return shared.length > 0;
  const real = await realPathOf(path);
  return real !== null && inShared(real);
}

/** The kind of thumbnail a detected MIME type gets, or null for none. */
export function thumbnailKindForMime(
  mime: string,
  kind: string | null,
): "image" | "video" | "pdf" | "text" | null {
  if (mime === "image/svg+xml") return null; // a worker cannot decode SVG
  if (kind === "image" || mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  if (mime === "application/pdf") return "pdf";
  if (mime.startsWith("text/") || mime === "application/json") return "text";
  return null;
}

/** The opening lines of a text, as a greeked page shows them. */
export function openingLines(text: string): string[] {
  return text.slice(0, TEXT_BYTES).split(/\r?\n/).slice(0, TEXT_LINES);
}

/** The file's first `count` bytes as text; the rest is not read. */
async function openingText(path: string, count: number): Promise<string> {
  const source = await openReadSource(path);
  if (source instanceof Blob) return source.slice(0, count).text();
  try {
    return new TextDecoder().decode(await source.read(0, Math.min(count, source.size)));
  } finally {
    await source.close();
  }
}

/** A movie's bytes: a host that has them without reading the file gives them
 *  whatever their size. */
async function movieSource(path: string): Promise<ThumbnailSource | null> {
  if (!thumbnailEngine().movies) return null;
  const source = await openReadSource(path);
  if (source instanceof Blob) return { kind: "video", bytes: source };
  await source.close();
  if (source.size > MAX_READ_MOVIE_BYTES) return null;
  return { kind: "video", bytes: await readBlob(path) };
}

async function textOf(entry: ThumbnailEntry, path: string): Promise<string | null> {
  if (entry.type !== "page") return openingText(path, TEXT_BYTES);
  const text = await (await readBlob(path)).text();
  const [{ safeRichTextDocumentPreview }, { richTextDocumentPolicy }] = await Promise.all([
    import("../../../gui/rich-text-preview.ts"),
    import("../../../gui/rich-text-codec.ts"),
  ]);
  return safeRichTextDocumentPreview(
    text,
    richTextDocumentPolicy(() => false),
  );
}

/** An image's bytes, unless it is too large. The entry's own size is checked
 *  first (no read); a record that does not know its size is checked once
 *  read. */
async function imageSource(size: number, path: string): Promise<ThumbnailSource | null> {
  if (size > MAX_IMAGE_BYTES) return null;
  const bytes = await readBlob(path);
  return bytes.size > MAX_IMAGE_BYTES ? null : { kind: "image", bytes };
}

async function pdfPage(path: string, px: number): Promise<ThumbnailSource | null> {
  const blob = await readBlob(path);
  if (blob.size > MAX_PDF_BYTES) return null;
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const engine = pdfEngine();
  const doc = await engine.open(bytes, { password: () => Promise.resolve(null) });
  try {
    const first = doc.pageSizes[0];
    if (!first) return null;
    const scale = px / Math.max(first.width, first.height, 1);
    return { kind: "page", pixels: await engine.rasterize(doc.id, 0, scale) };
  } finally {
    doc.close();
  }
}

async function sourceFor(entry: ThumbnailEntry, px: number): Promise<ThumbnailSource | null> {
  const path = entry.path;
  if (!path || (await onNeighbor(path))) return null;
  const size = entry.size ?? 0;
  switch (entry.type) {
    case "image":
      return imageSource(size, path);
    case "movie":
      return movieSource(path);
    case "page":
    case "note":
    case "txt":
    case "wren": {
      const text = await textOf(entry, path);
      return text === null ? null : { kind: "text", lines: openingLines(text) };
    }
    case "file": {
      const detection = await detectEntry(entry);
      if (!detection) return null;
      switch (thumbnailKindForMime(detection.mime, detection.kind)) {
        case "image":
          return imageSource(size, path);
        case "video":
          return movieSource(path);
        case "pdf":
          return size > MAX_PDF_BYTES ? null : pdfPage(path, px);
        case "text": {
          const text = await textOf(entry, path);
          return text === null ? null : { kind: "text", lines: openingLines(text) };
        }
        default:
          return null;
      }
    }
    default:
      return null;
  }
}

interface Job {
  readonly promise: Promise<GlyphSpec | null>;
  readonly askers: Set<AbortSignal | null>;
}

const cache = new Map<string, Job>();
const queue: Array<() => void> = [];
let running = 0;

function pump(): void {
  while (running < MAX_RUNNING && queue.length) {
    const next = queue.shift();
    if (!next) throw new Error("Thumbnail queue entry is missing");
    next();
  }
}

function request(
  key: string,
  make: () => Promise<GlyphSpec | null>,
  signal: AbortSignal | null,
): Promise<GlyphSpec | null> {
  const cached = cache.get(key);
  if (cached) {
    cache.delete(key); // keep it last: the least recently asked go first
    cache.set(key, cached);
    cached.askers.add(signal);
    return cached.promise;
  }
  const askers = new Set<AbortSignal | null>([signal]);
  let resolve!: (spec: GlyphSpec | null) => void;
  const job: Job = { promise: new Promise((r) => (resolve = r)), askers };
  cache.set(key, job);
  while (cache.size > CACHE_LIMIT) {
    const first = cache.keys().next();
    if (first.done) throw new Error("Thumbnail cache has no eviction candidate");
    cache.delete(first.value);
  }
  queue.push(() => {
    if (![...askers].some((asker) => !asker?.aborted)) {
      log("dropped", key);
      if (cache.get(key) === job) cache.delete(key); // nobody waited; ask again later
      resolve(null);
      return;
    }
    running++;
    const started = performance.now();
    make()
      .catch((error: unknown) => {
        // A failure is not an answer: the next ask tries again.
        log("failed", key, error instanceof Error ? error.message : error);
        if (cache.get(key) === job) cache.delete(key);
        return null;
      })
      .then((spec) => {
        log(spec ? "made" : "none", key, `${(performance.now() - started).toFixed(0)}ms`);
        resolve(spec);
      })
      .finally(() => {
        running--;
        pump();
      })
      .catch((error: unknown) => {
        // A diagnostic or synchronous queued callback can fail outside make's
        // catch; surface that exact callback failure on the host error path.
        queueMicrotask(() => {
          throw error;
        });
      });
  });
  pump();
  return job.promise;
}

function deviceScale(): number {
  try {
    return desktopEnvironment().services.geometry.read().scale || 1;
  } catch {
    return 1;
  }
}

/** The thumbnail of `entry` drawn for a `size`-pixel glyph box, or null
 *  when it has none (not a picture, movie, PDF or text; too large; on a
 *  neighbor; undecodable; or the host has no thumbnail engine). Aliases
 *  show their target's. */
export async function thumbnailGlyph(
  entry: ThumbnailEntry,
  size: number,
  signal?: AbortSignal,
): Promise<GlyphSpec | null> {
  if (!hasThumbnailEngine()) return null; // this host draws none: keep the glyph
  let target: ThumbnailEntry | null = entry;
  if (entry.type === "alias") {
    if (!entry.path) return null;
    target = await resolveAlias(entry.path).catch(() => null);
  }
  if (!target?.path || signal?.aborted) return null;
  const px = Math.max(1, Math.round(size * deviceScale()));
  const key = `${target.id ?? target.path}|${String(target.modifiedAt ?? "")}|${String(target.size ?? "")}|${String(px)}`;
  return request(
    key,
    async () => {
      const source = await sourceFor(target, px);
      if (!source) return null;
      const pixels = await thumbnailEngine().render(source, px);
      return pixels ? { pixels } : null;
    },
    signal ?? null,
  );
}

export interface UpgradeGlyphOptions {
  /** The glyph box in CSS pixels: ask for a thumbnail drawn for it. Leave
   *  out for the detection upgrade alone. */
  readonly thumbnail?: number;
  /** The asker's lifetime: nothing is applied once it ends. */
  readonly signal?: AbortSignal;
}

/** A file glyph's progressive upgrades, in order: the detected content
 *  type's glyph (`upgradeGlyphSpecWhenDetected`), then the thumbnail. A
 *  detection that lands after the thumbnail never replaces it. */
export function upgradeGlyph(
  entry: ThumbnailEntry | null | undefined,
  apply: (spec: GlyphSpec) => void,
  options: UpgradeGlyphOptions = {},
): void {
  if (!entry) return;
  const { signal, thumbnail } = options;
  let thumbnailed = false;
  upgradeGlyphSpecWhenDetected(entry, (spec) => {
    if (!thumbnailed && !signal?.aborted) apply(spec);
  });
  if (!thumbnail) return;
  void thumbnailGlyph(entry, thumbnail, signal).then((spec) => {
    if (!spec || signal?.aborted) return;
    thumbnailed = true;
    apply(spec);
  });
}
