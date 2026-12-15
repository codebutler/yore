// linux-store.ts — host-side state for installed NixOS persistence (#177).
//
// Layout in the Linux data folder (linuxRoot()):
//   state.json                         MMU { installed, generation, kernelAbi, … }
//   state-nommu.json                   NOMMU state metadata
//   disks/vdb                          MMU CBHD sparse dirty overlay (legacy path)
//   disks/vdb-nommu                    NOMMU CBHD sparse dirty overlay
//   disks/vdb.journal/frame-N/{chunk-N,manifest.json}       MMU CBHD frames
//   disks/vdb-nommu.journal/frame-N/{chunk-N,manifest.json} NOMMU CBHD frames
//   boot/mmu/current/manifest.json      MMU pointer/commit marker for next boot
//   boot/mmu/generation-N/{...}         retained MMU recovery generations
//   boot/mmu/selected.json              MMU generation selected for next boot
//   boot/nommu/{current,generation-N,selected.json} equivalent NOMMU records
//   boot/{current,generation-N,selected.json} guest compatibility handoff
//   home/                              optional offline user-data peek
//
// Mirrors the Machines product contract (save/load/delete overlay + Reset) for
// the two mode-coherent Linux state disks. MMU keeps the legacy paths so an
// existing installation is never migrated or copied merely to add NOMMU.
// VFS is injectable for bun tests.

import {
  applyDiskOverlayStream,
  applyDiskOverlayStreamInPlace,
  applyDiskOverlayBlobStreamInPlace,
  inspectDiskOverlayBlobStream,
  inspectDiskOverlayStream,
  iterDiskOverlayStreamChunks,
  TINYEMU_BLOCK_SIZE,
} from "../../emulator/disk-overlay.ts";
import type { NixWasmMode } from "./mode.ts";
import {
  applyLinuxStateBaseline,
  type LinuxStateBaseSource,
  type LinuxStateBaseline,
} from "./state-baseline.ts";
import { liveWriteSizes } from "../../../system/files/internal/open-write.ts";
import { appDataFolder } from "../../../system/files.ts";

/**
 * The Linux data folder, asked of the bound filesystem at call time.
 *
 * Its id is "Linux", not the app id "linux": the guest image (nix-wasm's
 * yore-bootloader and bootstrap) writes its boot generations and offline home
 * through 9P at /mnt/yore/Home/Library/Linux, so the folder's name is a
 * contract with the published image. Renaming it waits on a republished image.
 */
export function linuxRoot(): string {
  return appDataFolder("Linux");
}
export const LINUX_LOCK_NAME = "cb.linux.state";
export const STATE_SECTOR = TINYEMU_BLOCK_SIZE; // 512 — virtio-blk
/** Default capacity for a fresh state disk (bytes). Sparse on disk via CBHD;
 *  the live image is a SharedArrayBuffer of this size (shared with kernel
 *  workers — do not also keep a private copy). Must fit the uncompressed seed
 *  `/nix` (current squashfs expands past 750 MiB) plus headroom for installs.
 *
 *  Chromium rejects a 2 GiB SharedArrayBuffer before the guest even boots.
 *  1.75 GiB stays below that implementation boundary while retaining roughly
 *  1 GiB of post-seed space. Keep this sector-aligned. */
export const DEFAULT_STATE_DISK_BYTES = 1792 * 1024 * 1024; // 1.75 GiB

export type LinuxState = {
  installed: boolean;
  /** Memory model of the kernel/initramfs in this mode's boot/current. */
  bootMode?: "mmu" | "nommu";
  /** Host bootloader generation currently pointed at by this mode's boot/current. */
  generation?: number;
  kernelAbi?: number;
  systemPath?: string;
  /** A rollback selected a different system; let the guest sync its profile on next boot. */
  pendingProfileSwitch?: boolean;
  diskBytes: number;
  /** Immutable preseeded filesystem beneath this installation's CBHD journal. */
  base?: LinuxStateBaseSource;
  updatedAt?: string;
};

/** Minimal VFS surface this module needs (real js/vfs or a test fake). */
export type LinuxStoreVfs = {
  stat(path: string): Promise<{ type?: string; size?: number } | null | undefined>;
  mkdir(path: string, opts?: { icon?: unknown }): Promise<unknown>;
  write(path: string, record: Record<string, unknown>): Promise<unknown>;
  openWrite(
    path: string,
    opts: { append: boolean; mime: string; versioning: boolean },
  ): Promise<{ write(data: Blob): Promise<void>; close(): Promise<void> }>;
  readBlob(path: string): Promise<Blob>;
  remove(path: string): Promise<unknown>;
  list(path: string): Promise<Array<{ path?: string; name?: string }>>;
  /** Optional production hooks for mode-isolated large-Blob storage. */
  writeLinuxDiskChunk?: (
    this: LinuxStoreVfs,
    mode: NixWasmMode,
    path: string,
    blob: Blob,
  ) => Promise<void>;
  writeLinuxDiskChunks?: (
    this: LinuxStoreVfs,
    mode: NixWasmMode,
    chunks: Array<{ path: string; blob: Blob }>,
  ) => Promise<void>;
  readLinuxDiskChunk?(mode: NixWasmMode, path: string): Promise<Blob | undefined>;
  deleteLinuxDiskChunks?(mode: NixWasmMode): Promise<void>;
};

export function linuxStatePath(mode: NixWasmMode = "mmu"): string {
  return mode === "nommu" ? `${linuxRoot()}/state-nommu.json` : `${linuxRoot()}/state.json`;
}
export function linuxDiskPath(mode: NixWasmMode = "mmu"): string {
  return mode === "nommu" ? `${linuxRoot()}/disks/vdb-nommu` : `${linuxRoot()}/disks/vdb`;
}
export function linuxDiskJournalDir(mode: NixWasmMode = "mmu"): string {
  return `${linuxDiskPath(mode)}.journal`;
}
export function linuxBootDir(): string {
  return `${linuxRoot()}/boot`;
}
export function linuxBootModeDir(mode: NixWasmMode = "mmu"): string {
  return `${linuxBootDir()}/${mode}`;
}
export function linuxBootCurrentDir(mode: NixWasmMode = "mmu"): string {
  return `${linuxBootModeDir(mode)}/current`;
}
export function linuxBootSelectedPath(mode: NixWasmMode = "mmu"): string {
  return `${linuxBootModeDir(mode)}/selected.json`;
}
export function linuxHomeDir(): string {
  return `${linuxRoot()}/home`;
}

async function mkdirp(v: LinuxStoreVfs, path: string): Promise<void> {
  const parts = path.split("/").filter(Boolean);
  let cur = "";
  for (const p of parts) {
    cur += "/" + p;
    const st = await v.stat(cur);
    if (!st) await v.mkdir(cur);
  }
}

