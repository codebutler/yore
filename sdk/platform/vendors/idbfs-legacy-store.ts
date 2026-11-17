import { requiredValue as checkedInvariant } from "../required-value.ts";
// Emscripten's IDBFS keeps a mount's files in the page's IndexedDB: one
// database named after the mount point, store "FILE_DATA", one record per
// path. Engines that ran on the page (ClassiCube's worlds, Retro's battery
// saves) now keep those files as desktop files; this reads an old store once
// so a browser that played before keeps them. Hosts without IndexedDB
// (native) have nothing to import.

/** One file the old store held, by the engine's own path. */
export interface IdbfsLegacyFile {
  readonly key: string;
  readonly contents: Uint8Array;
}

export async function readIdbfsLegacyStore(database: string): Promise<IdbfsLegacyFile[]> {
  const idb = (globalThis as { indexedDB?: IDBFactory }).indexedDB;
  if (!idb?.databases) return [];
  const names = (await idb.databases()).map((db) => db.name);
  if (!names.includes(database)) return [];
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = idb.open(database);
    request.onsuccess = () => {
      resolve(request.result);
    };
    request.onerror = () => {
      // Preserve the native IndexedDB failure, including its nullable error value.
      // oxlint-disable-next-line typescript/prefer-promise-reject-errors
      reject(request.error);
    };
  });
  try {
    if (!db.objectStoreNames.contains("FILE_DATA")) return [];
    const store = db.transaction("FILE_DATA", "readonly").objectStore("FILE_DATA");
    const [keys, values] = await Promise.all(
      [store.getAllKeys(), store.getAll()].map(
        (request) =>
          new Promise<unknown[]>((resolve, reject) => {
            request.onsuccess = () => {
              resolve(request.result as unknown[]);
            };
            request.onerror = () => {
              // Preserve the native IndexedDB failure, including its nullable error value.
              // oxlint-disable-next-line typescript/prefer-promise-reject-errors
              reject(request.error);
            };
          }),
      ),
    );
    const files: IdbfsLegacyFile[] = [];
    checkedInvariant(keys, "required keys").forEach((key, at) => {
      const contents = (
        checkedInvariant(values, "required values")[at] as { contents?: unknown } | undefined
      )?.contents;
      if (typeof key === "string" && contents instanceof Uint8Array) files.push({ key, contents });
    });
    return files;
  } finally {
    db.close();
  }
}
