// Thumbnails: which files show a picture of their content in place of their
// glyph, and that picture as a glyph spec. Filer (icons, list and column
// rows), the file picker and the desktop ask through `upgradeGlyph`.
//
// A file gets one when its content is a picture (an image record, or a file
// detected as a raster image), a movie, a PDF (its first page) or text (a
// Page, a note, a text file — its opening lines greeked on paper). A file
// system whose files are on another computer is asked for a small picture of
// its own (BackendFs.thumbnail) and never read for one: a neighbor's folder
// must not pull every picture over YoreNet just to be listed. Very large
// files are skipped too.
//
// The drawing is the host's thumbnail engine (sdk/platform/thumbnails.ts,
// in a worker on the browser host); this module only reads the file and
// picks the source. Results are cached by file, version and device size,
// at most two are made at once, and a request whose every asker went away
// (a tile disposed, a folder left) before it started is dropped. One that
// takes too long is ended by the engine, and its file has none until it
// changes.
//
// `localStorage["yore.files.thumbnailDebug"]="1"` traces each request
// (`[thumbnails]`).

import { movieContainer } from "../../../platform/movie-container.ts";
import { flagLog } from "../../../platform/perf-debug.ts";
import {
  DrawingOverrun,
  hasThumbnailEngine,
  thumbnailEngine,
  type ThumbnailSource,
} from "../../../platform/thumbnails.ts";
import type { CanvasPixels } from "../../../platform/renderer/canvas-values-contract.ts";
import type { GlyphSpec } from "../../../platform/renderer/glyph-contract.ts";
import { desktopEnvironment } from "../../environment/internal/ui-environment.ts";
import { readBlob, resolveAlias } from "../../files.ts";
import { openReadSource } from "../../files/internal/open-read-source.ts";
import { fileThumbnail, mayHaveThumbnail } from "../../files/internal/file-thumbnail.ts";
import { detectEntry } from "../../files/internal/type-detect.ts";
import { upgradeGlyphSpecWhenDetected } from "../../icons.ts";
import { pdfCover } from "./pdf-cover.ts";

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
/** Of the user's own page: past the pictures it may begin with. */
const PAGE_BYTES = 1024 * 1024;
const MAX_RUNNING = 2;
const CACHE_LIMIT = 400;

const log = (...values: unknown[]) => {
  flagLog("yore.files.thumbnailDebug", "thumbnails", ...values);
};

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

/** The start of a text, which is read, and told from markup, by the worker:
 *  a page can be made to take long. The rest of the file is not read. */
async function textSource(type: string, path: string, most: number): Promise<ThumbnailSource> {
  const page = type === "page";
  const source = await openReadSource(path);
  if (source instanceof Blob) return { kind: "text", bytes: source.slice(0, most), page };
  try {
    const bytes = await source.read(0, Math.min(most, source.size));
    return { kind: "text", bytes: new Blob([new Uint8Array(bytes)]), page };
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
  if (source.size > MAX_READ_MOVIE_BYTES && !source.blobReadsLater) return null;
  return { kind: "video", bytes: await readBlob(path) };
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
  const pixels = await pdfCover(new Uint8Array(await blob.arrayBuffer()), px);
  return pixels && { kind: "page", pixels };
}

async function sourceFor(entry: ThumbnailEntry, px: number): Promise<ThumbnailSource | null> {
  const path = entry.path;
  if (!path) return null;
  const size = entry.size ?? 0;
  switch (entry.type) {
    case "image":
      return imageSource(size, path);
    case "movie":
      return movieSource(path);
    case "page":
      return textSource(entry.type, path, PAGE_BYTES);
    case "note":
    case "txt":
    case "wren":
      return textSource(entry.type, path, TEXT_BYTES);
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
        case "text":
          return textSource(entry.type, path, TEXT_BYTES);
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
  /** One more waits for it. */
  ask(signal: AbortSignal | null): void;
}

const cache = new Map<string, Job>();
const queue: Array<() => void> = [];
let running = 0;

function pump(): void {
  while (running < MAX_RUNNING) {
    const next = queue.shift();
    if (!next) return;
    next();
  }
}

/** Does `work` when its turn comes, a few at a time. */
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    queue.push(() => {
      running++;
      void work()
        .then(resolve, reject)
        .finally(() => {
          running--;
          pump();
        });
    });
    pump();
  });
}