async function emptyTree(v: LinuxStoreVfs, path: string): Promise<void> {
  let entries: Array<{ path?: string; name?: string }>;
  try {
    entries = await v.list(path);
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.path) continue;
    if ((await v.stat(entry.path))?.type === "folder") await emptyTree(v, entry.path);
    await v.remove(entry.path);
  }
}

/** Lazy so bun tests can inject a fake without loading js/vfs (DOM/keyboard). */
let cachedDefaultVfs: LinuxStoreVfs | null = null;
async function vfsOf(v?: LinuxStoreVfs): Promise<LinuxStoreVfs> {
  if (v) return v;
  if (!cachedDefaultVfs) {
    // The VFS plus the mode-isolated chunk store the production hooks use.
    const [vfs, chunks] = await Promise.all([
      import("../../../system/files.ts"),
      import("../../../system/files/internal/disk-journal-store.ts"),
    ]);
    cachedDefaultVfs = { ...vfs, ...chunks } as unknown as LinuxStoreVfs;
  }
  return cachedDefaultVfs;
}

export async function ensureLinuxTree(v?: LinuxStoreVfs): Promise<void> {
  const vfs = await vfsOf(v);
  await mkdirp(vfs, `${linuxRoot()}/disks`);
  await mkdirp(vfs, `${linuxRoot()}/boot`);
  await mkdirp(vfs, `${linuxRoot()}/home`);
}

export async function loadLinuxState(
  v?: LinuxStoreVfs,
  mode: NixWasmMode = "mmu",
): Promise<LinuxState | null> {
  const vfs = await vfsOf(v);
  const path = linuxStatePath(mode);
  const st = await vfs.stat(path);
  if (!st || st.type === "folder") return null;
  try {
    const text = await (await vfs.readBlob(path)).text();
    const j = JSON.parse(text) as LinuxState;
    if (typeof j.diskBytes !== "number" || j.diskBytes <= 0) {
      j.diskBytes = DEFAULT_STATE_DISK_BYTES;
    } else if (!j.installed && j.diskBytes > DEFAULT_STATE_DISK_BYTES) {
      // The original 2 GiB default was persisted before its SAB allocation.
      // Repair those incomplete first-boot records in memory so users who hit
      // that failure can retry; never shrink an installed user's real disk.
      j.diskBytes = DEFAULT_STATE_DISK_BYTES;
    }
    return j;
  } catch {
    return null;
  }
}

/** Commit activation metadata without dropping the pinned preseeded base.
 * Incremental CBHD journals are dirties on that baseline; losing `base`
 * rematerializes the next boot from zeros and the guest treats the disk as
 * unstamped ("first boot / reset"), then fails when schema-3 has no squashfs. */
export function commitInstalledLinuxState(
  current: LinuxState | null | undefined,
  update: {
    bootMode: NixWasmMode;
    diskBytes: number;
    generation?: number;
    kernelAbi?: number;
    systemPath?: string;
  },
): LinuxState {
  return {
    installed: true,
    bootMode: update.bootMode,
    diskBytes: current?.diskBytes ?? update.diskBytes,
    generation: update.generation,
    kernelAbi: update.kernelAbi,
    systemPath: update.systemPath,
    base: current?.base,
  };
}

export async function saveLinuxState(
  state: LinuxState,
  v?: LinuxStoreVfs,
  mode: NixWasmMode = "mmu",
): Promise<void> {
  const vfs = await vfsOf(v);
  await ensureLinuxTree(vfs);
  const body = JSON.stringify({ ...state, updatedAt: new Date().toISOString() }, null, 2);
  const path = linuxStatePath(mode);
  await vfs.write(path, {
    type: "file",
    body,
    mime: "application/json",
    size: body.length,
    origName: path.slice(path.lastIndexOf("/") + 1),
    versioning: false,
  });
}

export async function saveStateDiskOverlay(
  blob: Blob | null | undefined,
  v?: LinuxStoreVfs,
  mode: NixWasmMode = "mmu",
): Promise<void> {
  const vfs = await vfsOf(v);
  await ensureLinuxTree(vfs);
  if (!blob || blob.size === 0) {
    await deleteStateDiskOverlay(vfs, mode);
    return;
  }
  await deleteStateDiskOverlay(vfs, mode);
  await writeStateDiskJournalFrame(blob, vfs, mode);
}

const JOURNAL_FRAME_RE = /^frame-([0-9]+)$/;
const JOURNAL_CHUNK_BYTES = 4 * 1024 * 1024;
// Compress and commit at most 16 MiB of source data at once. This cuts the
// transaction count by up to 4x while keeping peak transient memory bounded.
const EXTERNAL_CHUNK_BATCH = 4;
type StateDiskOverlay = Blob | Uint8Array;

type StateDiskJournalFrame = {
  generation: number;
  chunkPaths: string[];
  size: number;
  encoding: "identity" | "gzip";
  chunksAreFrames: boolean;
  externalChunks: boolean;
};

type StateDiskJournalManifest = {
  version: 1 | 2 | 3 | 4;
  size: number;
  chunks: number;
  encoding?: "gzip";
  storage?: "linux-idb";
};

async function gzipStateDiskChunk(bytes: Uint8Array): Promise<Blob> {
  let input: Uint8Array<ArrayBuffer>;
  if (
    bytes.buffer instanceof ArrayBuffer &&
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength
  ) {
    input = bytes as Uint8Array<ArrayBuffer>;
  } else {
    input = new Uint8Array(bytes.byteLength);
    input.set(bytes);
  }
  return transformStateDiskChunk(input, new CompressionStream("gzip"), "application/gzip");
}

async function gunzipStateDiskChunk(blob: Blob): Promise<Uint8Array<ArrayBuffer>> {
  const encoded = new Uint8Array(await blob.arrayBuffer());
  const decoded = await transformStateDiskChunk(
    encoded,
    new DecompressionStream("gzip"),
    "application/octet-stream",
  );
  return new Uint8Array(await decoded.arrayBuffer());
}

/** Feed typed bytes directly into a compression transform while draining its
 * output. A Blob.stream() source can fail with Chromium's opaque `network
 * error` under sustained multi-GB IndexedDB traffic even though no network I/O
 * exists; Response(stream) masks the same failure as `Failed to fetch`. */
async function transformStateDiskChunk(
  bytes: Uint8Array<ArrayBuffer>,
  transform: CompressionStream | DecompressionStream,
  type: string,
): Promise<Blob> {
  const output = streamToBlob(transform.readable, type);
  const writer = transform.writable.getWriter();
  try {
    await writer.write(bytes);
    await writer.close();
  } catch (error) {
    await writer.abort(error).catch(() => {});
    throw error;
  }
  return output;
}

