import type { StorageHost } from "./storage-host.ts";

/** Browser implementation of the unchanged storage capability. */
export const browserStorage: StorageHost = {
  // Resolve lazily: private-mode access can throw, and public storage helpers
  // retain their existing unavailable/failure results in that case.
  get local() {
    return localStorage;
  },
  get session() {
    return sessionStorage;
  },
  onLocalChange(listener) {
    const handler = (event: StorageEvent) => listener(event.key);
    window.addEventListener("storage", handler);
    return () => window.removeEventListener("storage", handler);
  },
  async resetDatabases() {
    if (typeof indexedDB.databases !== "function")
      throw new Error("This browser cannot enumerate databases for factory reset");
    const databases = await indexedDB.databases();
    await Promise.all(
      databases.map((database) => {
        if (!database.name) return Promise.resolve();
        return new Promise<void>((resolve, reject) => {
          const request = indexedDB.deleteDatabase(database.name!);
          request.onsuccess = () => resolve();
          request.onerror = () =>
            reject(request.error ?? new Error(`Cannot erase ${database.name}`));
          request.onblocked = () =>
            reject(new Error(`Cannot erase ${database.name}: close other Yore tabs and try again`));
        });
      }),
    );
  },
};
