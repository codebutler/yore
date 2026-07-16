// image-store.ts — the machines-owned OS-image store (issue #605). Large
// part-streamed disk images (the copy.sh scheme the v86 catalog uses) are
// downloaded ONCE into the VFS under /Home/Library/Machines/<id>/ and served
// to the emulator workers as local Blobs afterwards — boots become 100%
// offline-capable and the whole class of stalled-part-fetch freezes (#578/
// #595) disappears at rest.
//
// Layout (one folder per image):
//   /Home/Library/Machines/<imageStoreId(url)>/
//     image.json     — the manifest: { url, size, chunkSize, segmentSize, name }
//     seg-0.bin …    — fixed-size segment records (last one shorter), each an
//                      ordinary userFS `file` record with `versioning: false`
//                      (no version history on gigabytes)
//
// Segments (not one giant record) keep each IDB write transaction bounded and
// make resume free: a segment already present with the right size is skipped,
// so an interrupted download re-fetches at most one segment's worth of parts.
// getInstalledImage() assembles the segments lazily — `new Blob(parts)` is a
// composite view over the disk-backed segment Blobs, never a copy.
//
// Deleting the image's folder in Filer = uninstall (the /Home/Library/Discs
// precedent) — removeImage() does exactly that via moveToTrash.
//
// This module is DOM-free (nodom gate) and headless-importable: the VFS is
// dynamic-imported inside the functions that need it, so the pure part-scheme
// helpers below bun-test without indexedDB (image-store.test.ts).

export interface ImageAsset {
  /** Absolute https URL of the whole image (the part scheme derives from it). */
  url: string;
  /** Total image bytes (the catalog's declared size — trusted). */
  size: number;
  /** The part scheme's fixed chunk size (v86's `fixed_chunk_size`). */
  chunkSize: number;
  /** Display name (basename of the image URL). */
  name: string;
}

export interface ImageDownloadProgress {
  /** Bytes present locally so far (pre-existing segments included). */
  loaded: number;
  total: number;
  partsDone: number;
  partsTotal: number;
}

export interface InstalledImageRow {
  id: string;
  dirPath: string;
  url: string;
  name: string;
  /** Declared total size from the manifest. */
  size: number;
  /** Bytes of complete segments actually present. */
  bytesPresent: number;
  complete: boolean;
}

export const MACHINES_DIR = "/Home/Library/Machines";

// Segment target: 64 MiB, snapped down to a whole number of parts so segment
// boundaries always align with part boundaries (every catalog chunk size is a
// power of two ≤ 1 MiB, so this is exactly 64 MiB in practice).
const SEGMENT_TARGET = 64 * 1024 * 1024;

// Parallel part fetches within a segment. Parts are small (256 KiB–1 MiB);
// a modest window keeps a multi-thousand-part download from being gated on
// per-request latency without hammering the host.
const PART_PARALLELISM = 6;

// Keep this much headroom under the browser's storage quota — IDB stores
// carry per-record overhead, and filling the quota to the byte would break
// every other app's writes.
const QUOTA_HEADROOM = 256 * 1024 * 1024;

// ── Pure helpers (bun-tested) ───────────────────────────────────────────────

/** FNV-1a 32-bit hex of a string — a stable, dependency-free discriminator so
 *  two hosts serving the same basename can't collide in the store. */
