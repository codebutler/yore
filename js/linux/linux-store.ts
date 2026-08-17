// linux-store.ts — host-side state for installed NixOS persistence (#177).
//
// Layout under /Home/Library/Linux/:
//   state.json                         { installed, generation, kernelAbi, … }
//   disks/vdb                          CBHD sparse dirty overlay (512-byte sectors)
//   boot/current/manifest.json          pointer/commit marker for next boot
//   boot/generation-N/{vmlinux,initramfs,manifest} retained recovery generations
//   boot/selected.json                 generation selected for the next boot
//   home/                              optional offline user-data peek
//
// Mirrors the Machines product contract (save/load/delete overlay + Reset) for
// the single Linux state disk. VFS is injectable for bun tests.

import {
  applyDiskOverlayStream,
  applyDiskOverlayBlobStreamInPlace,
  inspectDiskOverlayBlobStream,
  TINYEMU_BLOCK_SIZE,
} from "../apps/machines/disk-overlay.ts";

export const LINUX_ROOT = "/Home/Library/Linux";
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
  /** Memory model of the kernel/initramfs currently mirrored under boot/current. */
  bootMode?: "mmu" | "nommu";
  /** Host bootloader generation currently pointed at by boot/current. */
  generation?: number;
  kernelAbi?: number;
  systemPath?: string;
  diskBytes: number;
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
};

export function linuxStatePath(): string {
  return `${LINUX_ROOT}/state.json`;
}
export function linuxDiskPath(): string {
  return `${LINUX_ROOT}/disks/vdb`;
}
export function linuxBootDir(): string {
  return `${LINUX_ROOT}/boot`;
}
export function linuxBootCurrentDir(): string {
  return `${LINUX_ROOT}/boot/current`;
}
export function linuxBootSelectedPath(): string {
  return `${LINUX_ROOT}/boot/selected.json`;
}
export function linuxHomeDir(): string {
  return `${LINUX_ROOT}/home`;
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
    cachedDefaultVfs = (await import("../vfs/index.ts")) as unknown as LinuxStoreVfs;
  }
  return cachedDefaultVfs;
}

export async function ensureLinuxTree(v?: LinuxStoreVfs): Promise<void> {
  const vfs = await vfsOf(v);
  await mkdirp(vfs, `${LINUX_ROOT}/disks`);
  await mkdirp(vfs, `${LINUX_ROOT}/boot`);
  await mkdirp(vfs, `${LINUX_ROOT}/home`);
}