async function streamToBlob(stream: ReadableStream<Uint8Array>, type: string): Promise<Blob> {
  const reader = stream.getReader();
  const parts: BlobPart[] = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.byteLength) parts.push(value.slice());
    }
  } finally {
    reader.releaseLock();
  }
  return new Blob(parts, { type });
}

async function decodeStateDiskChunk(blob: Blob, encoding: "identity" | "gzip"): Promise<Blob> {
  if (encoding === "identity") return blob;
  return new Blob([await gunzipStateDiskChunk(blob)], {
    type: "application/octet-stream",
  });
}

async function stateDiskJournalFrames(
  vfs: LinuxStoreVfs,
  mode: NixWasmMode,
): Promise<StateDiskJournalFrame[]> {
  let entries: Array<{ path?: string; name?: string }>;
  try {
    entries = await vfs.list(linuxDiskJournalDir(mode));
  } catch {
    return [];
  }
  const frames: StateDiskJournalFrame[] = [];
  for (const entry of entries) {
    const match = JOURNAL_FRAME_RE.exec(entry.name ?? "");
    const generation = Number(match?.[1]);
    if (!entry.path || !Number.isInteger(generation) || generation < 1) continue;

    const stat = await vfs.stat(entry.path);
    if (!stat) continue;
    if (stat.type !== "folder") {
      // Compatibility with the original immutable, single-record journal.
      if (!stat.size) continue;
      frames.push({
        generation,
        chunkPaths: [entry.path],
        size: stat.size,
        encoding: "identity",
        chunksAreFrames: false,
        externalChunks: false,
      });
      continue;
    }

    try {
      const value: unknown = JSON.parse(
        await (await vfs.readBlob(`${entry.path}/manifest.json`)).text(),
      );
      if (!value || typeof value !== "object") continue;
      const manifest: {
        version?: unknown;
        size?: unknown;
        chunks?: unknown;
        encoding?: unknown;
        storage?: unknown;
      } = value;
      if (
        (manifest.version !== 1 &&
          manifest.version !== 2 &&
          manifest.version !== 3 &&
          manifest.version !== 4) ||
        typeof manifest.size !== "number" ||
        !Number.isSafeInteger(manifest.size) ||
        manifest.size <= 0 ||
        typeof manifest.chunks !== "number" ||
        !Number.isSafeInteger(manifest.chunks) ||
        manifest.chunks <= 0 ||
        (manifest.version === 2 && manifest.encoding !== "gzip") ||
        (manifest.version === 4 && manifest.storage !== "linux-idb")
      ) {
        continue;
      }
      frames.push({
        generation,
        size: manifest.size,
        encoding: manifest.version >= 2 ? "gzip" : "identity",
        chunksAreFrames: manifest.version >= 3,
        externalChunks: manifest.version === 4,
        chunkPaths: Array.from(
          { length: manifest.chunks },
          (_, index) => `${String(entry.path)}/chunk-${String(index).padStart(8, "0")}`,
        ),
      });
    } catch {
      // The manifest is the commit marker. Ignore an interrupted frame.
    }
  }
  return frames.sort((a, b) => a.generation - b.generation);
}

async function writeStateDiskJournalFrame(
  overlay: StateDiskOverlay,
  vfs: LinuxStoreVfs,
  mode: NixWasmMode,
  onProgress?: (written: number, total: number) => void,
): Promise<void> {
  const dir = linuxDiskJournalDir(mode);
  await mkdirp(vfs, dir);
  const existingFrames = await stateDiskJournalFrames(vfs, mode);
  const generation = (existingFrames.at(-1)?.generation ?? 0) + 1;
  const name = `frame-${String(generation).padStart(8, "0")}`;
  const frameDir = `${dir}/${name}`;
  if (await vfs.stat(frameDir)) {
    await emptyTree(vfs, frameDir);
    await vfs.remove(frameDir);
  }
  await mkdirp(vfs, frameDir);
  const writeChunks = vfs.writeLinuxDiskChunks;
  const writeChunk = vfs.writeLinuxDiskChunk;
  const externalChunks = typeof writeChunks === "function" || typeof writeChunk === "function";

  const bytes = overlay instanceof Blob ? new Uint8Array(await overlay.arrayBuffer()) : overlay;
  const totalBytes = bytes.byteLength;
  let written = 0;
  let totalEncodedBytes = 0;
  let chunkCount = 0;
  onProgress?.(written, totalBytes);
  if (typeof writeChunks === "function") {
    let batch: Uint8Array<ArrayBuffer>[] = [];
    const flushBatch = async () => {
      if (!batch.length) return;
      const batchStart = chunkCount;
      const currentBatch = batch;
      batch = [];
      const records = await Promise.all(
        currentBatch.map(async (frame, offset) => {
          const chunkName = `chunk-${String(batchStart + offset).padStart(8, "0")}`;
          return {
            path: `${frameDir}/${chunkName}`,
            blob: await gzipStateDiskChunk(frame),
          };
        }),
      );
      await writeChunks.call(vfs, mode, records);
      const batchBytes = currentBatch.reduce((total, frame) => total + frame.byteLength, 0);
      totalEncodedBytes += batchBytes;
      chunkCount += currentBatch.length;
      // Independent CBHD chunks each carry their own small stream header, so
      // their encoded byte lengths can slightly exceed the source overlay.
      written = Math.min(totalBytes, written + batchBytes);
      onProgress?.(written, totalBytes);
    };
    for (const frame of iterDiskOverlayStreamChunks(bytes, JOURNAL_CHUNK_BYTES)) {
      batch.push(frame);
      if (batch.length >= EXTERNAL_CHUNK_BATCH) await flushBatch();
    }
    await flushBatch();
  } else {
    for (const frame of iterDiskOverlayStreamChunks(bytes, JOURNAL_CHUNK_BYTES)) {
      // Hand IndexedDB compressed, bounded, independently replayable records.
      const blob = await gzipStateDiskChunk(frame);
      const chunkName = `chunk-${String(chunkCount).padStart(8, "0")}`;
      const chunkPath = `${frameDir}/${chunkName}`;
      if (typeof writeChunk === "function") {
        await writeChunk.call(vfs, mode, chunkPath, blob);
      } else {
        await vfs.write(chunkPath, {
          type: "file",
          blob,
          mime: "application/octet-stream",
          size: blob.size,
          origName: chunkName,
          versioning: false,
        });
      }
      totalEncodedBytes += frame.byteLength;
      chunkCount++;
      written = Math.min(totalBytes, written + frame.byteLength);
      onProgress?.(written, totalBytes);
    }
  }

  const manifest: StateDiskJournalManifest = {
    version: externalChunks ? 4 : 3,
    size: totalEncodedBytes,
    chunks: chunkCount,
    encoding: "gzip",
    ...(externalChunks ? { storage: "linux-idb" as const } : {}),
  };
  const body = JSON.stringify(manifest);
  await vfs.write(`${frameDir}/manifest.json`, {
    type: "file",
    body,
    mime: "application/json",
    size: body.length,
    origName: "manifest.json",
    versioning: false,
  });
}

