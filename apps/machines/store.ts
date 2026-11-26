// store.ts — persistence for Machines. Pure record helpers (bun-tested)
// + a VFS-backed library under /Home/Library/machines/vms/<id>/:
//   vm.json       — VmRecord metadata
//   snapshot      — opaque save-state Blob (RAM/device; whole-file replace)
//   disks/hda     — sparse dirty-block overlay (CBHD; VirtualBox-style COW)
//   nvram         — opaque non-volatile settings memory (a Mac's PRAM)
//
// Formerly IndexedDB `yore-machines` (vms + snapshots). Phase 2 of the VFS
// storage plan: bytes and metadata live in the filesystem so Filer can see
// / trash them, matching base images in image-store.ts. On first use we
// deleteDatabase("yore-machines") — no cross-version migrate (toy posture).
// Persistent disks (phase 5): base images stay pristine under
// /Home/Library/machines/<imageId>/; per-VM dirties live in disks/hda.
// The manager flushes that overlay on a timer, on Power Off, and on pagehide.

import { machinesDir } from "./image-store.ts";
import type * as VfsModule from "../../sdk/system/files.ts";

export interface VmRecord {
  id: string;
  name: string;
  backendId: string;
  profileId: string;
  createdAt: number;
  lastBootedAt: number | null;
  /** Per-VM hardware config overrides (Settings dialog). Keys come from the
   *  backend's `settingsFields` declaration — the values are stored opaquely
   *  here and shallow-merged over the profile's backend-private `config` at
   *  boot (`mergeVmConfig`). Absent when the VM runs the profile defaults. */
  overrides?: Record<string, unknown>;
}

/** The VMs' folder; each VM's is `<vmsDir()>/<id>/`. */
export function vmsDir(): string {
  return `${machinesDir()}/vms`;
}
export const VM_JSON = "vm.json";
export const VM_SNAPSHOT = "snapshot";
export const VM_DISK_HDA = "disks/hda";
export const VM_NVRAM = "nvram";

// ── Pure display helpers (ported from the classic manager.js) ────────
const MB = 1024 * 1024;

/** Human-readable byte size ("512 MB" / "1.5 GB"). */
export function fmtMem(bytes: number | undefined): string {
  if (!bytes) return "—";
  if (bytes >= 1024 * MB) return `${(bytes / (1024 * MB)).toFixed(bytes % (1024 * MB) ? 1 : 0)} GB`;
  return `${String(Math.round(bytes / MB))} MB`;
}

/** Human-readable boot source from a v86 config blob. */
export function bootSource(config: {
  fda?: unknown;
  cdrom?: unknown;
  hda?: unknown;
  bzimage?: unknown;
  multiboot?: unknown;
  filesystem?: unknown;
  state?: unknown;
}): string {
  if (config.fda) return "Floppy";
  if (config.cdrom) return "CD/DVD-ROM";
  if (config.hda) return "Hard Disk";
  if (config.bzimage || config.multiboot) return "Kernel (direct)";
  if (config.filesystem) return "9p root filesystem";
  if (config.state) return "Saved state";
  return "—";
}

// ── Pure helpers (no vfs/indexedDB/crypto at module load) ────────────

/** Effective boot config: the profile's backend-private config with the VM's
 *  stored overrides shallow-merged on top. The manager never interprets the
 *  keys — they were declared by the backend's `settingsFields` and round-trip
 *  opaquely. Returns `config` itself when there's nothing to merge. */
export function mergeVmConfig(
  config: Record<string, unknown>,
  overrides?: Record<string, unknown> | null,
): Record<string, unknown> {
  if (!overrides || Object.keys(overrides).length === 0) return config;
  return { ...config, ...overrides };
}

/** Reduce the Settings dialog's picked values to the minimal overrides
 *  object: entries equal to the profile default are dropped (so a VM reset
 *  to stock stores nothing and silently tracks future catalog changes).
 *  Returns null when every value matches its default. */
export function normalizeOverrides(
  values: Record<string, unknown>,
  defaults: Record<string, unknown>,
): Record<string, unknown> | null {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(values)) {
    if (v !== undefined && v !== defaults[k]) out[k] = v;
  }
  return Object.keys(out).length ? out : null;
}

