// ClassiCube used to keep its worlds and options in the page's IndexedDB
// ("/classicube", store "FILE_DATA", one record per path). The worker session
// keeps them as desktop files instead; this reads the old store once so a
// browser that played before keeps its worlds. Hosts without IndexedDB
// (native) have nothing to import.

/** One file the old store held, by ClassiCube's own path. */
export interface ClassicubeLegacyFile {
  readonly key: string;
  readonly contents: Uint8Array;
}

export async function readClassicubeLegacyStore(): Promise<ClassicubeLegacyFile[]> {
  const idb = (globalThis as { indexedDB?: IDBFactory }).indexedDB;
  if (!idb?.databases) return [];
  const names = (await idb.databases()).map((db) => db.name);
  if (!names.includes("/classicube")) return [];
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = idb.open("/classicube");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    if (!db.objectStoreNames.contains("FILE_DATA")) return [];
    const store = db.transaction("FILE_DATA", "readonly").objectStore("FILE_DATA");
    const [keys, values] = await Promise.all(
      [store.getAllKeys(), store.getAll()].map(
        (request) =>
          new Promise<unknown[]>((resolve, reject) => {
            request.onsuccess = () => resolve(request.result as unknown[]);
            request.onerror = () => reject(request.error);
          }),
      ),
    );
    const files: ClassicubeLegacyFile[] = [];
    keys!.forEach((key, at) => {
      const contents = (values![at] as { contents?: unknown } | undefined)?.contents;
      if (typeof key === "string" && contents instanceof Uint8Array) files.push({ key, contents });
    });
    return files;
  } finally {
    db.close();
  }
}
