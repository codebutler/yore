// Call from a user gesture while Linux is stopped. The file picker is opened
// before IndexedDB work; one compressed disk chunk is streamed at a time.
import {
  exportDiskJournalTransfer,
  type DiskJournalChunk,
} from "../../sdk/system/files/internal/disk-journal-transfer.ts";

interface SaveHandle {
  createWritable(): Promise<{
    write(data: Uint8Array): Promise<void>;
    close(): Promise<void>;
    abort(): Promise<void>;
  }>;
}

type PickerHost = typeof globalThis & {
  showSaveFilePicker?: (options: {
    suggestedName: string;
    types: { description: string; accept: Record<string, string[]> }[];
  }) => Promise<SaveHandle>;
};

function existingDatabase(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name);
    request.onupgradeneeded = () => request.transaction?.abort();
    request.onsuccess = () => {
      resolve(request.result);
    };
    request.onerror = () => {
      reject(request.error || new Error("Linux disk database is unavailable"));
    };
  });
}

function read<T>(db: IDBDatabase, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction("chunks", "readonly");
    const request = run(tx.objectStore("chunks"));
    tx.oncomplete = () => {
      resolve(request.result);
    };
    tx.onabort = () => {
      reject(tx.error || new Error("Linux disk read aborted"));
    };
    tx.onerror = () => {
      reject(tx.error || new Error("Linux disk read failed"));
    };
  });
}

async function* chunks(): AsyncGenerator<DiskJournalChunk> {
  if (typeof indexedDB.databases !== "function")
    throw new Error("This browser cannot enumerate Linux disk databases");
  const databaseNames = (await indexedDB.databases()).map((entry) => entry.name);
  if (databaseNames.some((name) => typeof name !== "string" || !name))
    throw new Error("An IndexedDB owner has no name; Linux disk export is incomplete");
  const names = databaseNames
    .filter(
      (name): name is string => typeof name === "string" && name.startsWith("yore-linux-disk-"),
    )
    .sort();
  for (const name of names) {
    const mode = name.slice("yore-linux-disk-".length);
    if (mode !== "mmu" && mode !== "nommu") throw new Error("Unknown Linux disk mode: " + mode);
    const db = await existingDatabase(name);
    try {
      if (!db.objectStoreNames.contains("chunks"))
        throw new Error("Linux disk database has no chunks store: " + name);
      const keys = await read(db, (store) => store.getAllKeys());
      const paths = keys.filter((key): key is string => typeof key === "string");
      if (paths.length !== keys.length) throw new TypeError("Linux disk key is not a path");
      for (const key of paths.sort()) {
        const blob: unknown = await read(db, (store) => store.get(key));
        if (!(blob instanceof Blob)) throw new TypeError("Linux disk chunk changed during export");
        yield { mode, path: key, blob };
      }
    } finally {
      db.close();
    }
  }
}

export async function saveBrowserDiskJournalTransfer(): Promise<void> {
  const host = globalThis as PickerHost;
  if (!host.showSaveFilePicker)
    throw new Error("This browser cannot save a streamed Linux disk transfer");
  const handle = await host.showSaveFilePicker({
    suggestedName: "yore-linux-disk.ndjson",
    types: [
      { description: "Yore Linux disk journals", accept: { "application/x-ndjson": [".ndjson"] } },
    ],
  });
  const writer = await handle.createWritable();
  try {
    for await (const bytes of exportDiskJournalTransfer(chunks())) await writer.write(bytes);
    await writer.close();
  } catch (error) {
    try {
      await writer.abort();
    } catch {
      // Keep the original failure.
    }
    throw error;
  }
}