export function fnv1a(str: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/** Folder name for an image URL: `<sanitized basename>-<fnv1a(url)>`. */
export function imageStoreId(url: string): string {
  const base = (url.split("?")[0].split("/").pop() || "image").replace(/[^A-Za-z0-9._-]+/g, "_");
  return `${base}-${fnv1a(url)}`;
}

/** Display name for an image URL (its basename). */
export function imageName(url: string): string {
  return url.split("?")[0].split("/").pop() || "disk image";
}

/** The copy.sh part-file URL for part `n` — MUST match both consumers of the
 *  scheme: libv86's AsyncXHRPartfileBuffer (basename = url minus extension,
 *  "-" appended unless it ends with "/"; part = `<basename><start>-<end><ext>`)
 *  and qemu-worker.js's createLazyPartsFile (same derivation). */
export function partUrlFor(url: string, chunkSize: number, n: number): string {
  const extMatch = url.match(/\.[^./]+$/);
  const ext = extMatch ? extMatch[0] : "";
  let base = url.slice(0, url.length - ext.length);
  if (!base.endsWith("/")) base += "-";
  const start = n * chunkSize;
  return `${base}${start}-${start + chunkSize}${ext}`;
}

/** Total number of parts for an image. */
export function partCount(size: number, chunkSize: number): number {
  return Math.ceil(size / chunkSize);
}

/** The bytes part `n` contributes (the final part is usually short — part
 *  files may be padded server-side, so downloads truncate to this). */
export function expectedPartBytes(size: number, chunkSize: number, n: number): number {
  return Math.min(chunkSize, size - n * chunkSize);
}

/** Segment size for an image: SEGMENT_TARGET snapped DOWN to a whole number
 *  of parts (≥ one part), so segments always cover exact part ranges. */
export function segmentSizeFor(chunkSize: number): number {
  return Math.max(chunkSize, Math.floor(SEGMENT_TARGET / chunkSize) * chunkSize);
}

export interface SegmentPlanEntry {
  index: number;
  /** Byte range [start, end) within the image. */
  start: number;
  end: number;
  /** Part range [firstPart, lastPart) covering this segment. */
  firstPart: number;
  lastPart: number;
}

/** The segment plan for an image: contiguous part-aligned byte ranges. */
export function planSegments(size: number, chunkSize: number): SegmentPlanEntry[] {
  const segSize = segmentSizeFor(chunkSize);
  const out: SegmentPlanEntry[] = [];
  for (let start = 0, index = 0; start < size; start += segSize, index++) {
    const end = Math.min(start + segSize, size);
    out.push({
      index,
      start,
      end,
      firstPart: start / chunkSize,
      lastPart: Math.ceil(end / chunkSize),
    });
  }
  return out;
}

/** Pin a protocol-relative catalog URL to https (the worker's fetch must not
 *  inherit an http dev-server scheme) — the qemu-catalog rule, shared. */
export function pinHttps(url: string): string {
  return url.startsWith("//") ? `https:${url}` : url;
}

/** A v86-style medium config that streams via the copy.sh part scheme (and
 *  that a Blob-backed boot can serve — zstd-compressed parts are decompressed
 *  inside the engine's streaming path only, so they stay streamed). */
export function isStreamedPartsMedia(m: unknown): m is {
  url: string;
  size: number;
  fixed_chunk_size: number;
} {
  const c = m as
    | {
        url?: string;
        size?: number;
        async?: boolean;
        use_parts?: boolean;
        fixed_chunk_size?: number;
      }
    | null
    | undefined;
  return !!(
    c &&
    typeof c.url === "string" &&
    typeof c.size === "number" &&
    c.async &&
    c.use_parts &&
    c.fixed_chunk_size &&
    !c.url.endsWith(".zst")
  );
}

/** The downloadable image assets in a v86-style config (fda/hda/cdrom media
 *  using the part scheme). Shared by the v86 backend's imageAssets and its
 *  boot-time media swap. */
export function v86StreamedAssets(
  config: Record<string, unknown>,
): { kind: "fda" | "hda" | "cdrom"; asset: ImageAsset }[] {
  const out: { kind: "fda" | "hda" | "cdrom"; asset: ImageAsset }[] = [];
  for (const kind of ["fda", "hda", "cdrom"] as const) {
    const m = config[kind];
    if (!isStreamedPartsMedia(m)) continue;
    const url = pinHttps(m.url);
    out.push({
      kind,
      asset: { url, size: m.size, chunkSize: m.fixed_chunk_size, name: imageName(url) },
    });
  }
  return out;
}

// ── VFS-backed store ────────────────────────────────────────────────────────

interface Manifest {
  url: string;
  size: number;
  chunkSize: number;
  segmentSize: number;
  name: string;
}

type Vfs = typeof import("../../vfs/index.js");

const vfs = (): Promise<Vfs> => import("../../vfs/index.js");

function dirFor(url: string): string {
  return `${MACHINES_DIR}/${imageStoreId(url)}`;
}

function segName(index: number): string {
  return `seg-${index}.bin`;
}

async function mkdirp(v: Vfs, dir: string): Promise<void> {
  const parts = dir.split("/").filter(Boolean);
  let cur = "";
  for (const p of parts) {
    cur += "/" + p;
    if (!(await v.stat(cur))) await v.mkdir(cur);
  }
}

async function readManifest(v: Vfs, dir: string): Promise<Manifest | null> {
  const entry = await v.stat(`${dir}/image.json`);
  if (!entry) return null;
  try {
    const blob = await v.readBlob(`${dir}/image.json`);
    const m = JSON.parse(await blob.text());
    if (typeof m?.url === "string" && m.size > 0 && m.chunkSize > 0 && m.segmentSize > 0) {
      return m as Manifest;
    }
  } catch {
    /* corrupt manifest → treat as not installed */
  }
  return null;
}

/** The complete segments present for a manifest, as `index → declared size`.
 *  A segment only counts when its recorded size matches the plan exactly. */
async function presentSegments(v: Vfs, dir: string, manifest: Manifest): Promise<Set<number>> {
  const plan = planSegments(manifest.size, manifest.chunkSize);
  const entries = await v.list(dir).catch(() => []);
  const sizes = new Map<string, number>();
  for (const e of entries as { name: string; size?: number }[]) {
    if (typeof e.size === "number") sizes.set(e.name, e.size);
  }
  const present = new Set<number>();
  for (const seg of plan) {
    if (sizes.get(segName(seg.index)) === seg.end - seg.start) present.add(seg.index);
  }
  return present;
}

/** Bytes already downloaded for an asset (complete segments only). 0 when
 *  nothing (or an incompatible manifest) is stored. */
export async function installedBytes(asset: ImageAsset): Promise<number> {
  const v = await vfs();
  const dir = dirFor(asset.url);
  const manifest = await readManifest(v, dir);
  if (!manifest || manifest.url !== asset.url || manifest.size !== asset.size) return 0;
  const present = await presentSegments(v, dir, manifest);
  const plan = planSegments(manifest.size, manifest.chunkSize);
  let bytes = 0;
  for (const seg of plan) if (present.has(seg.index)) bytes += seg.end - seg.start;
  return bytes;
}

/** True when every segment of the asset is stored. */
export async function isImageInstalled(asset: ImageAsset): Promise<boolean> {
  return (await installedBytes(asset)) === asset.size;
}

/** The fully-downloaded image as one lazily-assembled Blob (a composite view
 *  over the disk-backed segment Blobs — no copy), or null when the image
 *  isn't (completely) installed. Backends call this at boot. */
export async function getInstalledImage(url: string): Promise<Blob | null> {
  const v = await vfs();
  const dir = dirFor(url);
  const manifest = await readManifest(v, dir);
  if (!manifest || manifest.url !== url) return null;
  const plan = planSegments(manifest.size, manifest.chunkSize);
  const present = await presentSegments(v, dir, manifest);
  if (present.size !== plan.length) return null;
  const parts: Blob[] = [];
  for (const seg of plan) {
    const blob = await v.readBlob(`${dir}/${segName(seg.index)}`);
    if (blob.size !== seg.end - seg.start) return null;
    parts.push(blob);
  }
  const assembled = new Blob(parts);
  return assembled.size === manifest.size ? assembled : null;
}

/** Quota guard (issue #605): refuse to commit to a multi-GB download the
 *  browser can't store. Returns null when it fits (or when the estimate API
 *  is unavailable), else a human-readable reason. */
export async function quotaShortfall(bytesNeeded: number): Promise<string | null> {
  try {
    const est = await navigator.storage?.estimate?.();
    if (!est?.quota) return null;
    const available = est.quota - (est.usage ?? 0) - QUOTA_HEADROOM;
    if (bytesNeeded <= available) return null;
    const gb = (n: number) => (n / (1024 * 1024 * 1024)).toFixed(1);
    return (
      `Not enough browser storage: this image needs ${gb(bytesNeeded)} GB but only ` +
      `${gb(Math.max(0, available))} GB is available. Free up space (or remove other ` +
      `downloaded images) and try again.`
    );
  } catch {
    return null;
  }
}

/**
 * Download an image into the store, resuming past complete segments. Parts
 * are fetched with no-referrer (i.copy.sh 403s any request carrying one) in a
 * small parallel window, assembled per segment, and written as one segment
 * record (`versioning: false`). Progress counts pre-existing bytes so a
 * resumed download starts at its real percentage. Abort via `signal` throws
 * the fetch's AbortError; everything already written stays for next time.
 */
export async function downloadImage(
  asset: ImageAsset,
  opts: { signal?: AbortSignal; onProgress?: (p: ImageDownloadProgress) => void } = {},
): Promise<void> {
  const { signal, onProgress } = opts;
  const v = await vfs();
  const dir = dirFor(asset.url);
  await mkdirp(v, dir);

  const segmentSize = segmentSizeFor(asset.chunkSize);
  let manifest = await readManifest(v, dir);
  if (
    !manifest ||
    manifest.url !== asset.url ||
    manifest.size !== asset.size ||
    manifest.chunkSize !== asset.chunkSize ||
    manifest.segmentSize !== segmentSize
  ) {
    manifest = {
      url: asset.url,
      size: asset.size,
      chunkSize: asset.chunkSize,
      segmentSize,
      name: asset.name,
    };
    const blob = new Blob([JSON.stringify(manifest)], { type: "application/json" });
    await v.write(`${dir}/image.json`, {
      type: "file",
      blob,
      mime: "application/json",
      size: blob.size,
      origName: "image.json",
      versioning: false,
    });
  }

  const plan = planSegments(asset.size, asset.chunkSize);
  const present = await presentSegments(v, dir, manifest);
  const partsTotal = partCount(asset.size, asset.chunkSize);
  let loaded = 0;
  let partsDone = 0;
  for (const seg of plan) {
    if (present.has(seg.index)) {
      loaded += seg.end - seg.start;
      partsDone += seg.lastPart - seg.firstPart;
    }
  }
  const report = () => onProgress?.({ loaded, total: asset.size, partsDone, partsTotal });
  report();

  const fetchPart = async (n: number): Promise<Uint8Array> => {
    const r = await fetch(partUrlFor(asset.url, asset.chunkSize, n), {
      referrerPolicy: "no-referrer",
      signal,
    });
    if (!r.ok) throw new Error(`part ${n}: HTTP ${r.status}`);
    const buf = new Uint8Array(await r.arrayBuffer());
    const expected = expectedPartBytes(asset.size, asset.chunkSize, n);
    if (buf.length < expected) throw new Error(`part ${n}: short response (${buf.length} bytes)`);
    // Part files may be padded to the full chunk — truncate to the image.
    return buf.length > expected ? buf.subarray(0, expected) : buf;
  };

  for (const seg of plan) {
    if (present.has(seg.index)) continue;
    if (signal?.aborted) throw new DOMException("The download was cancelled.", "AbortError");
    const partIdxs: number[] = [];
    for (let n = seg.firstPart; n < seg.lastPart; n++) partIdxs.push(n);
    const chunks: Uint8Array[] = Array.from({ length: partIdxs.length });
    // A small rolling window of parallel part fetches, results kept in order.
    let next = 0;
    const runner = async (): Promise<void> => {
      while (next < partIdxs.length) {
        const i = next++;
        chunks[i] = await fetchPart(partIdxs[i]);
        loaded += chunks[i].length;
        partsDone++;
        report();
      }
    };
    await Promise.all(Array.from({ length: Math.min(PART_PARALLELISM, partIdxs.length) }, runner));
    const blob = new Blob(chunks as BlobPart[], { type: "application/octet-stream" });
    if (blob.size !== seg.end - seg.start) {
      throw new Error(
        `segment ${seg.index}: assembled ${blob.size} bytes, expected ${seg.end - seg.start}`,
      );
    }
    await v.write(`${dir}/${segName(seg.index)}`, {
      type: "file",
      blob,
      mime: "application/octet-stream",
      size: blob.size,
      origName: segName(seg.index),
      versioning: false,
    });
  }
}

/** Every image folder in the store, for the manager's Disk Images sheet. */
export async function listInstalledImages(): Promise<InstalledImageRow[]> {
  const v = await vfs();
  if (!(await v.stat(MACHINES_DIR))) return [];
  const entries = await v.list(MACHINES_DIR).catch(() => []);
  const out: InstalledImageRow[] = [];
  for (const e of entries as { name: string; type?: string }[]) {
    if (e.type !== "folder") continue;
    const dir = `${MACHINES_DIR}/${e.name}`;
    const manifest = await readManifest(v, dir);
    if (!manifest) continue;
    const plan = planSegments(manifest.size, manifest.chunkSize);
    const present = await presentSegments(v, dir, manifest);
    let bytesPresent = 0;
    for (const seg of plan) if (present.has(seg.index)) bytesPresent += seg.end - seg.start;
    out.push({
      id: e.name,
      dirPath: dir,
      url: manifest.url,
      name: manifest.name || imageName(manifest.url),
      size: manifest.size,
      bytesPresent,
      complete: present.size === plan.length,
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Uninstall: move the image's folder to the Trash (the /Home/Library/Discs
 *  precedent — deleting the stored bytes in Filer works the same way). */
export async function removeImage(dirPath: string): Promise<void> {
  const v = await vfs();
  await v.moveToTrash(dirPath);
}
