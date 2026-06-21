// store.js — persistence for Machines. Pure record helpers (bun-tested)
// + an IndexedDB wrapper (cb-machines): `vms` holds metadata, `snapshots`
// holds each VM's saved machine state Blob. Mirrors js/apps/buzz/storage.js.

// ── Pure helpers (no indexedDB/crypto at module load) ────────────────
export function dedupeName(base, taken) {
  if (!taken.includes(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base} ${n}`;
    if (!taken.includes(candidate)) return candidate;
  }
}

export function makeVmRecord(
  { name, backendId, profileId },
  now,
  genId = () => crypto.randomUUID(),
) {
  return { id: genId(), name, backendId, profileId, createdAt: now, lastBootedAt: null };
}

// ── IndexedDB (cb-machines) ──────────────────────────────────────────
const DB_NAME = "cb-machines";
const DB_VERSION = 1;
let dbPromise = null;

function openDb() {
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

function tx(store, mode = "readonly") {
  return openDb().then((db) => db.transaction(store, mode).objectStore(store));
}
function reqP(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function listVms() {
  return reqP((await tx("vms")).getAll());
}
export async function createVm({ name, backendId, profileId }) {
  const taken = (await listVms()).map((v) => v.name);
  const rec = makeVmRecord({ name: dedupeName(name, taken), backendId, profileId }, Date.now());
  await reqP((await tx("vms", "readwrite")).put(rec));
  return rec;
}
export async function renameVm(id, name) {
  const store = await tx("vms", "readwrite");
  const rec = await reqP(store.get(id));
  if (!rec) return;
  await reqP(store.put({ ...rec, name }));
}
export async function markBooted(id, now) {
  const store = await tx("vms", "readwrite");
  const rec = await reqP(store.get(id));
  if (!rec) return;
  await reqP(store.put({ ...rec, lastBootedAt: now }));
}
export async function deleteVm(id) {
  await reqP((await tx("vms", "readwrite")).delete(id));
  await deleteSnapshot(id);
}
export async function saveSnapshot(vmId, blob) {
  await reqP((await tx("snapshots", "readwrite")).put(blob, vmId));
}
export async function loadSnapshot(vmId) {
  return reqP((await tx("snapshots")).get(vmId));
}
export async function deleteSnapshot(vmId) {
  await reqP((await tx("snapshots", "readwrite")).delete(vmId));
}
