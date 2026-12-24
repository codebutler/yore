// Local file catalog for Wire. Walks each configured share root, classifies
// every file by extension into kind buckets (audio/image/video/doc/archive/
// other), and answers searches in memory. Magic-byte sniffing and ID3-style
// metadata extraction layer on top in the indexing pass (added in a later
// commit); for now `kind` is the extension hint and `meta` is null.
//
// Security gate: isPathShared(path) is the whitelist check used by every
// code path that touches a peer-supplied path (xfReq handler, lsReq
// handler, resume on the uploader side).

import { list as vfsList, read as vfsRead, watch as vfsWatch } from "../../sdk/system/files.ts";
import * as settings from "./settings.ts";
import { sniffMagic } from "../../sdk/system/files/detect.ts";
import { throughLink } from "../../sdk/system/files/links.ts";
import { extractMeta } from "./meta.ts";
import { MAX_FILE_BYTES } from "./protocol.ts";
import { scheduleIdle } from "../../sdk/system/environment/host.ts";
import { AsyncRetirement } from "../../sdk/std/async-retirement.ts";

const MAX_DEPTH = 4;
const MAX_FILES = 5_000;
const SCAN_YIELD_EVERY = 50;
const WATCH_DEBOUNCE_MS = 250;
const HASH_CONCURRENCY = 2;
const IGNORE_PREFIXES = ["."];
const IGNORE_NAMES = new Set([".DS_Store", "Thumbs.db"]);

// Listing rows retain their original metadata; only names and paths consumed
// by traversal need admission. Missing/invalid capabilities cannot be walked.
interface VfsListRow {
  type?: unknown;
  name: string;
  path: string;
  size?: unknown;
  mtime?: unknown;
  body?: unknown;
  /** Where a symbolic link leads. */
  linkTarget?: unknown;
}
function isListRow(value: unknown): value is VfsListRow {
  return (
    typeof value === "object" &&
    value !== null &&
    "name" in value &&
    typeof value.name === "string" &&
    "path" in value &&
    typeof value.path === "string"
  );
}

export type Kind = "audio" | "image" | "video" | "doc" | "archive" | "other";

// The union of every extractMeta() result shape (audio/image/doc tag data),
// derived from meta.ts rather than redeclared here so the two stay in sync.
export type Meta = Awaited<ReturnType<typeof extractMeta>>;

// A flattened, all-optional view over Meta's shape-specific fields — lets
// callers read e.g. `.title`/`.width` without a per-shape narrowing dance.
export interface MetaView {
  title?: string;
  artist?: string;
  album?: string;
  albumArtist?: string;
  durationSec?: number;
  bitrateKbps?: number;
  width?: number;
  height?: number;
}

export function metaView(meta: Meta): MetaView {
  if (!meta) return {};
  const out: MetaView = {};
  if ("title" in meta) out.title = meta.title;
  if ("artist" in meta) out.artist = meta.artist;
  if ("album" in meta) out.album = meta.album;
  if ("albumArtist" in meta) out.albumArtist = meta.albumArtist;
  if ("durationSec" in meta) out.durationSec = meta.durationSec;
  if ("bitrateKbps" in meta) out.bitrateKbps = meta.bitrateKbps;
  if ("width" in meta) out.width = meta.width;
  if ("height" in meta) out.height = meta.height;
  return out;
}

export interface Row {
  id: string;
  root: string;
  path: string;
  relPath: string;
  name: string;
  ext: string;
  kind: Kind;
  mime: string | null;
  size: number;
  oversize: boolean;
  hash: string | null;
  indexState: "pending" | "indexing" | "done" | "failed" | "skipped";
  mtime: number | null;
  scanTs: number;
  meta: Meta;
}