export async function loadLinuxState(v?: LinuxStoreVfs): Promise<LinuxState | null> {
  const vfs = await vfsOf(v);
  const path = linuxStatePath();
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

export async function saveLinuxState(state: LinuxState, v?: LinuxStoreVfs): Promise<void> {
  const vfs = await vfsOf(v);
  await ensureLinuxTree(vfs);
  const body = JSON.stringify({ ...state, updatedAt: new Date().toISOString() }, null, 2);
  await vfs.write(linuxStatePath(), {
    type: "file",
    body,
    mime: "application/json",
    size: body.length,
    origName: "state.json",
    versioning: false,
  });
}

export async function saveStateDiskOverlay(blob: Blob, v?: LinuxStoreVfs): Promise<void> {
  const vfs = await vfsOf(v);
  await ensureLinuxTree(vfs);
  if (!blob || blob.size === 0) {
    await deleteStateDiskOverlay(vfs);
    return;
  }
  await vfs.write(linuxDiskPath(), {
    type: "file",
    blob,
    mime: "application/octet-stream",
    size: blob.size,
    origName: "vdb",
    versioning: false,
  });
}

/** Append one incremental CBHD save to the durable state-disk journal.
 * Empty saves are ignored. Concatenated CBHD frames are replayed in order at
 * boot, so later writes win without rewriting all previously dirty sectors. */
export async function appendStateDiskOverlay(blob: Blob, v?: LinuxStoreVfs): Promise<boolean> {
  const vfs = await vfsOf(v);
  if ((await inspectDiskOverlayBlobStream(blob, STATE_SECTOR)).blocks === 0) return false;
  await ensureLinuxTree(vfs);
  const writer = await vfs.openWrite(linuxDiskPath(), {
    append: true,
    mime: "application/octet-stream",
    versioning: false,
  });
  try {
    await writer.write(blob);
  } finally {
    await writer.close();
  }
  return true;
}

export async function loadStateDiskOverlay(v?: LinuxStoreVfs): Promise<Blob | undefined> {
  const vfs = await vfsOf(v);
  const path = linuxDiskPath();
  const st = await vfs.stat(path);
  if (!st || st.type === "folder") return undefined;
  if (typeof st.size === "number" && st.size === 0) return undefined;
  try {
    const blob = await vfs.readBlob(path);
    return blob.size > 0 ? blob : undefined;
  } catch {
    return undefined;
  }
}

export async function deleteStateDiskOverlay(v?: LinuxStoreVfs): Promise<void> {
  const vfs = await vfsOf(v);
  const path = linuxDiskPath();
  if (await vfs.stat(path)) await vfs.remove(path);
}

/**
 * Build the in-memory state-disk image for boot: zero-filled capacity with
 * any saved CBHD dirties applied.
 */
export async function materializeStateDiskImage(
  diskBytes: number = DEFAULT_STATE_DISK_BYTES,
  v?: LinuxStoreVfs,
): Promise<Uint8Array> {
  const bytes = Math.floor(diskBytes / STATE_SECTOR) * STATE_SECTOR;
  // SharedArrayBuffer so kernel-host can hand the same bytes to every worker
  // without a second multi-hundred-MB / GiB copy.
  const sab = new SharedArrayBuffer(bytes);
  const image = new Uint8Array(sab);
  const overlay = await loadStateDiskOverlay(v);
  if (!overlay) return image;
  await applyDiskOverlayBlobStreamInPlace(image, overlay, STATE_SECTOR);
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
  await deleteStateDiskOverlay(vfs);
  const statePath = linuxStatePath();
  if (await vfs.stat(statePath)) await vfs.remove(statePath);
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

export type BootMirror = {
  vmlinux: ArrayBuffer;
  initramfs: ArrayBuffer;
  manifest: BootMirrorManifest | null;
};

async function loadBootMirrorDir(dir: string, v?: LinuxStoreVfs): Promise<BootMirror | null> {
  const vfs = await vfsOf(v);
  let manifest: BootMirrorManifest | null = null;
  try {
    manifest = JSON.parse(await (await vfs.readBlob(`${dir}/manifest.json`)).text());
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

  if (dir !== linuxBootCurrentDir()) return null;
  const generation = Math.floor(manifest?.generation ?? 0);
  if (!Number.isFinite(generation) || generation < 1) return null;
  const retained = await loadBootMirrorDir(`${linuxBootDir()}/generation-${generation}`, vfs);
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

export function loadBootMirror(v?: LinuxStoreVfs): Promise<BootMirror | null> {
  return loadBootMirrorDir(linuxBootCurrentDir(), v);
}

export function loadBootGeneration(
  generation: number,
  v?: LinuxStoreVfs,
): Promise<BootMirror | null> {
  const gen = Math.floor(generation);
  if (!Number.isFinite(gen) || gen < 1) return Promise.resolve(null);
  return loadBootMirrorDir(`${linuxBootDir()}/generation-${gen}`, v);
}

export async function listBootGenerations(v?: LinuxStoreVfs): Promise<number[]> {
  const vfs = await vfsOf(v);
  let entries: Array<{ path?: string; name?: string }>;
  try {
    entries = await vfs.list(linuxBootDir());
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
 * into boot/generation-N/ and updates boot/current/ for the next cold boot.
 */
export async function writeBootMirror(
  opts: {
    generation: number;
    vmlinux: Blob | ArrayBuffer | Uint8Array;
    initramfs: Blob | ArrayBuffer | Uint8Array;
    manifest: BootMirrorManifest;
  },
  v?: LinuxStoreVfs,
): Promise<void> {
  const vfs = await vfsOf(v);
  const gen = Math.floor(opts.generation);
  if (!Number.isFinite(gen) || gen < 1) throw new Error("boot mirror: invalid generation");
  const genDir = `${linuxBootDir()}/generation-${gen}`;
  await mkdirp(vfs, genDir);
  await mkdirp(vfs, linuxBootCurrentDir());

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
  const cur = linuxBootCurrentDir();
  for (const name of ["vmlinux.wasm", "initramfs.cpio.gz"]) {
    const path = `${cur}/${name}`;
    if (await vfs.stat(path)) await vfs.remove(path);
  }
  await writeText(cur, "manifest.json", manifestBody);

  const prev = (await loadLinuxState(vfs)) || {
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
  );
}

export async function writeBootSelection(
  manifest: BootMirrorManifest | null,
  v?: LinuxStoreVfs,
): Promise<void> {
  const vfs = await vfsOf(v);
  const path = linuxBootSelectedPath();
  if (!manifest) {
    if (await vfs.stat(path)) await vfs.remove(path);
    return;
  }
  await ensureLinuxTree(vfs);
  const body = JSON.stringify(manifest, null, 2);
  await vfs.write(path, {
    type: "file",
    body,
    mime: "application/json",
    size: body.length,
    origName: "selected.json",
    versioning: false,
  });
}

class BootGenerationValidationError extends Error {}

function assertBootGeneration(
  generation: number,
  mirror: BootMirror | null,
  expected: { mode: "mmu" | "nommu"; kernelAbi: number },
): asserts mirror is BootMirror & { manifest: BootMirrorManifest & { generation: number } } {
  if (!mirror?.manifest)
    throw new BootGenerationValidationError(`Linux generation ${generation} is incomplete.`);
  if (mirror.manifest.generation !== generation)
    throw new BootGenerationValidationError(
      `Linux generation ${generation} has a mismatched manifest.`,
    );
  if (mirror.manifest.mode !== expected.mode)
    throw new BootGenerationValidationError(
      `Linux generation ${generation} uses a different memory mode.`,
    );
  if (mirror.manifest.kernelAbi !== expected.kernelAbi)
    throw new BootGenerationValidationError(
      `Linux generation ${generation} requires a different engine ABI.`,
    );
  if (
    typeof mirror.manifest.system !== "string" ||
    !mirror.manifest.system.startsWith("/nix/store/")
  )
    throw new BootGenerationValidationError(
      `Linux generation ${generation} has an invalid system path.`,
    );
}

/** Select a retained generation for boot and synchronize boot/current + state. */
export async function selectBootGeneration(
  generation: number,
  expected: { mode: "mmu" | "nommu"; kernelAbi: number },
  v?: LinuxStoreVfs,
): Promise<BootMirrorManifest & { generation: number }> {
  const vfs = await vfsOf(v);
  const mirror = await loadBootGeneration(generation, vfs);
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
  await writeBootSelection(mirror.manifest, vfs);
  return mirror.manifest;
}

/** Select the newest retained generation older than boot/current. */
export async function rollbackBootGeneration(
  expected: { mode: "mmu" | "nommu"; kernelAbi: number },
  v?: LinuxStoreVfs,
): Promise<BootMirrorManifest & { generation: number }> {
  const current = await loadBootMirror(v);
  const currentGeneration = current?.manifest?.generation;
  if (!Number.isInteger(currentGeneration) || (currentGeneration as number) < 1)
    throw new Error("The current Linux system has no generation metadata.");
  const candidates = (await listBootGenerations(v))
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