async function deleteStateDiskJournal(vfs: LinuxStoreVfs, mode: NixWasmMode): Promise<void> {
  const dir = linuxDiskJournalDir(mode);
  if (await vfs.stat(dir)) {
    await emptyTree(vfs, dir);
    await vfs.remove(dir);
  }
  await vfs.deleteLinuxDiskChunks?.(mode);
}

async function readStateDiskJournalChunk(
  vfs: LinuxStoreVfs,
  mode: NixWasmMode,
  frame: StateDiskJournalFrame,
  path: string,
): Promise<Blob> {
  if (!frame.externalChunks) return vfs.readBlob(path);
  const blob = await vfs.readLinuxDiskChunk?.(mode, path);
  if (!blob) throw new Error(`missing external state-disk chunk ${path}`);
  return blob;
}

/** Append one incremental CBHD save to the durable state-disk journal.
 * Empty saves are ignored. Frames are immutable directories of bounded VFS
 * records, replayed in numeric order. The manifest is written last so a crash
 * cannot expose a partial frame. This avoids both cloning an already-stored
 * multi-hundred-MiB Blob and IndexedDB's large transient-Blob read failures. */
export async function appendStateDiskOverlay(
  overlay: StateDiskOverlay,
  v?: LinuxStoreVfs,
  mode: NixWasmMode = "mmu",
  onProgress?: (written: number, total: number) => void,
): Promise<boolean> {
  const vfs = await vfsOf(v);
  const inspection =
    overlay instanceof Blob
      ? await inspectDiskOverlayBlobStream(overlay, STATE_SECTOR)
      : inspectDiskOverlayStream(overlay, STATE_SECTOR);
  if (inspection.blocks === 0) return false;
  await ensureLinuxTree(vfs);
  await writeStateDiskJournalFrame(overlay, vfs, mode, onProgress);
  return true;
}

export async function loadStateDiskOverlay(
  v?: LinuxStoreVfs,
  mode: NixWasmMode = "mmu",
): Promise<Blob | undefined> {
  const vfs = await vfsOf(v);
  const path = linuxDiskPath(mode);
  const st = await vfs.stat(path);
  const parts: Blob[] = [];
  try {
    if (st && st.type !== "folder" && st.size !== 0) parts.push(await vfs.readBlob(path));
    for (const frame of await stateDiskJournalFrames(vfs, mode)) {
      let decodedSize = 0;
      for (const chunkPath of frame.chunkPaths) {
        const chunk = await decodeStateDiskChunk(
          await readStateDiskJournalChunk(vfs, mode, frame, chunkPath),
          frame.encoding,
        );
        decodedSize += chunk.size;
        parts.push(chunk);
      }
      if (decodedSize !== frame.size) {
        throw new Error(`incomplete state-disk journal frame ${String(frame.generation)}`);
      }
    }
    return parts.length ? new Blob(parts, { type: "application/octet-stream" }) : undefined;
  } catch {
    return undefined;
  }
}

/** Uncompressed CBHD journal byte length without reading/decompressing payloads. */
export async function stateDiskOverlayByteLength(
  v?: LinuxStoreVfs,
  mode: NixWasmMode = "mmu",
): Promise<number> {
  const vfs = await vfsOf(v);
  const st = await vfs.stat(linuxDiskPath(mode));
  const baseSize = st && st.type !== "folder" ? (st.size ?? 0) : 0;
  const frames = await stateDiskJournalFrames(vfs, mode);
  return baseSize + frames.reduce((size, frame) => size + frame.size, 0);
}

/**
 * A browser can terminate an in-flight pagehide flush after the boot mirror
 * was exported but before the first state-disk frame reached IndexedDB. Such a
 * record is not bootable: the installed userspace lives on the state disk, so
 * selecting it with no durable sectors can kill PID 1 during cold boot.
 *
 * Downgrade only that impossible installed/no-disk combination to a fresh
 * install. Valid installed disks (including legacy single-file CBHD overlays)
 * are left untouched.
 */
export async function recoverInterruptedLinuxInstall(
  state: LinuxState,
  v?: LinuxStoreVfs,
  mode: NixWasmMode = "mmu",
): Promise<LinuxState> {
  if (!state.installed || (await stateDiskOverlayByteLength(v, mode)) > 0) return state;
  const vfs = await vfsOf(v);
  // A mirror without its installed disk is unusable and would let the
  // first-install poll recommit stale metadata before the guest has reseeded.
  await emptyTree(vfs, linuxBootModeDir(mode));
  try {
    const legacyDir = `${linuxBootDir()}/current`;
    const manifest = JSON.parse(
      await (await vfs.readBlob(`${legacyDir}/manifest.json`)).text(),
    ) as BootMirrorManifest;
    if (manifest.mode === mode) await emptyTree(vfs, legacyDir);
  } catch {
    /* no complete legacy handoff */
  }
  const recovered: LinuxState = {
    installed: false,
    diskBytes: state.diskBytes,
    base: state.base,
  };
  await saveLinuxState(recovered, vfs, mode);
  return recovered;
}

export async function deleteStateDiskOverlay(
  v?: LinuxStoreVfs,
  mode: NixWasmMode = "mmu",
): Promise<void> {
  const vfs = await vfsOf(v);
  const path = linuxDiskPath(mode);
  if (await vfs.stat(path)) await vfs.remove(path);
  await deleteStateDiskJournal(vfs, mode);
}

/**
 * Build the in-memory state-disk image for boot: zero-filled capacity with
 * any saved CBHD dirties applied.
 */
