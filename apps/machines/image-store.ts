// image-store.ts — the machines-owned OS-image store (issue #605). Large
// part-streamed disk images (the copy.sh scheme the v86 catalog uses) are
// downloaded ONCE into the VFS under /Home/Library/machines/<id>/ and served
// to the emulator workers as local Blobs afterwards — boots become 100%
// offline-capable and the whole class of stalled-part-fetch freezes (#578/
// #595) disappears at rest.
//
// Layout (one folder per image):
//   /Home/Library/machines/<imageStoreId(url)>/
//     image.json     — { url, size, chunkSize, name }
//     disk.img       — the image bytes (one file, grown via vfs.openWrite)
//
// Resume = openWrite({ append: true }) and skip parts already covered by
// disk.img's durable size. No seg-*.bin trees — that's filesystem work, and
// the VFS now does incremental write properly.
//
// Deleting the image's folder in Filer = uninstall (the /Home/Library/packages/Discs
// precedent) — removeImage() does exactly that via moveToTrash.
//
// This module is DOM-free (nodom gate) and headless-importable: the VFS is
// dynamic-imported inside the functions that need it, so the pure part-scheme
// helpers below bun-test without indexedDB (image-store.test.ts).

// ImageAsset is owned by the Backend contract (backend-types.ts, which the
// B5b driver conversion made real TS interfaces); re-exported here since the
// image store's own consumers address assets by this shape too.
import type { ImageAsset } from "./backends/backend-types.ts";
import type * as VfsModule from "../../sdk/system/files.ts";
import { appDataFolder } from "../../sdk/system/files.ts";
export type { ImageAsset };

export interface ImageDownloadProgress {
  /** Bytes present locally so far (pre-existing bytes included). */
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
  /** Bytes of the image file actually present. */
  bytesPresent: number;
  complete: boolean;
}

/** Machines' data folder: downloaded images here, VMs under vms/. */
export function machinesDir(): string {
  return appDataFolder("machines");
}
/** Single image file inside each image folder (grown via openWrite). */
export const IMAGE_FILE = "disk.img";

// Parallel part fetches within a write batch. Parts are small (256 KiB–1 MiB);
// a modest window keeps a multi-thousand-part download from being gated on
// per-request latency without hammering the host.
const PART_PARALLELISM = 6;

// How many parts to assemble into one openWrite.write() call. Bounds peak
// renderer memory while keeping IDB puts coarse enough to be cheap.
const PARTS_PER_WRITE = 32;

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
  const base = (url.split("?")[0]?.split("/").pop() || "image").replace(/[^A-Za-z0-9._-]+/g, "_");
  return `${base}-${fnv1a(url)}`;
}

/** Display name for an image URL (its basename). */
export function imageName(url: string): string {
  return url.split("?")[0]?.split("/").pop() || "disk image";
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
  return `${base}${String(start)}-${String(start + chunkSize)}${ext}`;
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
  name: string;
}

type Vfs = typeof VfsModule;

const vfs = (): Promise<Vfs> => import("../../sdk/system/files.ts");

/** Where the image's bytes are kept. */
export const installedImagePath = (url: string): string => imagePath(dirFor(url));

function dirFor(url: string): string {
  return `${machinesDir()}/${imageStoreId(url)}`;
}

function imagePath(dir: string): string {
  return `${dir}/${IMAGE_FILE}`;
}

async function mkdirp(v: Vfs, dir: string): Promise<void> {
  const parts = dir.split("/").filter(Boolean);
  let cur = "";
  for (const p of parts) {
    cur += "/" + p;
    if (!(await v.stat(cur))) await v.mkdir(cur);
  }
}

/** Admit persisted image metadata before it controls disk size or part arithmetic.
 * Older writers also omitted the display name, which still falls back to URL. */
export function parseImageManifest(value: unknown): Manifest | null {
  if (
    value === null ||
    typeof value !== "object" ||
    !("url" in value) ||
    typeof value.url !== "string" ||
    !("size" in value) ||
    typeof value.size !== "number" ||
    !(value.size > 0) ||
    !("chunkSize" in value) ||
    typeof value.chunkSize !== "number" ||
    !(value.chunkSize > 0)
  )
    return null;
  return {
    url: value.url,
    size: value.size,
    chunkSize: value.chunkSize,
    name: "name" in value && typeof value.name === "string" ? value.name : imageName(value.url),
  };
}

