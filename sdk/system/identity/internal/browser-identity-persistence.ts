// Original IndexedDB stores and transaction semantics, owned by browser bootstrap.
import type { IdentityRecord } from "./identity-storage.ts";
import type { NetFsIdentity } from "../../neighbors/identity.ts";
import type { IdentityPersistence } from "./identity-persistence.ts";

export function createBrowserIdentityPersistence(): IdentityPersistence & { dispose(): void } {
  let identityDb: Promise<IDBDatabase> | null = null;
  let neighborDb: Promise<IDBDatabase> | null = null;
  let disposed = false;
  function openIdentity(): Promise<IDBDatabase> {
    if (disposed) throw new Error("Identity persistence is disposed");
    if (identityDb) return identityDb;
    identityDb = new Promise((resolve, reject) => {
      const req = indexedDB.open("yore-identity", 2);
      req.onupgradeneeded = () => {
        const db = req.result;
        // Original schema cutover: reject the retired Ed25519/X25519 identity.
        if (db.objectStoreNames.contains("identity")) db.deleteObjectStore("identity");
        db.createObjectStore("identity");
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return identityDb;
  }
  function openNeighbors(): Promise<IDBDatabase> {
    if (disposed) throw new Error("Identity persistence is disposed");
    if (neighborDb) return neighborDb;
    neighborDb = new Promise((resolve, reject) => {
      const req = indexedDB.open("yore-netfs", 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("identity")) db.createObjectStore("identity");
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error("IDB open failed"));
    });
    return neighborDb;
  }
  function reqP<T>(req: IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  function assertLive(): void {
    if (disposed) throw new Error("Identity persistence is disposed");
  }
  return {
    async getIdentity() {
      const db = await openIdentity();
      assertLive();
      return (
        (await reqP<IdentityRecord | undefined>(
          db.transaction("identity").objectStore("identity").get("me"),
        )) ?? null
      );
    },
    async setIdentity(record) {
      const db = await openIdentity();
      assertLive();
      return reqP(
        db.transaction("identity", "readwrite").objectStore("identity").put(record, "me"),
      );
    },
    async readNeighborIdentity() {
      const db = await openNeighbors();
      assertLive();
      return new Promise<NetFsIdentity | null>((resolve, reject) => {
        const transaction = db.transaction("identity", "readonly");
        const request = transaction.objectStore("identity").get("me");
        request.onsuccess = () => resolve(request.result || null);
        request.onerror = () => reject(request.error);
      });
    },
    async writeNeighborIdentity(record) {
      const db = await openNeighbors();
      assertLive();
      return new Promise<void>((resolve, reject) => {
        const transaction = db.transaction("identity", "readwrite");
        transaction.objectStore("identity").put(record, "me");
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
      });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const pending of [identityDb, neighborDb])
        void pending?.then(
          (db) => db.close(),
          () => {},
        );
    },
  };
}