/** What `make` may ask about whoever waits for its answer. */
interface Askers {
  /** Ends when the last of them is gone before `started`. */
  readonly signal: AbortSignal;
  /** The work itself begins: it is finished and kept whoever leaves. Throws
   *  when nobody waits any more. */
  started(): void;
}

function request(
  key: string,
  make: (askers: Askers) => Promise<GlyphSpec | null>,
  signal: AbortSignal | null,
): Promise<GlyphSpec | null> {
  const cached = cache.get(key);
  if (cached) {
    cache.delete(key); // keep it last: the least recently asked go first
    cache.set(key, cached);
    cached.ask(signal);
    return cached.promise;
  }
  const askers = new Set<AbortSignal | null>();
  const gone = new AbortController();
  let working = false;
  const forget = () => {
    if (cache.get(key) === job) cache.delete(key);
  };
  const leave = () => {
    if (working || [...askers].some((asker) => !asker?.aborted)) return;
    log("dropped", key);
    forget(); // at once: who asks next, asks anew
    gone.abort();
  };
  const begun = performance.now();
  let resolve!: (spec: GlyphSpec | null) => void;
  const job: Job = {
    promise: new Promise((r) => (resolve = r)),
    ask(asker) {
      askers.add(asker);
      asker?.addEventListener("abort", leave, { once: true });
    },
  };
  job.ask(signal);
  cache.set(key, job);
  while (cache.size > CACHE_LIMIT) {
    const first = cache.keys().next();
    if (first.done) throw new Error("Thumbnail cache has no eviction candidate");
    cache.delete(first.value);
  }
  void make({
    signal: gone.signal,
    started() {
      if (gone.signal.aborted) throw new Error("nobody waits for it");
      working = true;
    },
  }).then(
    (spec) => {
      working = true;
      log(spec ? "made" : "none", key, `${(performance.now() - begun).toFixed(0)}ms`);
      resolve(spec);
    },
    (error: unknown) => {
      // A failure is not an answer: the next ask tries again.
      log("failed", key, error instanceof Error ? error.message : error);
      forget();
      resolve(null);
    },
  );
  return job.promise;
}

function deviceScale(): number {
  try {
    return desktopEnvironment().services.geometry.read().scale || 1;
  } catch {
    return 1;
  }
}

/** A file as it was at one time, whatever the size it is drawn at. */
const versionOf = (file: ThumbnailEntry) =>
  `${file.id ?? file.path ?? ""}|${String(file.modifiedAt ?? "")}|${String(file.size ?? "")}`;

/** Files whose drawing had to be ended: they have none until they change. */
const overran = new Set<string>();

function noteOverrun(file: ThumbnailEntry): void {
  log("took too long", versionOf(file));
  overran.add(versionOf(file));
  for (const oldest of overran) {
    if (overran.size <= CACHE_LIMIT) break;
    overran.delete(oldest);
  }
}

async function unlessItOverran(
  file: ThumbnailEntry,
  work: () => Promise<CanvasPixels | null>,
): Promise<CanvasPixels | null> {
  if (overran.has(versionOf(file))) return null;
  try {
    return await work();
  } catch (error) {
    if (!(error instanceof DrawingOverrun)) throw error;
    noteOverrun(file);
    return null;
  }
}

/** The thumbnail of `entry` drawn for a `size`-pixel glyph box, or null
 *  when it has none (not a picture, movie, PDF or text; too large;
 *  undecodable; on another computer that gives none; or the host has no
 *  thumbnail engine). Aliases show their target's. */