export async function materializeStateDiskImage(
  diskBytes: number = DEFAULT_STATE_DISK_BYTES,
  v?: LinuxStoreVfs,
  mode: NixWasmMode = "mmu",
  baseline?: LinuxStateBaseline,
  onBaselineProgress?: (written: number, total: number) => void,
): Promise<Uint8Array> {
  const bytes = Math.floor(diskBytes / STATE_SECTOR) * STATE_SECTOR;
  // SharedArrayBuffer so kernel-host can hand the same bytes to every worker
  // without a second multi-hundred-MB / GiB copy.
  const sab = new SharedArrayBuffer(bytes);
  const image = new Uint8Array(sab);
  if (baseline) {
    if (baseline.mode !== mode || baseline.diskBytes !== bytes) {
      throw new Error("Linux state baseline does not match the selected state disk.");
    }
    await applyLinuxStateBaseline(image, baseline.overlay, STATE_SECTOR, onBaselineProgress);
  }
  const vfs = await vfsOf(v);
  const basePath = linuxDiskPath(mode);
  const base = await vfs.stat(basePath);
  if (base && base.type !== "folder" && base.size) {
    await applyDiskOverlayBlobStreamInPlace(image, await vfs.readBlob(basePath), STATE_SECTOR);
  }
  for (const frame of await stateDiskJournalFrames(vfs, mode)) {
    if (!frame.chunksAreFrames) {
      const parts: Blob[] = [];
      for (const chunkPath of frame.chunkPaths) {
        parts.push(
          await decodeStateDiskChunk(
            await readStateDiskJournalChunk(vfs, mode, frame, chunkPath),
            frame.encoding,
          ),
        );
      }
      await applyDiskOverlayBlobStreamInPlace(
        image,
        new Blob(parts, { type: "application/octet-stream" }),
        STATE_SECTOR,
      );
      continue;
    }
    let decodedSize = 0;
    for (const chunkPath of frame.chunkPaths) {
      const chunk = await gunzipStateDiskChunk(
        await readStateDiskJournalChunk(vfs, mode, frame, chunkPath),
      );
      decodedSize += chunk.byteLength;
      applyDiskOverlayStreamInPlace(image, chunk);
    }
    if (decodedSize !== frame.size) {
      throw new Error(`incomplete state-disk journal frame ${String(frame.generation)}`);
    }
  }
  return image;
}

/** Apply overlay bytes onto a zero image (pure; used by tests + boot). */
export function applyStateDiskOverlayBytes(diskBytes: number, overlay: Uint8Array): Uint8Array {
  const bytes = Math.floor(diskBytes / STATE_SECTOR) * STATE_SECTOR;
  const image = new Uint8Array(bytes);
  return applyDiskOverlayStream(image, overlay);
}

/** Wipe installed state (Reset Linux). Keeps the ISO; next boot re-installs. */
export async function resetLinuxState(
  opts: { keepHome?: boolean } = {},
  v?: LinuxStoreVfs,
): Promise<void> {
  const vfs = await vfsOf(v);
  await deleteStateDiskOverlay(vfs, "mmu");
  await deleteStateDiskOverlay(vfs, "nommu");
  for (const mode of ["mmu", "nommu"] as const) {
    const statePath = linuxStatePath(mode);
    if (await vfs.stat(statePath)) await vfs.remove(statePath);
  }
  await emptyTree(vfs, linuxBootDir());
  if (!opts.keepHome) {
    await emptyTree(vfs, linuxHomeDir());
  }
  await ensureLinuxTree(vfs);
}

/**
 * Read the host bootloader mirror for the current generation, if present.
 * Returns null when the mirror is incomplete (fall back to ISO boot).
 */
export type BootMirrorManifest = {
  system?: string;
  kernelAbi?: number;
  generation?: number;
  nixosVersion?: string;
  mode?: "mmu" | "nommu";
};

function isBootMirrorManifest(value: unknown): value is BootMirrorManifest {
  if (!value || typeof value !== "object") return false;
  const fields: {
    system?: unknown;
    kernelAbi?: unknown;
    generation?: unknown;
    nixosVersion?: unknown;
    mode?: unknown;
  } = value;
  return (
    (fields.system === undefined || typeof fields.system === "string") &&
    (fields.kernelAbi === undefined || typeof fields.kernelAbi === "number") &&
    (fields.generation === undefined || typeof fields.generation === "number") &&
    (fields.nixosVersion === undefined || typeof fields.nixosVersion === "string") &&
    (fields.mode === undefined || fields.mode === "mmu" || fields.mode === "nommu")
  );
}

export type BootMirror = {
  vmlinux: ArrayBuffer;
  initramfs: ArrayBuffer;
  manifest: BootMirrorManifest | null;
};

const guestBootCurrentDir = () => `${linuxBootDir()}/current`;
const guestBootSelectedPath = () => `${linuxBootDir()}/selected.json`;
const guestBootCapabilitiesPath = () => `${linuxBootDir()}/host-capabilities.json`;
const guestBootCommittedPath = () => `${guestBootCurrentDir()}/committed.json`;

/** Advertise the opt-in guest activation handshake. Older published guests
 * ignore this file; newer guests wait for committed.json before exposing init. */
export async function advertiseGuestBootDurability(v?: LinuxStoreVfs): Promise<void> {
  const vfs = await vfsOf(v);
  await ensureLinuxTree(vfs);
  const body = JSON.stringify({ durableBootCommit: 1 }, null, 2);
  await vfs.write(guestBootCapabilitiesPath(), {
    type: "file",
    body,
    mime: "application/json",
    size: body.length,
    origName: "host-capabilities.json",
    versioning: false,
  });
}

/** Release a handshake-aware guest only after its state disk and installed
 * metadata are durable. Generation + mode prevent stale acknowledgements. */
export async function acknowledgeGuestBootExport(
  manifest: BootMirrorManifest,
  v?: LinuxStoreVfs,
): Promise<void> {
  const vfs = await vfsOf(v);
  await mkdirp(vfs, guestBootCurrentDir());
  const body = JSON.stringify(manifest, null, 2);
  await vfs.write(guestBootCommittedPath(), {
    type: "file",
    body,
    mime: "application/json",
    size: body.length,
    origName: "committed.json",
    versioning: false,
  });
}

export async function guestBootCommitMatches(
  manifest: BootMirrorManifest,
  v?: LinuxStoreVfs,
): Promise<boolean> {
  const vfs = await vfsOf(v);
  try {
    const committed = JSON.parse(
      await (await vfs.readBlob(guestBootCommittedPath())).text(),
    ) as BootMirrorManifest;
    return (
      committed.mode === manifest.mode &&
      committed.generation === manifest.generation &&
      committed.kernelAbi === manifest.kernelAbi &&
      committed.system === manifest.system
    );
  } catch {
    return false;
  }
}

/** Cheap readiness probe for the guest's 9P handoff. The guest copies the
 * manifest last, so this avoids repeatedly reading growing 50+ MiB boot blobs
 * while first activation is still exporting them. */
export async function guestBootExportManifest(
  mode: NixWasmMode,
  v?: LinuxStoreVfs,
): Promise<BootMirrorManifest | null> {
  const vfs = await vfsOf(v);
  const dir = guestBootCurrentDir();
  try {
    const manifest = JSON.parse(
      await (await vfs.readBlob(`${dir}/manifest.json`)).text(),
    ) as BootMirrorManifest;
    const generation = Math.floor(manifest.generation ?? 0);
    if (manifest.mode !== mode || !Number.isFinite(generation) || generation < 1) return null;
    // Current guests use current/manifest.json as a tiny pointer to retained
    // generation-N blobs; older guests flattened the blobs under current/.
    const retained = `${linuxBootDir()}/generation-${String(generation)}`;
    const currentKernel = await vfs.stat(`${dir}/vmlinux.wasm`);
    const currentInitramfs = await vfs.stat(`${dir}/initramfs.cpio.gz`);
    const kernel = currentKernel?.size ? currentKernel : await vfs.stat(`${retained}/vmlinux.wasm`);
    const initramfs = currentInitramfs?.size
      ? currentInitramfs
      : await vfs.stat(`${retained}/initramfs.cpio.gz`);
    return kernel?.size && initramfs?.size ? manifest : null;
  } catch {
    return null;
  }
}

