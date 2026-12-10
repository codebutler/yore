// Sandboxed page-script storage. The shared service owns KV and its bounded
// recovery history; the host supplies an atomic durable transaction.
import {
  serviceStorageHost,
  type ServiceStorageTransaction,
} from "../../platform/service-storage-host.ts";
import { emit as busEmit } from "../bus.ts";
import { webStorageWorkerTransport } from "./internal/transport.ts";

const STORE = "kv";
const VERSIONS_STORE = "kv-versions";
const KV_VERSIONS_MAX = 5;

export const TOPIC_KV_CHANGED = "yore.netweb.kv.changed";

function sameValue(a: unknown, b: unknown) {
  if (a === b) return true;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

interface KvVersion {
  ts: number;
  value: unknown;
}

async function captureVersion(tx: ServiceStorageTransaction, key: string, prior: unknown) {
  if (prior === null || prior === undefined) return;
  const list = ((await tx.get(VERSIONS_STORE, key)) as KvVersion[] | null) || [];
  const next = [{ ts: Date.now(), value: prior }, ...list].slice(0, KV_VERSIONS_MAX);
  await tx.put(VERSIONS_STORE, key, next);
}

export async function kvGet(key: string) {
  const remote = webStorageWorkerTransport();
  if (remote) return remote.kvGet(key);
  return serviceStorageHost().transaction("web", [STORE], "readonly", (tx) => tx.get(STORE, key));
}

export async function kvSet(key: string, value: unknown) {
  const remote = webStorageWorkerTransport();
  if (remote) return remote.kvSet(key, value);
  const k = key;
  await serviceStorageHost().transaction(
    "web",
    [STORE, VERSIONS_STORE],
    "readwrite",
    async (tx) => {
      const prior = await tx.get(STORE, k);
      if (prior !== null && !sameValue(prior, value)) await captureVersion(tx, k, prior);
      await tx.put(STORE, k, value);
    },
  );
  busEmit(TOPIC_KV_CHANGED, { key: k });
}

export async function kvDelete(key: string) {
  const remote = webStorageWorkerTransport();
  if (remote) return remote.kvDelete(key);
  const k = key;
  await serviceStorageHost().transaction(
    "web",
    [STORE, VERSIONS_STORE],
    "readwrite",
    async (tx) => {
      await captureVersion(tx, k, await tx.get(STORE, k));
      await tx.delete(STORE, k);
    },
  );
  busEmit(TOPIC_KV_CHANGED, { key: k });
}

export async function kvClear() {
  const remote = webStorageWorkerTransport();
  if (remote) return remote.kvClear();
  await serviceStorageHost().transaction(
    "web",
    [STORE, VERSIONS_STORE],
    "readwrite",
    async (tx) => {
      for (const [key, value] of await tx.entries(STORE)) await captureVersion(tx, key, value);
      await tx.clear(STORE);
    },
  );
  busEmit(TOPIC_KV_CHANGED, null);
}

/** Plain snapshot for page-script Store reads. */
export async function kvSnapshot() {
  const remote = webStorageWorkerTransport();
  if (remote) return remote.kvSnapshot();
  const entries = await serviceStorageHost().transaction("web", [STORE], "readonly", (tx) =>
    tx.entries(STORE),
  );
  const out: Record<string, unknown> = {};
  for (const [key, value] of entries) out[key] = value;
  return out;
}

export async function kvVersions(key: string): Promise<KvVersion[]> {
  const remote = webStorageWorkerTransport();
  if (remote) return remote.kvVersions(key);
  return serviceStorageHost().transaction(
    "web",
    [VERSIONS_STORE],
    "readonly",
    async (tx) => ((await tx.get(VERSIONS_STORE, key)) as KvVersion[] | null) || [],
  );
}

export async function kvVersionedKeys() {
  const remote = webStorageWorkerTransport();
  if (remote) return remote.kvVersionedKeys();
  const entries = await serviceStorageHost().transaction(
    "web",
    [VERSIONS_STORE],
    "readonly",
    (tx) => tx.entries(VERSIONS_STORE),
  );
  return entries.map(([key]) => key);
}

/** Restore itself captures the current value, so it remains undoable. */
export async function kvRestore(key: string, value: unknown) {
  const remote = webStorageWorkerTransport();
  if (remote) return remote.kvRestore(key, value);
  return kvSet(key, value);
}

export async function kvDeleteVersions(key: string) {
  const remote = webStorageWorkerTransport();
  if (remote) return remote.kvDeleteVersions(key);
  await serviceStorageHost().transaction("web", [VERSIONS_STORE], "readwrite", async (tx) => {
    await tx.delete(VERSIONS_STORE, key);
  });
}
