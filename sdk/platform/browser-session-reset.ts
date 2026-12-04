import { TREE_OPFS_ROOT, TREE_SEED_MARKER } from "./browser-home-paths.ts";

/** Called after the desktop closes its storage handles on explicit factory reset. */
export async function resetBrowserProfileStorage(
  storage: Partial<Pick<StorageManager, "getDirectory">> | undefined,
): Promise<void> {
  if (typeof indexedDB.databases !== "function")
    throw new Error("This browser cannot enumerate databases for factory reset");
  const databases = await indexedDB.databases();
  if (storage?.getDirectory) {
    // If OPFS is temporarily refused, keep the databases that describe its bytes.
    const root = await storage.getDirectory();
    for (const name of [TREE_OPFS_ROOT, TREE_SEED_MARKER]) {
      try {
        await root.removeEntry(name, { recursive: name === TREE_OPFS_ROOT });
      } catch (error) {
        if (!(error instanceof DOMException && error.name === "NotFoundError")) throw error;
      }
    }
  }
  await Promise.all(
    databases.map((database) => {
      const name = database.name;
      if (!name) return Promise.resolve();
      return new Promise<void>((resolve, reject) => {
        const request = indexedDB.deleteDatabase(name);
        request.onsuccess = () => {
          resolve();
        };
        request.onerror = () => {
          reject(request.error ?? new Error(`Cannot erase ${String(database.name)}`));
        };
        request.onblocked = () => {
          reject(
            new Error(`Cannot erase ${String(database.name)}: close other Yore tabs and try again`),
          );
        };
      });
    }),
  );
}