const EXT_BY_KIND: Record<Exclude<Kind, "other">, string[]> = {
  audio: ["mid", "midi", "mp3", "wav", "flac", "ogg", "m4a", "aac", "opus", "wma"],
  image: ["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "ico"],
  video: ["mp4", "webm", "mov", "avi", "mkv", "m4v", "ogv"],
  doc: ["txt", "md", "pdf", "rtf", "html", "htm", "json", "csv", "note", "webpage"],
  archive: ["zip", "tar", "gz", "bz2", "7z", "rar"],
};

const KIND_BY_EXT: Map<string, Kind> = (() => {
  const map = new Map<string, Kind>();
  for (const [kind, exts] of Object.entries(EXT_BY_KIND)) {
    for (const e of exts) map.set(e, kind as Kind);
  }
  return map;
})();

function isKind(value: string): value is Kind {
  return ["audio", "image", "video", "doc", "archive", "other"].includes(value);
}

export function kindForExt(ext: string): Kind {
  return KIND_BY_EXT.get(ext) || "other";
}
export function extOf(name: string) {
  const dot = name.lastIndexOf(".");
  return dot >= 0 && dot < name.length - 1 ? name.slice(dot + 1).toLowerCase() : "";
}

// ── State ──────────────────────────────────────────────────────────

let catalog: Row[] = []; // [row, ...]
let catalogById: Map<string, Row> = new Map(); // id → row
let lastScanAt = 0;
let scanning = false;
let retirement = new AsyncRetirement();
const pendingIdle = new Set<() => void>();
let scanToken = 0;
let progress: { seen: number; root: string | null } = { seen: 0, root: null };
let watcherUnsubs: (() => void)[] = [];
const subs = new Set<() => void>();

function notify() {
  for (const fn of subs) {
    try {
      fn();
    } catch (e) {
      console.warn("[wire/library] sub failed", e);
    }
  }
}

export function subscribe(fn: () => void) {
  subs.add(fn);
  return () => subs.delete(fn);
}

export function getCatalog() {
  return catalog;
}
export function size() {
  return catalog.length;
}
export function isScanning() {
  return scanning;
}
export function lastScan() {
  return lastScanAt;
}
export function scanProgress() {
  return progress;
}

// Per-kind breakdown for the Library tab stats line.
export function kindBreakdown() {
  const out: Record<Kind, number> = { audio: 0, image: 0, video: 0, doc: 0, archive: 0, other: 0 };
  for (const r of catalog) out[r.kind] = (out[r.kind] || 0) + 1;
  return out;
}
export function totalBytes() {
  let sum = 0;
  for (const r of catalog) sum += r.size || 0;
  return sum;
}

// Files-per-root, for the Library tab.
export function rootCounts() {
  const out = new Map<string, number>();
  for (const r of catalog) out.set(r.root, (out.get(r.root) || 0) + 1);
  return out;
}

// ── Path classification ────────────────────────────────────────────

function idFor(root: string, path: string) {
  return root + ":" + path;
}

function rootOf(path: string) {
  const roots = settings.getShareRoots();
  for (const r of roots) {
    if (path === r || path.startsWith(r + "/")) return r;
  }
  return null;
}

// Security: validate any peer-supplied path against the active share roots.
// No `..` segments (VFS normalizes, but defence in depth), no traversal
// outside the configured roots.
export function isPathShared(path: string) {
  if (typeof path !== "string" || !path.startsWith("/")) return false;
  if (path.includes("/../") || path.endsWith("/..")) return false;
  return rootOf(path) !== null;
}

/** Whether a shared path is a symbolic link, or in one: what it leads to is
 *  not shared. */
export async function isThroughLink(path: string): Promise<boolean> {
  const root = rootOf(path);
  return root !== null && (await throughLink(path, root));
}

// ── Scan ───────────────────────────────────────────────────────────

// scan({ roots? }) — full or partial rescan. Cancellable: a later call
// supersedes an in-flight one. When called with a subset of roots, only
// those roots are re-walked; rows belonging to other roots are kept.
/** @param {{ roots?: string[] }} [opts] */
export function scan(opts: { roots?: string[] } = {}): Promise<void> {
  const owner = retirement;
  const completion = scanNow(opts);
  owner.own(completion);
  return completion;
}

// Timers and UI callbacks ignore return values; this entry explicitly hands
// the same native scan completion to the library lifetime owner.
export function requestScan(opts: { roots?: string[] } = {}): void {
  retirement.own(scan(opts));
}

async function scanNow({ roots }: { roots?: string[] }) {
  const myToken = ++scanToken;
  const fullScan = !roots;
  const walkRoots = roots || settings.getShareRoots();

  // Wait for any in-flight scan to finish so we don't interleave writes.
  while (scanning) {
    if (myToken !== scanToken) return; // already superseded
    await new Promise((r) => setTimeout(r, 0));
  }
  if (myToken !== scanToken) return;
  scanning = true;
  progress = { seen: 0, root: null };
  notify();

  try {
    const collected: Map<string, Row> = new Map(); // id → row, for the roots we walked
    for (const root of walkRoots) {
      if (myToken !== scanToken) return;
      progress.root = root;
      await walk(root, root, 0, collected, myToken);
    }
    if (myToken !== scanToken) return;

    if (fullScan) {
      const next: Map<string, Row> = new Map();
      for (const [id, row] of collected) next.set(id, mergeFromPrev(id, row));
      catalogById = next;
      catalog = [...next.values()];
    } else {
      const next: Map<string, Row> = new Map(catalogById);
      for (const [id, row] of Array.from(next)) {
        if (walkRoots.includes(row.root)) next.delete(id);
      }
      for (const [id, row] of collected) next.set(id, mergeFromPrev(id, row));
      catalogById = next;
      catalog = [...next.values()];
    }
    lastScanAt = Date.now();
  } finally {
    scanning = false;
    if (myToken === scanToken) {
      progress = { seen: 0, root: null };
      notify();
    }
  }
  scheduleIndexing(myToken);
}

function mergeFromPrev(id: string, row: Row): Row {
  const prev = catalogById.get(id);
  // Carry forward already-computed fields (hash, meta, mime) when the
  // underlying file looks unchanged. Final magic-byte + metadata pass is
  // hooked up in a later commit; for now this just preserves whatever
  // got attached.
  if (prev && prev.size === row.size && prev.mtime === row.mtime) {
    if (prev.hash) {
      row.hash = prev.hash;
      row.indexState = prev.indexState;
    }
    if (prev.meta) row.meta = prev.meta;
    if (prev.mime) row.mime = prev.mime;
    // If extension matches but indexing already corrected the kind from
    // bytes, keep the corrected kind.
    if (prev.indexState === "done") row.kind = prev.kind;
  }
  return row;
}

async function walk(
  root: string,
  path: string,
  depth: number,
  into: Map<string, Row>,
  token: number,
) {
  if (depth > MAX_DEPTH) return;
  if (into.size >= MAX_FILES) return;
  if (token !== scanToken) return;

  let entries: unknown[];
  try {
    entries = await vfsList(path);
  } catch (e) {
    // The folder is gone, and what was in it with it.
    if ((e as { code?: unknown } | null)?.code === "ENOENT") return;
    console.warn("[wire/library] list failed for", path, e);
    // It does not say what is in it: that is not nothing.
    for (const [id, row] of catalogById)
      if (row.root === root && row.path.startsWith(`${path}/`)) into.set(id, row);
    return;
  }

  for (const e of entries) {
    if (token !== scanToken) return;
    if (!isListRow(e) || !e.name) continue;
    if (IGNORE_NAMES.has(e.name)) continue;
    if (IGNORE_PREFIXES.some((p) => e.name.startsWith(p))) continue;
    if (e.linkTarget) continue; // What it leads to is not shared.

    if (e.type === "folder") {
      await walk(root, e.path, depth + 1, into, token);
      continue;
    }
    const id = idFor(root, e.path);
    const ext = extOf(e.name);
    const row: Row = {
      id,
      root,
      path: e.path,
      relPath: e.path.slice(root.length).replace(/^\//, ""),
      name: e.name,
      ext,
      kind: kindForExt(ext),
      mime: null,
      size: typeof e.size === "number" ? e.size : guessSize(e),
      oversize: false, // refined by the indexer
      hash: null,
      indexState: "pending",
      mtime: typeof e.mtime === "number" ? e.mtime : null,
      scanTs: Date.now(),
      meta: null,
    };
    into.set(id, row);
    progress.seen = into.size;

    if (into.size >= MAX_FILES) {
      console.warn("[wire/library] reached MAX_FILES =", MAX_FILES);
      return;
    }
    if (into.size % SCAN_YIELD_EVERY === 0) {
      await new Promise((r) => setTimeout(r, 0));
      if (token !== scanToken) return;
      notify();
    }
  }
}

// ── Indexing (sniff + meta + hash; single read) ────────────────────

function scheduleIndexing(scanTokenAtStart: number) {
  const queue = catalog.filter((r) => r.indexState === "pending" && !r.oversize);
  if (!queue.length) return;
  let active = 0;

  const next = () => {
    if (scanTokenAtStart !== scanToken) return;
    while (active < HASH_CONCURRENCY && queue.length) {
      const row = queue.shift();
      if (!row) break;
      active++;
      const owner = retirement;
      const completion = new Promise<void>((resolve, reject) => {
        const cancel = () => {
          pendingIdle.delete(cancel);
          resolve();
        };
        pendingIdle.add(cancel);
        scheduleIdle(() => {
          pendingIdle.delete(cancel);
          if (scanTokenAtStart !== scanToken) {
            resolve();
            return;
          }
          // The idle host ignores callback results. Own the real indexing job
          // through this scheduled receipt, retaining concurrency and ordering.
          void indexOne(row, scanTokenAtStart).then(
            () => {
              active--;
              next();
              resolve();
            },
            (error: unknown) => {
              active--;
              next();
              // Propagate the original indexing/diagnostic rejection identity.
              // oxlint-disable-next-line typescript/prefer-promise-reject-errors
              reject(error);
            },
          );
        });
      });
      owner.own(completion);
    }
  };
  next();
}

async function indexOne(row: Row, token: number) {
  const isCurrent = () => token === scanToken;
  if (!isCurrent()) return;
  row.indexState = "indexing";
  notify();
  try {
    if (!isCurrent()) return;
    const rec = await vfsRead(row.path);
    if (!isCurrent()) return;
    const bytes = await materializeBytesForIndex(rec);
    if (!isCurrent()) return;
    if (!bytes) {
      row.indexState = "skipped";
      return;
    }
    if (bytes.byteLength > MAX_FILE_BYTES) {
      row.oversize = true;
      row.indexState = "skipped";
      return;
    }
    row.size = bytes.byteLength;

    // (1) Magic-byte classification (real libmagic, async worker-backed;
    // same-tick requests batch into one spawn) — overrides the extension hint.
    const sniff = await sniffMagic(bytes);
    if (!isCurrent()) return;
    if (sniff) {
      // Only override when magic sniffing actually classified the file —
      // a null kind means "couldn't tell", so keep the extension-based guess.
      if (sniff.kind && isKind(sniff.kind)) row.kind = sniff.kind;
      row.mime = sniff.mime;
    }

    // (2) Metadata extraction (kind-aware).
    const meta = await extractMeta(row, bytes);
    if (!isCurrent()) return;
    row.meta = meta;

    // (3) Hash.
    const buf = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
    if (!isCurrent()) return;
    row.hash = bytesToHex(new Uint8Array(buf));
    row.indexState = "done";
  } catch (e) {
    console.warn("[wire/library] index failed for", row.path, e);
    if (isCurrent()) row.indexState = "failed";
  }
  if (isCurrent()) notify();
}

async function materializeBytesForIndex(rec: {
  body?: unknown;
  file?: unknown;
}): Promise<Uint8Array | null> {
  if (typeof rec.body === "object" && rec.body !== null && rec.body instanceof ArrayBuffer)
    return new Uint8Array(rec.body);
  if (ArrayBuffer.isView(rec.body))
    return new Uint8Array(rec.body.buffer, rec.body.byteOffset, rec.body.byteLength);
  if (typeof rec.body === "string" && rec.body.startsWith("data:")) {
    const comma = rec.body.indexOf(",");
    if (comma < 0) return null;
    const head = rec.body.slice(5, comma);
    const isB64 = /;base64/i.test(head);
    const body = rec.body.slice(comma + 1);
    if (isB64) {
      const bin = atob(body);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    }
    return new TextEncoder().encode(decodeURIComponent(body));
  }
  if (typeof rec.body === "string") return new TextEncoder().encode(rec.body);
  if (typeof rec.file === "string") {
    try {
      const resp = await fetch(rec.file);
      if (!resp.ok) return null;
      return new Uint8Array(await resp.arrayBuffer());
    } catch {
      return null;
    }
  }
  return null;
}

function bytesToHex(u8: Iterable<number> | ArrayLike<number>) {
  return Array.from(u8, (b) => b.toString(16).padStart(2, "0")).join("");
}

function guessSize(entry: { size?: unknown; body?: unknown }): number {
  if (typeof entry.size === "number") return entry.size;
  if (typeof entry.body === "string") return new TextEncoder().encode(entry.body).byteLength;
  if (typeof entry.body === "object" && entry.body !== null && entry.body instanceof ArrayBuffer)
    return entry.body.byteLength;
  if (ArrayBuffer.isView(entry.body)) return entry.body.byteLength;
  return 0;
}

// Drop all rows belonging to a removed share root, without rescanning.
export function dropRoot(root: string) {
  const next = new Map<string, Row>();
  for (const [id, row] of catalogById) {
    if (row.root !== root) next.set(id, row);
  }
  catalogById = next;
  catalog = [...next.values()];
  notify();
}

// Forget everything (called on quit()).
export function reset(): Promise<void> {
  const retired = retirement;
  retirement = new AsyncRetirement();
  catalog = [];
  catalogById = new Map();
  lastScanAt = 0;
  progress = { seen: 0, root: null };
  scanToken++;
  if (watchTimer !== null) clearTimeout(watchTimer);
  watchTimer = null;
  dirtyRoots.clear();
  for (const cancel of pendingIdle) cancel();
  for (const u of watcherUnsubs)
    try {
      u();
    } catch {}
  watcherUnsubs = [];
  notify();
  return retired.settled();
}

// ── Watchers (auto-rescan on VFS mutations) ────────────────────────

let watchTimer: ReturnType<typeof setTimeout> | null = null;
const dirtyRoots = new Set<string>();

export function installWatchers() {
  // Tear down any prior watchers, then re-subscribe to the current roots.
  for (const u of watcherUnsubs)
    try {
      u();
    } catch {}
  watcherUnsubs = [];
  for (const root of settings.getShareRoots()) {
    const rootWatch = vfsWatch(root, () => {
      onRootChange(root);
    });
    watcherUnsubs.push(() => {
      rootWatch.cancel();
    });
  }
}

function onRootChange(root: string) {
  dirtyRoots.add(root);
  if (watchTimer) return;
  watchTimer = setTimeout(() => {
    const roots = [...dirtyRoots];
    dirtyRoots.clear();
    watchTimer = null;
    // scan admits its native completion to the library retirement owner.
    requestScan({ roots });
  }, WATCH_DEBOUNCE_MS);
}

// ── Search ─────────────────────────────────────────────────────────

export interface SearchHit {
  name: string;
  size: number;
  ext: string;
  kind: Kind;
  mime: string | null;
  path: string;
  hash: string | null;
  meta: Meta;
}

export function search(q: string, kind: Kind | null, cap = 50): SearchHit[] {
  const needle = (q || "").toLowerCase().trim();
  if (!needle) return [];
  const hits: SearchHit[] = [];
  for (const row of catalog) {
    if (kind && row.kind !== kind) continue;
    // Match filename + extracted metadata fields (title/artist/album).
    const mv = metaView(row.meta);
    const hay = [row.name, mv.title, mv.artist, mv.album, mv.albumArtist]
      .filter(Boolean)
      .join("\n")
      .toLowerCase();
    if (!hay.includes(needle)) continue;
    hits.push({
      name: row.name,
      size: row.size,
      ext: row.ext,
      kind: row.kind,
      mime: row.mime,
      path: row.path,
      hash: row.hash || null,
      meta: row.meta || null,
    });
    if (hits.length >= cap) break;
  }
  return hits;
}

// ── Browse (lsTree) ────────────────────────────────────────────────

export interface FolderEntry {
  name: string;
  kind: "folder";
}
export interface FileEntry {
  name: string;
  kind: "file";
  size: number;
  ext: string;
  hash: string | null;
}
export type ListEntry = FolderEntry | FileEntry;

// listTree(path) — peer-visible listing. Used by the lsReq handler.
//   path === '/' or '' → list configured share roots themselves
//   otherwise → vfs.list under the appropriate share root
export async function listTree(path: string): Promise<ListEntry[]> {
  if (!path || path === "/") {
    return settings.getShareRoots().map(
      (r): FolderEntry => ({
        name: r,
        kind: "folder",
      }),
    );
  }
  if (!isPathShared(path)) {
    throw new YoreError(`Path is not shared: ${path}`, "EFORBIDDEN");
  }
  if (await isThroughLink(path)) throw new YoreError(`Path is not shared: ${path}`, "EFORBIDDEN");
  let entries: unknown[];
  try {
    entries = await vfsList(path);
  } catch {
    throw new YoreError(`Unable to list ${path}`, "ENOENT");
  }
  // path already passed isPathShared() above, so rootOf(path) is non-null.
  const root = rootOf(path);
  if (root === null) throw new YoreError(`Path is not shared: ${path}`, "EFORBIDDEN");
  return entries
    .filter(isListRow)
    .filter(
      (e) =>
        e.name &&
        !e.linkTarget &&
        !IGNORE_NAMES.has(e.name) &&
        !IGNORE_PREFIXES.some((p) => e.name.startsWith(p)),
    )
    .map((e): ListEntry => {
      if (e.type === "folder") return { name: e.name, kind: "folder" };
      const ext = extOf(e.name);
      const id = idFor(root, e.path);
      const row = catalogById.get(id);
      return {
        name: e.name,
        kind: "file",
        size: row?.size ?? (typeof e.size === "number" ? e.size : 0),
        ext,
        hash: row?.hash || null,
      };
    });
}
import { YoreError } from "../../sdk/std/errors.ts";
