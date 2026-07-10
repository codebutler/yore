// store.ts — persistence for Machines. Pure record helpers (bun-tested)
// + an IndexedDB wrapper (cb-machines): `vms` holds metadata, `snapshots`
// holds each VM's saved machine state Blob. Direct .ts port of the classic
// store.js (unchanged logic/shape) — indexedDB is legal under the app
// no-DOM gate (tsconfig.nodom.json's webworker lib includes it), so no
// DOM-boundary split was needed here. Mirrors js/apps/buzz/storage.js.

export interface VmRecord {
  id: string;
  name: string;
  backendId: string;
  profileId: string;
  createdAt: number;
  lastBootedAt: number | null;
}

// ── Pure display helpers (ported from the classic manager.js) ────────
const MB = 1024 * 1024;

/** Human-readable byte size ("512 MB" / "1.5 GB"). */
export function fmtMem(bytes: number | undefined): string {
  if (!bytes) return "—";
  if (bytes >= 1024 * MB) return `${(bytes / (1024 * MB)).toFixed(bytes % (1024 * MB) ? 1 : 0)} GB`;
  return `${Math.round(bytes / MB)} MB`;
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

// ── Pure helpers (no indexedDB/crypto at module load) ────────────────
export function dedupeName(base: string, taken: string[]): string {
  if (!taken.includes(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base} ${n}`;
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

// ── IndexedDB (cb-machines) ──────────────────────────────────────────
const DB_NAME = "cb-machines";
const DB_VERSION = 1;
let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("vms")) db.createObjectStore("vms", { keyPath: "id" });
      if (!db.objectStoreNames.contains("snapshots")) db.createObjectStore("snapshots"); // key = vmId
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx(store: string, mode: IDBTransactionMode = "readonly"): Promise<IDBObjectStore> {
  return openDb().then((db) => db.transaction(store, mode).objectStore(store));
}
function reqP<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function listVms(): Promise<VmRecord[]> {
  return reqP((await tx("vms")).getAll());
}
export async function createVm(opts: {
  name: string;
  backendId: string;
  profileId: string;
}): Promise<VmRecord> {
  const taken = (await listVms()).map((v) => v.name);
  const rec = makeVmRecord(
    { name: dedupeName(opts.name, taken), backendId: opts.backendId, profileId: opts.profileId },
    Date.now(),
  );
  await reqP((await tx("vms", "readwrite")).put(rec));
  return rec;
}
export async function renameVm(id: string, name: string): Promise<void> {
  const store = await tx("vms", "readwrite");
  const rec = await reqP<VmRecord | undefined>(store.get(id));
  if (!rec) return;
  await reqP(store.put({ ...rec, name }));
}
export async function markBooted(id: string, now: number): Promise<void> {
  const store = await tx("vms", "readwrite");
  const rec = await reqP<VmRecord | undefined>(store.get(id));
  if (!rec) return;
  await reqP(store.put({ ...rec, lastBootedAt: now }));
}
export async function deleteVm(id: string): Promise<void> {
  await reqP((await tx("vms", "readwrite")).delete(id));
  await deleteSnapshot(id);
}
export async function saveSnapshot(vmId: string, blob: Blob): Promise<void> {
  await reqP((await tx("snapshots", "readwrite")).put(blob, vmId));
}
export async function loadSnapshot(vmId: string): Promise<Blob | undefined> {
  return reqP((await tx("snapshots")).get(vmId));
}
export async function deleteSnapshot(vmId: string): Promise<void> {
  await reqP((await tx("snapshots", "readwrite")).delete(vmId));
}