const BOOT_EXPORT_SKIP = new Set([
  "manifest.json",
  "committed.json",
  "host-capabilities.json",
  "selected.json",
]);

export type GuestBootExportProgress = {
  written: number;
  expected?: number;
  files: Array<{ path: string; size: number }>;
};

/** Per-file sizes under one export directory, including nested payload dirs.
 * Stats only — never reads the 50+ MiB bodies while the guest is still writing. */
async function exportDirFiles(
  vfs: LinuxStoreVfs,
  dir: string,
): Promise<Array<{ path: string; size: number }>> {
  let entries: Array<{ path?: string; name?: string; type?: string }>;
  try {
    entries = await vfs.list(dir);
  } catch {
    return [];
  }
  const files: Array<{ path: string; size: number }> = [];
  for (const entry of entries) {
    const name = entry.name ?? "";
    if (!name || BOOT_EXPORT_SKIP.has(name) || name.endsWith(".json")) continue;
    const path = entry.path ?? `${dir}/${name}`;
    const st = await vfs.stat(path);
    if (st?.type === "folder") {
      files.push(...(await exportDirFiles(vfs, path)));
      continue;
    }
    const size = st?.size ?? 0;
    if (size > 0) files.push({ path, size });
  }
  return files;
}

/** Host-visible first-boot copy progress. The guest writes kernel/initramfs
 * (or numbered payload blobs) over 9P, then `manifest.json` last. Scope retained
 * payloads to the active mode so a prior mode's mirror cannot impersonate this
 * boot's copy. */
export async function guestBootExportProgress(
  expected?: { kernelBytes?: number; initramfsBytes?: number },
  v?: LinuxStoreVfs,
  mode?: NixWasmMode,
): Promise<GuestBootExportProgress> {
  const vfs = await vfsOf(v);
  const roots = mode
    ? [linuxBootDir(), linuxBootModeDir(mode)]
    : [linuxBootDir(), linuxBootModeDir("nommu"), linuxBootModeDir("mmu")];
  const dirs = mode
    ? [guestBootCurrentDir(), linuxBootCurrentDir(mode)]
    : [guestBootCurrentDir(), linuxBootCurrentDir("nommu"), linuxBootCurrentDir("mmu")];
  for (const root of roots) {
    try {
      for (const entry of await vfs.list(root)) {
        if (/^generation-[1-9][0-9]*$/.test(entry.name ?? "")) {
          dirs.push(entry.path ?? `${root}/${String(entry.name)}`);
        }
      }
    } catch {
      /* boot tree may not exist yet */
    }
  }
  const files: Array<{ path: string; size: number }> = [];
  const seen = new Set<string>();
  let written = 0;
  for (const dir of dirs) {
    const listed = await exportDirFiles(vfs, dir);
    files.push(...listed);
    for (const file of listed) seen.add(file.path);
    written = Math.max(
      written,
      listed.reduce((total, file) => total + file.size, 0),
    );
  }
  const bootPrefix = `${linuxBootDir()}/`;
  let liveTotal = 0;
  for (const live of liveWriteSizes()) {
    if (!live.path.startsWith(bootPrefix) || live.size <= 0) continue;
    liveTotal += live.size;
    if (!seen.has(live.path)) files.push(live);
  }
  written = Math.max(written, liveTotal);
  const expectedBytes = (expected?.kernelBytes ?? 0) + (expected?.initramfsBytes ?? 0);
  files.sort((a, b) => a.path.localeCompare(b.path));
  return {
    written,
    expected: expectedBytes > 0 ? Math.max(expectedBytes, written) : undefined,
    files,
  };
}

/** Retire the shared compatibility payload after its mode-specific archive is
 * durable. The guest handoff is an export queue, not another recovery copy:
 * retaining its kernel + initramfs duplicates every generation in IndexedDB
 * and can exhaust browser quota after exercising both memory modes.
 *
 * Keep current/committed.json for handshake-aware guests. Re-read the current
 * manifest before deleting anything so a newer activation can never be swept
 * while an older archive is finishing. */
async function retireGuestBootExport(
  archived: BootMirrorManifest,
  vfs: LinuxStoreVfs,
): Promise<void> {
  const currentDir = guestBootCurrentDir();
  let current: BootMirrorManifest;
  try {
    current = JSON.parse(
      await (await vfs.readBlob(`${currentDir}/manifest.json`)).text(),
    ) as BootMirrorManifest;
  } catch {
    return;
  }
  if (
    current.mode !== archived.mode ||
    current.generation !== archived.generation ||
    current.kernelAbi !== archived.kernelAbi ||
    current.system !== archived.system
  ) {
    return;
  }

  const generation = Math.floor(archived.generation ?? 0);
  if (Number.isFinite(generation) && generation >= 1) {
    const retainedDir = `${linuxBootDir()}/generation-${String(generation)}`;
    try {
      const retainedManifest = JSON.parse(
        await (await vfs.readBlob(`${retainedDir}/manifest.json`)).text(),
      ) as BootMirrorManifest;
      if (
        retainedManifest.mode === archived.mode &&
        retainedManifest.generation === archived.generation &&
        retainedManifest.kernelAbi === archived.kernelAbi &&
        retainedManifest.system === archived.system
      ) {
        await emptyTree(vfs, retainedDir);
        await vfs.remove(retainedDir);
      }
    } catch {
      /* Older guests flatten the payload under current/. */
    }
  }

  // Remove the export manifest last: until then readers either see the complete
  // export or reject it because a payload disappeared. committed.json remains.
  for (const name of ["vmlinux.wasm", "initramfs.cpio.gz", "manifest.json"]) {
    const path = `${currentDir}/${name}`;
    if (await vfs.stat(path)) await vfs.remove(path);
  }
}