async function readManifest(v: Vfs, dir: string): Promise<Manifest | null> {
  const entry = await v.stat(`${dir}/image.json`);
  if (!entry) return null;
  try {
    const blob = await v.readBlob(`${dir}/image.json`);
    const metadata: unknown = JSON.parse(await blob.text());
    return parseImageManifest(metadata);
  } catch {
    /* corrupt manifest → treat as not installed */
  }
  return null;
}

async function imageBytesPresent(v: Vfs, dir: string): Promise<number> {
  const rec = await v.stat(imagePath(dir));
  if (!rec || rec.type === "folder") return 0;
  if (typeof rec.size === "number") return rec.size;
  try {
    return (await v.readBlob(imagePath(dir))).size;
  } catch {
    return 0;
  }
}

/**
 * One-shot upgrade from the pre-openWrite layout (image.json + seg-*.bin).
 * Assembles complete segment trees into disk.img and deletes the segments.
 * Incomplete trees are left alone — downloadImage will truncate/resume on
 * disk.img (or start fresh if only legacy segs exist).
 */
async function migrateLegacySegments(v: Vfs, dir: string, manifest: Manifest): Promise<void> {
  if (await v.stat(imagePath(dir))) return;
  const entries: VfsModule.FileEntry[] = await v.list(dir).catch(() => []);
  const segs = entries
    .filter(
      (e): e is VfsModule.FileEntry & { name: string } =>
        typeof e.name === "string" && /^seg-\d+\.bin$/.test(e.name),
    )
    .sort((a, b) => {
      const ai = Number(a.name.slice(4, -4));
      const bi = Number(b.name.slice(4, -4));
      return ai - bi;
    });
  if (!segs.length) return;
  let total = 0;
  for (const s of segs) total += typeof s.size === "number" ? s.size : 0;
  if (total !== manifest.size) return; // incomplete — ignore; user can re-download
  const parts: Blob[] = [];
  for (const s of segs) {
    parts.push(await v.readBlob(`${dir}/${s.name}`));
  }
  const blob = new Blob(parts, { type: "application/octet-stream" });
  if (blob.size !== manifest.size) return;
  await v.write(imagePath(dir), {
    type: "file",
    blob,
    mime: "application/octet-stream",
    size: blob.size,
    origName: IMAGE_FILE,
    versioning: false,
  });
  for (const s of segs) {
    await v.remove(`${dir}/${s.name}`).catch(() => {});
  }
}

/** Bytes already downloaded for an asset. 0 when nothing (or an incompatible
 *  manifest) is stored. */
export async function installedBytes(asset: ImageAsset): Promise<number> {
  const v = await vfs();
  const dir = dirFor(asset.url);
  const manifest = await readManifest(v, dir);
  if (!manifest || manifest.url !== asset.url || manifest.size !== asset.size) return 0;
  await migrateLegacySegments(v, dir, manifest);
  return Math.min(await imageBytesPresent(v, dir), asset.size);
}

/** True when the full image file is stored. */
export async function isImageInstalled(asset: ImageAsset): Promise<boolean> {
  return (await installedBytes(asset)) === asset.size;
}

/** The fully-downloaded image as a Blob, or null when incomplete. */
export async function getInstalledImage(url: string): Promise<Blob | null> {
  const v = await vfs();
  const dir = dirFor(url);
  const manifest = await readManifest(v, dir);
  if (!manifest || manifest.url !== url) return null;
  await migrateLegacySegments(v, dir, manifest);
  const present = await imageBytesPresent(v, dir);
  if (present !== manifest.size) return null;
  const blob = await v.readBlob(imagePath(dir));
  return blob.size === manifest.size ? blob : null;
}

/** Quota guard — delegates to the VFS helper (shared with other large writes). */
export async function quotaShortfall(bytesNeeded: number): Promise<string | null> {
  const v = await vfs();
  return v.storageQuotaShortfall(bytesNeeded);
}

/**
 * Download an image into the store, resuming past durable bytes already in
 * disk.img. Parts are fetched with no-referrer (i.copy.sh 403s any request
 * carrying one) in a small parallel window, appended via vfs.openWrite.
 * Abort via `signal` throws AbortError; everything already written stays.
 */