export function dedupeName(base: string, taken: string[]): string {
  if (!taken.includes(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base} ${String(n)}`;
    if (!taken.includes(candidate)) return candidate;
  }
}

export function makeVmRecord(
  opts: { name: string; backendId: string; profileId: string },
  now: number,
  genId: () => string = () => crypto.randomUUID(),
): VmRecord {
  return {
    id: genId(),
    name: opts.name,
    backendId: opts.backendId,
    profileId: opts.profileId,
    createdAt: now,
    lastBootedAt: null,
  };
}

/** Folder path for a VM id (filesystem-safe UUIDs / ids as-is). */
export function vmDir(id: string): string {
  return `${vmsDir()}/${id}`;
}

export function vmJsonPath(id: string): string {
  return `${vmDir(id)}/${VM_JSON}`;
}

export function vmSnapshotPath(id: string): string {
  return `${vmDir(id)}/${VM_SNAPSHOT}`;
}

export function vmDiskPath(id: string, name: "hda" = "hda"): string {
  return `${vmDir(id)}/disks/${name}`;
}

/** The guest's non-volatile memory (a classic Mac's parameter RAM). */
export function vmNvramPath(id: string): string {
  return `${vmDir(id)}/${VM_NVRAM}`;
}

/** True when a parsed object looks like a VmRecord. */
export function isVmRecord(v: unknown): v is VmRecord {
  if (!v || typeof v !== "object") return false;
  const r = v as Record<string, unknown>;
  return (
    typeof r.id === "string" &&
    typeof r.name === "string" &&
    typeof r.backendId === "string" &&
    typeof r.profileId === "string" &&
    typeof r.createdAt === "number" &&
    (r.lastBootedAt === null || typeof r.lastBootedAt === "number")
  );
}

// ── VFS-backed store ─────────────────────────────────────────────────

type Vfs = typeof VfsModule;
const vfs = (): Promise<Vfs> => import("../../sdk/system/files.ts");

const LEGACY_DB = "yore-machines";
let legacyWipe: Promise<void> | null = null;

/** One-shot drop of the pre-VFS IndexedDB. No migrate — toy posture (L9). */
function wipeLegacyIdb(): Promise<void> {
  if (legacyWipe) return legacyWipe;
  legacyWipe = (async () => {
    try {
      if (typeof indexedDB === "undefined") return;
      await new Promise<void>((resolve) => {
        const req = indexedDB.deleteDatabase(LEGACY_DB);
        req.onsuccess = () => {
          resolve();
        };
        req.onerror = () => {
          resolve();
        };
        req.onblocked = () => {
          resolve();
        };
      });
    } catch {
      /* ignore */
    }
  })();
  return legacyWipe;
}

async function mkdirp(v: Vfs, dir: string): Promise<void> {
  const parts = dir.split("/").filter(Boolean);
  let cur = "";
  for (const p of parts) {
    cur += "/" + p;
    if (!(await v.stat(cur))) await v.mkdir(cur);
  }
}

async function readVmJson(v: Vfs, id: string): Promise<VmRecord | null> {
  const path = vmJsonPath(id);
  if (!(await v.stat(path))) return null;
  try {
    const text = await (await v.readBlob(path)).text();
    const parsed: unknown = JSON.parse(text);
    if (!isVmRecord(parsed) || parsed.id !== id) return null;
    return parsed;
  } catch {
    return null;
  }
}

async function writeVmJson(v: Vfs, rec: VmRecord): Promise<void> {
  await mkdirp(v, vmDir(rec.id));
  const blob = new Blob([JSON.stringify(rec, null, 2)], { type: "application/json" });
  await v.write(vmJsonPath(rec.id), {
    type: "file",
    blob,
    mime: "application/json",
    size: blob.size,
    origName: VM_JSON,
    versioning: false,
  });
}

export async function listVms(): Promise<VmRecord[]> {
  await wipeLegacyIdb();
  const v = await vfs();
  if (!(await v.stat(vmsDir()))) return [];
  const entries = await v.list(vmsDir()).catch(() => []);
  const out: VmRecord[] = [];
  for (const e of entries as { name: string; type?: string }[]) {
    if (e.type !== "folder") continue;
    const rec = await readVmJson(v, e.name);
    if (rec) out.push(rec);
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export async function createVm(opts: {
  name: string;
  backendId: string;
  profileId: string;
}): Promise<VmRecord> {
  await wipeLegacyIdb();
  const v = await vfs();
  const taken = (await listVms()).map((vm) => vm.name);
  const rec = makeVmRecord(
    { name: dedupeName(opts.name, taken), backendId: opts.backendId, profileId: opts.profileId },
    Date.now(),
  );
  await writeVmJson(v, rec);
  return rec;
}

export async function renameVm(id: string, name: string): Promise<void> {
  await wipeLegacyIdb();
  const v = await vfs();
  const rec = await readVmJson(v, id);
  if (!rec) return;
  await writeVmJson(v, { ...rec, name });
}

/** Persist the Settings dialog's result: a rename plus the normalized
 *  hardware overrides (null clears the field back to profile defaults). */
export async function updateVmSettings(
  id: string,
  patch: { name?: string; overrides: Record<string, unknown> | null },
): Promise<void> {
  await wipeLegacyIdb();
  const v = await vfs();
  const rec = await readVmJson(v, id);
  if (!rec) return;
  const next: VmRecord = { ...rec };
  if (patch.name !== undefined) next.name = patch.name;
  if (patch.overrides) next.overrides = patch.overrides;
  else delete next.overrides;
  await writeVmJson(v, next);
}

export async function markBooted(id: string, now: number): Promise<void> {
  await wipeLegacyIdb();
  const v = await vfs();
  const rec = await readVmJson(v, id);
  if (!rec) return;
  await writeVmJson(v, { ...rec, lastBootedAt: now });
}

export async function deleteVm(id: string): Promise<void> {
  await wipeLegacyIdb();
  const v = await vfs();
  const dir = vmDir(id);
  if (await v.stat(dir)) await v.moveToTrash(dir);
}

/**
 * Persist a full save-state Blob. Empty blobs (backends with no snapshot,
 * e.g. TinyEMU) clear any prior snapshot instead of storing a useless file.
 */
export async function saveSnapshot(vmId: string, blob: Blob | null | undefined): Promise<void> {
  await wipeLegacyIdb();
  const v = await vfs();
  if (!blob || blob.size === 0) {
    await deleteSnapshot(vmId);
    return;
  }
  await mkdirp(v, vmDir(vmId));
  await v.write(vmSnapshotPath(vmId), {
    type: "file",
    blob,
    mime: "application/octet-stream",
    size: blob.size,
    origName: VM_SNAPSHOT,
    versioning: false,
  });
}

export async function loadSnapshot(vmId: string): Promise<Blob | undefined> {
  await wipeLegacyIdb();
  const v = await vfs();
  const path = vmSnapshotPath(vmId);
  const st = await v.stat(path);
  if (!st || st.type === "folder") return undefined;
  if (typeof st.size === "number" && st.size === 0) return undefined;
  try {
    const blob = await v.readBlob(path);
    return blob.size > 0 ? blob : undefined;
  } catch {
    return undefined;
  }
}

export async function deleteSnapshot(vmId: string): Promise<void> {
  await wipeLegacyIdb();
  const v = await vfs();
  const path = vmSnapshotPath(vmId);
  if (await v.stat(path)) await v.remove(path);
}

/**
 * Persist a sparse hard-disk overlay (CBHD). Empty / missing blobs clear any
 * prior overlay — same posture as saveSnapshot for backends with no disk.
 */
export async function saveDiskOverlay(vmId: string, blob: Blob | null | undefined): Promise<void> {
  await wipeLegacyIdb();
  const v = await vfs();
  if (!blob || blob.size === 0) {
    await deleteDiskOverlay(vmId);
    return;
  }
  await mkdirp(v, `${vmDir(vmId)}/disks`);
  await v.write(vmDiskPath(vmId), {
    type: "file",
    blob,
    mime: "application/octet-stream",
    size: blob.size,
    origName: "hda",
    versioning: false,
  });
}

export async function loadDiskOverlay(vmId: string): Promise<Blob | undefined> {
  await wipeLegacyIdb();
  const v = await vfs();
  const path = vmDiskPath(vmId);
  const st = await v.stat(path);
  if (!st || st.type === "folder") return undefined;
  if (typeof st.size === "number" && st.size === 0) return undefined;
  try {
    const blob = await v.readBlob(path);
    return blob.size > 0 ? blob : undefined;
  } catch {
    return undefined;
  }
}

/** Persist the guest's NVRAM. Empty blobs leave a prior copy alone: a guest
 *  that has not written its NVRAM this session still has the last one. */
export async function saveNvram(vmId: string, blob: Blob): Promise<void> {
  if (blob.size === 0) return;
  await wipeLegacyIdb();
  const v = await vfs();
  await mkdirp(v, vmDir(vmId));
  await v.write(vmNvramPath(vmId), {
    type: "file",
    blob,
    mime: "application/octet-stream",
    size: blob.size,
    origName: VM_NVRAM,
    versioning: false,
  });
}

export async function loadNvram(vmId: string): Promise<Blob | undefined> {
  await wipeLegacyIdb();
  const v = await vfs();
  const path = vmNvramPath(vmId);
  const st = await v.stat(path);
  if (!st || st.type === "folder") return undefined;
  try {
    const blob = await v.readBlob(path);
    return blob.size > 0 ? blob : undefined;
  } catch {
    return undefined;
  }
}

export async function deleteNvram(vmId: string): Promise<void> {
  await wipeLegacyIdb();
  const v = await vfs();
  const path = vmNvramPath(vmId);
  if (await v.stat(path)) await v.remove(path);
}

export async function deleteDiskOverlay(vmId: string): Promise<void> {
  await wipeLegacyIdb();
  const v = await vfs();
  const path = vmDiskPath(vmId);
  if (await v.stat(path)) await v.remove(path);
}