export async function thumbnailGlyph(
  entry: ThumbnailEntry,
  size: number,
  signal?: AbortSignal,
): Promise<GlyphSpec | null> {
  if (!hasThumbnailEngine()) return null; // this host draws none: keep the glyph
  const px = Math.max(1, Math.round(size * deviceScale()));
  const elsewhere = (file: ThumbnailEntry & { path: string }, wanted: AbortSignal) =>
    fileThumbnail(file.path, {
      type: file.type ?? "",
      ...(file.modifiedAt === undefined ? {} : { modifiedAt: file.modifiedAt }),
      ...(file.size === undefined ? {} : { size: file.size }),
      px,
      signal: wanted,
    });
  let target: ThumbnailEntry | null = entry;
  if (entry.type === "alias") {
    const { path } = entry;
    // An alias on another computer names a place there, not one here.
    if (!path || (await elsewhere({ ...entry, path }, new AbortController().signal)) !== undefined)
      return null;
    target = await resolveAlias(path).catch(() => null);
  }
  if (!target?.path || !mayHaveThumbnail(target.type) || signal?.aborted) return null;
  const file = { ...target, path: target.path };
  const key = `${versionOf(file)}|${String(px)}`;
  return request(
    key,
    async (askers) => {
      const made = await elsewhere(file, askers.signal);
      if (made === null) return null;
      const pixels = await inTurn(async () => {
        askers.started();
        return unlessItOverran(file, async () => {
          if (made)
            return thumbnailEngine().render({ kind: "image", bytes: made, finished: true }, px, {
              untrusted: true,
            });
          const source = await sourceFor(file, px);
          return source && thumbnailEngine().render(source, px);
        });
      });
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

// What is read for somebody else's icon, of files they may have left here
// themselves: less than for the user's own.
const MAX_ASKED_BYTES = 20 * 1024 * 1024;
/** A player reads the parts of a movie it needs, not the whole. */
const MAX_ASKED_MOVIE_BYTES = 1024 * 1024 * 1024;
const ASKED_PAGE_BYTES = 8 * 1024;

/** What a file is drawn from for a neighbor, by its first bytes alone: its
 *  name and type may be the neighbor's own words, and what else tells a file's
 *  type here reads more of it than a stranger should have read. */
async function sourceForNeighbor(
  file: ThumbnailEntry,
  path: string,
  px: number,
): Promise<ThumbnailSource | null> {
  if ((file.size ?? 0) > MAX_ASKED_MOVIE_BYTES) return null;
  const bytes = await readBlob(path);
  if (file.type === "page")
    return { kind: "text", bytes: bytes.slice(0, ASKED_PAGE_BYTES), page: true };
  const start = bytes.slice(0, TEXT_BYTES);
  const head = new Uint8Array(await start.arrayBuffer());
  if (movieContainer(head))
    return bytes.size > MAX_ASKED_MOVIE_BYTES ? null : { kind: "video", bytes };
  if (file.type !== "image" && file.type !== "movie" && isWords(head))
    return { kind: "text", bytes: start };
  if (bytes.size > MAX_ASKED_BYTES) return null;
  if (String.fromCharCode(...head.subarray(0, 5)) !== "%PDF-") return { kind: "image", bytes };
  const pixels = await pdfCover(new Uint8Array(await bytes.arrayBuffer()), px, true);
  return pixels && { kind: "page", pixels };
}

/** Whether a file begins as text does, and not as a drawing written down. */
function isWords(head: Uint8Array): boolean {
  try {
    // What `head` cuts in two is no error.
    const text = new TextDecoder("utf-8", { fatal: true }).decode(head, { stream: true });
    const controls = head.some((byte) => byte < 0x20 && !(byte >= 0x09 && byte <= 0x0d));
    return !controls && !text.startsWith("%PDF-") && !/<svg[\s>]/i.test(text);
  } catch {
    return false;
  }
}

/** The thumbnail of a file of this computer's that a neighbor asked for, in a
 *  `px` square, or null when it has none or may be too much work to draw.
 *  Fails with a DrawingOverrun when it took too long. The caller has settled
 *  that they may read it, and limits how many are made at once. An alias is
 *  not followed. */
export async function thumbnailForNeighbor(
  file: ThumbnailEntry,
  px: number,
): Promise<CanvasPixels | null> {
  if (!file.path || !mayHaveThumbnail(file.type) || overran.has(versionOf(file))) return null;
  try {
    const source = await sourceForNeighbor(file, file.path, px);
    return source && (await thumbnailEngine().render(source, px, { untrusted: true }));
  } catch (error) {
    if (error instanceof DrawingOverrun) noteOverrun(file);
    throw error;
  }
}