async function loadBootMirrorDir(
  dir: string,
  currentDir: string,
  generationsDir: string,
  v?: LinuxStoreVfs,
): Promise<BootMirror | null> {
  const vfs = await vfsOf(v);
  let manifest: BootMirrorManifest | null = null;
  try {
    const parsed: unknown = JSON.parse(await (await vfs.readBlob(`${dir}/manifest.json`)).text());
    if (isBootMirrorManifest(parsed)) manifest = parsed;
  } catch {
    /* optional for legacy current mirrors */
  }

  try {
    const vmlinuxBlob = await vfs.readBlob(`${dir}/vmlinux.wasm`);
    const initrdBlob = await vfs.readBlob(`${dir}/initramfs.cpio.gz`);
    if (!vmlinuxBlob.size || !initrdBlob.size) throw new Error("incomplete boot mirror");
    return {
      vmlinux: await vmlinuxBlob.arrayBuffer(),
      initramfs: await initrdBlob.arrayBuffer(),
      manifest,
    };
  } catch {
    /* current may be a manifest-only pointer to a retained generation */
  }

  if (dir !== currentDir) return null;
  const generation = Math.floor(manifest?.generation ?? 0);
  if (!Number.isFinite(generation) || generation < 1) return null;
  const retained = await loadBootMirrorDir(
    `${generationsDir}/generation-${String(generation)}`,
    currentDir,
    generationsDir,
    vfs,
  );
  if (!retained?.manifest || retained.manifest.generation !== generation) return null;
  if (
    retained.manifest.kernelAbi !== manifest?.kernelAbi ||
    retained.manifest.mode !== manifest?.mode ||
    retained.manifest.system !== manifest?.system
  ) {
    return null;
  }
  return { ...retained, manifest };
}

async function loadNamespacedBootMirror(
  v?: LinuxStoreVfs,
  mode: NixWasmMode = "mmu",
): Promise<BootMirror | null> {
  return loadBootMirrorDir(
    linuxBootCurrentDir(mode),
    linuxBootCurrentDir(mode),
    linuxBootModeDir(mode),
    v,
  );
}

export async function loadBootMirror(
  v?: LinuxStoreVfs,
  mode: NixWasmMode = "mmu",
): Promise<BootMirror | null> {
  const namespaced = await loadNamespacedBootMirror(v, mode);
  if (namespaced) return namespaced;

  // Current published guests export to the legacy shared directory. Treat it
  // only as an import source, and only when its manifest proves the mode.
  const legacy = await loadBootMirrorDir(
    guestBootCurrentDir(),
    guestBootCurrentDir(),
    linuxBootDir(),
    v,
  );
  return legacy?.manifest?.mode === mode ? legacy : null;
}

export function loadBootGeneration(
  generation: number,
  v?: LinuxStoreVfs,
  mode: NixWasmMode = "mmu",
): Promise<BootMirror | null> {
  const gen = Math.floor(generation);
  if (!Number.isFinite(gen) || gen < 1) return Promise.resolve(null);
  return loadBootMirrorDir(
    `${linuxBootModeDir(mode)}/generation-${String(gen)}`,
    linuxBootCurrentDir(mode),
    linuxBootModeDir(mode),
    v,
  );
}

export async function listBootGenerations(
  v?: LinuxStoreVfs,
  mode: NixWasmMode = "mmu",
): Promise<number[]> {
  const vfs = await vfsOf(v);
  let entries: Array<{ path?: string; name?: string }>;
  try {
    entries = await vfs.list(linuxBootModeDir(mode));
  } catch {
    return [];
  }
  const generations = entries
    .map((entry) => /^generation-([1-9][0-9]*)$/.exec(entry.name ?? "")?.[1])
    .filter((generation): generation is string => generation !== undefined)
    .map(Number);
  return [...new Set(generations)].sort((a, b) => a - b);
}

/**
 * Write a host bootloader generation mirror (G5). Copies kernel+initrd+manifest
 * into boot/MODE/generation-N/ and updates boot/MODE/current/ for the next
 * cold boot. Equal generation numbers in MMU and NOMMU never collide.
 */
export async function writeBootMirror(
  opts: {
    generation: number;
    vmlinux: Blob | ArrayBuffer | Uint8Array;
    initramfs: Blob | ArrayBuffer | Uint8Array;
    manifest: BootMirrorManifest;
    /** Archive-only callers commit installed state after the disk frame. */
    updateState?: boolean;
  },
  v?: LinuxStoreVfs,
): Promise<void> {
  const vfs = await vfsOf(v);
  const gen = Math.floor(opts.generation);
  if (!Number.isFinite(gen) || gen < 1) throw new Error("boot mirror: invalid generation");
  const mode = opts.manifest.mode ?? "mmu";
  const genDir = `${linuxBootModeDir(mode)}/generation-${String(gen)}`;
  await mkdirp(vfs, genDir);
  await mkdirp(vfs, linuxBootCurrentDir(mode));

  const asBlob = (x: Blob | ArrayBuffer | Uint8Array): Blob => {
    if (x instanceof Blob) return x;
    return new Blob([x as BlobPart], { type: "application/octet-stream" });
  };
  const vmlinux = asBlob(opts.vmlinux);
  const initramfs = asBlob(opts.initramfs);
  const manifestBody = JSON.stringify(opts.manifest, null, 2);

  const writeBin = async (dir: string, name: string, blob: Blob) => {
    await vfs.write(`${dir}/${name}`, {
      type: "file",
      blob,
      mime: "application/octet-stream",
      size: blob.size,
      origName: name,
      versioning: false,
    });
  };
  const writeText = async (dir: string, name: string, body: string) => {
    await vfs.write(`${dir}/${name}`, {
      type: "file",
      body,
      mime: "application/json",
      size: body.length,
      origName: name,
      versioning: false,
    });
  };

  await writeBin(genDir, "vmlinux.wasm", vmlinux);
  await writeBin(genDir, "initramfs.cpio.gz", initramfs);
  await writeText(genDir, "manifest.json", manifestBody);

  // current/ is a tiny committed pointer to the retained generation. Avoid
  // duplicating 50+ MiB of boot blobs in IndexedDB (and, for guest exports,
  // transferring them over synchronous 9P twice). Direct legacy current blobs
  // remain readable, but new writes remove them before flipping the manifest.
  const cur = linuxBootCurrentDir(mode);
  for (const name of ["vmlinux.wasm", "initramfs.cpio.gz"]) {
    const path = `${cur}/${name}`;
    if (await vfs.stat(path)) await vfs.remove(path);
  }
  await writeText(cur, "manifest.json", manifestBody);

  if (opts.updateState !== false) {
    const prev = (await loadLinuxState(vfs, mode)) || {
      installed: true,
      diskBytes: DEFAULT_STATE_DISK_BYTES,
    };
    await saveLinuxState(
      {
        ...prev,
        installed: true,
        bootMode: opts.manifest.mode ?? prev.bootMode,
        generation: gen,
        kernelAbi: opts.manifest.kernelAbi ?? prev.kernelAbi,
        systemPath: opts.manifest.system ?? prev.systemPath,
      },
      vfs,
      mode,
    );
  }
}

