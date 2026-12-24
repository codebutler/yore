// Original IndexedDB stores and transaction semantics, owned by browser bootstrap.
import type { IdentityRecord } from "./identity-storage.ts";
import type { NetFsIdentity } from "../../neighbors/identity.ts";
import type { IdentityPersistence } from "./identity-persistence.ts";

export function createBrowserIdentityPersistence(): IdentityPersistence & {
  dispose(): Promise<void>;
} {
  let identityDb: Promise<IDBDatabase> | null = null;
  let neighborDb: Promise<IDBDatabase> | null = null;
  let disposed = false;
  let disposal: Promise<void> | null = null;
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
      req.onsuccess = () => {
        resolve(req.result);
      };
      req.onerror = () => {
        // Preserve the native IndexedDB failure, including its nullable error value.
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors
        reject(req.error);
      };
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
      req.onsuccess = () => {
        resolve(req.result);
      };
      req.onerror = () => {
        reject(req.error || new Error("IDB open failed"));
      };
    });
    return neighborDb;
  }
  function reqP<T>(req: IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      req.onsuccess = () => {
        resolve(req.result);
      };
      req.onerror = () => {
        // Preserve the native IndexedDB failure, including its nullable error value.
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors
        reject(req.error);
      };
    });
  }
  function assertLive(): void {
    if (disposed) throw new Error("Identity persistence is disposed");
  }
  return {
    async getIdentity() {
      const db = await openIdentity();
      assertLive();
      // This store has one schema-owned key, written by setIdentity below.
      // identity-storage.ts still rejects stale key material after this read;
      // do not discard a valid private key because optional profile data aged.
      const request = db.transaction("identity").objectStore("identity").get("me") as IDBRequest<
        IdentityRecord | undefined
      >;
      return (await reqP(request)) ?? null;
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
        // neighbors/identity.ts owns legacy defaults and pubkey migration.
        // The IDB DOM signature erases this schema-owned key's result type.
        const request = transaction.objectStore("identity").get("me") as IDBRequest<
          NetFsIdentity | undefined
        >;
        request.onsuccess = () => {
          resolve(request.result || null);
        };
        request.onerror = () => {
          // Preserve the native IndexedDB failure, including its nullable error value.
          // oxlint-disable-next-line typescript/prefer-promise-reject-errors
          reject(request.error);
        };
      });
    },
    async writeNeighborIdentity(record) {
      const db = await openNeighbors();
      assertLive();
      return new Promise<void>((resolve, reject) => {
        const transaction = db.transaction("identity", "readwrite");
        transaction.objectStore("identity").put(record, "me");
        transaction.oncomplete = () => {
          resolve();
        };
        transaction.onerror = () => {
          // Preserve the native IndexedDB failure, including its nullable error value.
          // oxlint-disable-next-line typescript/prefer-promise-reject-errors
          reject(transaction.error);
        };
      });
    },
    async updateNeighborIdentity(change) {
      const db = await openNeighbors();
      assertLive();
      return new Promise<NetFsIdentity>((resolve, reject) => {
        const transaction = db.transaction("identity", "readwrite");
        const store = transaction.objectStore("identity");
        const request = store.get("me") as IDBRequest<NetFsIdentity | undefined>;
        request.onsuccess = () => {
          try {
            const next = change(request.result ?? null);
            store.put(next, "me");
            transaction.oncomplete = () => {
              resolve(next);
            };
          } catch (error) {
            reject(error instanceof Error ? error : new Error(String(error)));
            transaction.abort();
          }
        };
        transaction.onabort = () => {
          // Preserve the native IndexedDB failure, including its nullable error value.
          // oxlint-disable-next-line typescript/prefer-promise-reject-errors
          reject(transaction.error);
        };
      });
    },
    dispose() {
      if (disposal) return disposal;
      disposed = true;
      disposal = Promise.resolve().then(async () => {
        const results = await Promise.allSettled(
          [identityDb, neighborDb].map(async (pending) => (await pending)?.close()),
        );
        const failures = results.flatMap((result) => {
          if (result.status !== "rejected") return [];
          const reason: unknown = result.reason;
          return [reason];
        });
        if (failures.length === 1) throw failures[0];
        if (failures.length)
          throw new AggregateError(failures, "Identity persistence cleanup failed");
      });
      return disposal;
    },
  };
}