export async function downloadImage(
  asset: ImageAsset,
  opts: { signal?: AbortSignal; onProgress?: (p: ImageDownloadProgress) => void } = {},
): Promise<void> {
  const { signal, onProgress } = opts;
  const v = await vfs();
  const dir = dirFor(asset.url);
  await mkdirp(v, dir);

  let manifest = await readManifest(v, dir);
  if (
    !manifest ||
    manifest.url !== asset.url ||
    manifest.size !== asset.size ||
    manifest.chunkSize !== asset.chunkSize
  ) {
    // What is there of another image is not this one's beginning. It goes
    // before the new name is written, which would vouch for it.
    if (manifest) {
      const old = await v.openWrite(imagePath(dir), { append: true });
      try {
        await old.truncate(0);
      } finally {
        await old.close();
      }
    }
    manifest = {
      url: asset.url,
      size: asset.size,
      chunkSize: asset.chunkSize,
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

  await migrateLegacySegments(v, dir, manifest);

  const writer = await v.openWrite(imagePath(dir), {
    append: true,
    mime: "application/octet-stream",
  });
  try {
    // Align to a part boundary so resume never starts mid-part.
    const aligned = Math.floor(writer.size / asset.chunkSize) * asset.chunkSize;
    if (writer.size !== aligned) await writer.truncate(aligned);

    const partsTotal = partCount(asset.size, asset.chunkSize);
    let loaded = writer.size;
    let partsDone = Math.floor(loaded / asset.chunkSize);
    const report = () => onProgress?.({ loaded, total: asset.size, partsDone, partsTotal });
    report();

    if (loaded >= asset.size) {
      if (loaded > asset.size) await writer.truncate(asset.size);
      return;
    }

    const fetchPart = async (n: number): Promise<Uint8Array<ArrayBuffer>> => {
      const url = asset.whole ? asset.url : partUrlFor(asset.url, asset.chunkSize, n);
      const r = await fetch(url, {
        referrerPolicy: "no-referrer",
        signal,
      });
      if (!r.ok) throw new Error(`part ${String(n)}: HTTP ${String(r.status)}`);
      const buf = new Uint8Array(await r.arrayBuffer());
      const expected = expectedPartBytes(asset.size, asset.chunkSize, n);
      if (buf.length < expected)
        throw new Error(`part ${String(n)}: short response (${String(buf.length)} bytes)`);
      return buf.length > expected ? buf.subarray(0, expected) : buf;
    };

    let nextPart = partsDone;
    while (nextPart < partsTotal) {
      if (signal?.aborted) throw new DOMException("The download was cancelled.", "AbortError");
      const batchEnd = Math.min(nextPart + PARTS_PER_WRITE, partsTotal);
      const partIdxs: number[] = [];
      for (let n = nextPart; n < batchEnd; n++) partIdxs.push(n);
      const chunks: Uint8Array<ArrayBuffer>[] = Array.from({ length: partIdxs.length });
      let cursor = 0;
      const runner = async (): Promise<void> => {
        while (cursor < partIdxs.length) {
          const i = cursor++;
          const partIndex = partIdxs[i];
          if (partIndex === undefined) throw new Error(`Missing image part index ${String(i)}`);
          const chunk = await fetchPart(partIndex);
          chunks[i] = chunk;
          loaded += chunk.length;
          partsDone++;
          report();
        }
      };
      await Promise.all(
        Array.from({ length: Math.min(PART_PARALLELISM, partIdxs.length) }, runner),
      );
      const batch = new Blob(chunks, { type: "application/octet-stream" });
      await writer.write(batch);
      nextPart = batchEnd;
    }
    if (writer.size !== asset.size) {
      throw new Error(
        `image size mismatch: wrote ${String(writer.size)}, expected ${String(asset.size)}`,
      );
    }
  } finally {
    await writer.close();
  }
}

/** Every image folder in the store, for the manager's Disk Images sheet. */
export async function listInstalledImages(): Promise<InstalledImageRow[]> {
  const v = await vfs();
  if (!(await v.stat(machinesDir()))) return [];
  const entries = await v.list(machinesDir()).catch(() => []);
  const out: InstalledImageRow[] = [];
  for (const e of entries) {
    if (e.type !== "folder" || typeof e.name !== "string") continue;
    // Skip the per-VM tree once it exists (persistent disks / snapshots).
    if (e.name === "vms") continue;
    const dir = `${machinesDir()}/${e.name}`;
    const manifest = await readManifest(v, dir);
    if (!manifest) continue;
    await migrateLegacySegments(v, dir, manifest);
    const bytesPresent = Math.min(await imageBytesPresent(v, dir), manifest.size);
    out.push({
      id: e.name,
      dirPath: dir,
      url: manifest.url,
      name: manifest.name || imageName(manifest.url),
      size: manifest.size,
      bytesPresent,
      complete: bytesPresent === manifest.size,
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Uninstall: move the image's folder to the Trash (the /Home/Library/packages/Discs
 *  precedent — deleting the stored bytes in Filer works the same way). */
export async function removeImage(dirPath: string): Promise<void> {
  const v = await vfs();
  await v.moveToTrash(dirPath);
}