export async function writeBootSelection(
  manifest: BootMirrorManifest | null,
  v?: LinuxStoreVfs,
  mode: NixWasmMode = manifest?.mode ?? "mmu",
): Promise<void> {
  const vfs = await vfsOf(v);
  const path = linuxBootSelectedPath(mode);
  const handoff = guestBootSelectedPath();
  if (!manifest) {
    if (await vfs.stat(path)) await vfs.remove(path);
    if (await vfs.stat(handoff)) await vfs.remove(handoff);
    return;
  }
  await ensureLinuxTree(vfs);
  await mkdirp(vfs, linuxBootModeDir(mode));
  const body = JSON.stringify(manifest, null, 2);
  for (const selectedPath of [path, handoff]) {
    await vfs.write(selectedPath, {
      type: "file",
      body,
      mime: "application/json",
      size: body.length,
      origName: "selected.json",
      versioning: false,
    });
  }
}

/** Import the current guest export into its durable mode namespace. The shared
 * path is a compatibility handoff for already-published guests, never the
 * authoritative boot record. */
export async function archiveGuestBootMirror(
  mode: NixWasmMode,
  v?: LinuxStoreVfs,
  onlyIfNamespacedMissing = false,
): Promise<boolean> {
  const vfs = await vfsOf(v);
  const namespaced = await loadNamespacedBootMirror(vfs, mode);
  if (onlyIfNamespacedMissing && namespaced) {
    const pending = await guestBootExportManifest(mode, vfs);
    const namespacedManifest = namespaced.manifest;
    if (
      pending &&
      namespacedManifest &&
      namespacedManifest.generation === pending.generation &&
      namespacedManifest.kernelAbi === pending.kernelAbi &&
      namespacedManifest.system === pending.system
    ) {
      await retireGuestBootExport(pending, vfs);
    }
    return true;
  }
  const mirror = await loadBootMirrorDir(
    guestBootCurrentDir(),
    guestBootCurrentDir(),
    linuxBootDir(),
    vfs,
  );
  if (!mirror?.manifest || mirror.manifest.mode !== mode) return false;
  const generation = Math.floor(mirror.manifest.generation ?? 0);
  if (!Number.isFinite(generation) || generation < 1) return false;
  if (
    namespaced?.manifest?.generation === generation &&
    namespaced.manifest.kernelAbi === mirror.manifest.kernelAbi &&
    namespaced.manifest.mode === mirror.manifest.mode &&
    namespaced.manifest.system === mirror.manifest.system
  ) {
    await retireGuestBootExport(mirror.manifest, vfs);
    return true;
  }
  await writeBootMirror(
    {
      generation,
      vmlinux: mirror.vmlinux,
      initramfs: mirror.initramfs,
      manifest: mirror.manifest,
      updateState: false,
    },
    vfs,
  );
  // Verify the archive before reclaiming the shared export. writeBootMirror's
  // manifest is its commit marker, so this read also catches quota-truncated
  // copies and leaves the compatibility payload available for a later retry.
  const archived = await loadNamespacedBootMirror(vfs, mode);
  if (
    archived?.manifest?.generation !== generation ||
    archived.manifest.kernelAbi !== mirror.manifest.kernelAbi ||
    archived.manifest.mode !== mirror.manifest.mode ||
    archived.manifest.system !== mirror.manifest.system
  ) {
    throw new Error(`Linux generation ${String(generation)} archive verification failed.`);
  }
  await retireGuestBootExport(mirror.manifest, vfs);
  return true;
}

class BootGenerationValidationError extends Error {}

function assertBootGeneration(
  generation: number,
  mirror: BootMirror | null,
  expected: { mode: "mmu" | "nommu"; kernelAbi: number; minKernelAbi?: number },
): asserts mirror is BootMirror & {
  manifest: BootMirrorManifest & { generation: number };
} {
  if (!mirror?.manifest)
    throw new BootGenerationValidationError(
      `Linux generation ${String(generation)} is incomplete.`,
    );
  if (mirror.manifest.generation !== generation)
    throw new BootGenerationValidationError(
      `Linux generation ${String(generation)} has a mismatched manifest.`,
    );
  if (mirror.manifest.mode !== expected.mode)
    throw new BootGenerationValidationError(
      `Linux generation ${String(generation)} uses a different memory mode.`,
    );
  const minKernelAbi = expected.minKernelAbi ?? expected.kernelAbi;
  if (
    typeof mirror.manifest.kernelAbi !== "number" ||
    mirror.manifest.kernelAbi < minKernelAbi ||
    mirror.manifest.kernelAbi > expected.kernelAbi
  )
    throw new BootGenerationValidationError(
      `Linux generation ${String(generation)} requires a different engine ABI.`,
    );
  if (
    typeof mirror.manifest.system !== "string" ||
    !mirror.manifest.system.startsWith("/nix/store/")
  )
    throw new BootGenerationValidationError(
      `Linux generation ${String(generation)} has an invalid system path.`,
    );
}

/** Select a retained generation and synchronize this mode's boot/current + state. */
export async function selectBootGeneration(
  generation: number,
  expected: { mode: "mmu" | "nommu"; kernelAbi: number; minKernelAbi?: number },
  v?: LinuxStoreVfs,
): Promise<BootMirrorManifest & { generation: number }> {
  const vfs = await vfsOf(v);
  const mirror = await loadBootGeneration(generation, vfs, expected.mode);
  assertBootGeneration(generation, mirror, expected);
  await writeBootMirror(
    {
      generation,
      vmlinux: mirror.vmlinux,
      initramfs: mirror.initramfs,
      manifest: mirror.manifest,
    },
    vfs,
  );
  await writeBootSelection(mirror.manifest, vfs, expected.mode);
  const state = await loadLinuxState(vfs, expected.mode);
  if (state) await saveLinuxState({ ...state, pendingProfileSwitch: true }, vfs, expected.mode);
  return mirror.manifest;
}

/** Select the newest retained generation older than this mode's boot/current. */
export async function rollbackBootGeneration(
  expected: { mode: "mmu" | "nommu"; kernelAbi: number; minKernelAbi?: number },
  v?: LinuxStoreVfs,
): Promise<BootMirrorManifest & { generation: number }> {
  const current = await loadBootMirror(v, expected.mode);
  const currentGeneration = current?.manifest?.generation;
  if (!Number.isInteger(currentGeneration) || (currentGeneration as number) < 1)
    throw new Error("The current Linux system has no generation metadata.");
  const candidates = (await listBootGenerations(v, expected.mode))
    .filter((generation) => generation < (currentGeneration as number))
    .sort((a, b) => b - a);
  for (const generation of candidates) {
    try {
      return await selectBootGeneration(generation, expected, v);
    } catch (error) {
      // Skip incomplete or incompatible retained artifacts and try the next one.
      if (!(error instanceof BootGenerationValidationError)) throw error;
    }
  }
  throw new Error("No earlier compatible Linux generation is available.");
}
