type MaybePromise<T> = T | Promise<T>;
type Close = () => MaybePromise<void>;
type Bytes = Uint8Array<ArrayBuffer>;
interface BenchIO {
  seed(): Promise<void>;
  reopen(): Promise<void>;
  texts(): Promise<(string | null)[]>;
  writer(name: string): Promise<{ write(data: Bytes): MaybePromise<void>; close: Close }>;
  reader(name: string): Promise<{ read(at: number): MaybePromise<Bytes>; close: Close }>;
  randomWriter(): MaybePromise<{
    write(at: number, data: Bytes): MaybePromise<void>;
    close: Close;
  }>;
}
interface SyncFile extends FileSystemFileHandle {
  createSyncAccessHandle(): Promise<{
    read(data: Bytes, opts: { at: number }): number;
    write(data: Bytes, opts?: { at: number }): number;
    flush(): void;
    close(): void;
  }>;
}
type Times = Record<string, number>;

// Run from an isolated loopback origin with a disposable desktop profile.
// Invoke runBaseline() after desktop boot. Each run creates its own fixtures.
const records = 10000;
const reads = 5000;
const page = 4096;
const bigChunk = 10000000;
const chunks = 50;
const blocks = 256;
const offsets = Array.from({ length: 128 }, (_, i) => ((197 * i + 47) % blocks) * page);
const value = (i: number) => "record-" + String(i);
const key = (i: number) => String(i);
const measure = async (fn: () => Promise<void>) => {
  const start = performance.now();
  await fn();
  return Math.round((performance.now() - start) * 10) / 10;
};
function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("Storage benchmark verification failed");
}

async function workloads(io: BenchIO) {
  const result: Times = {};
  await io.seed();
  result.open = await measure(() => io.reopen());
  result.readTexts = await measure(async () => {
    const texts = await io.texts();
    check(texts.length === reads && texts.every((text, i) => text === value(i)));
  });
  const chunk = new Uint8Array(bigChunk);
  result.sequential = await measure(async () => {
    const writer = await io.writer("large");
    for (let i = 0; i < chunks; i++) {
      chunk.fill(i + 1);
      await writer.write(chunk);
    }
    await writer.close();
  });
  result.randomRead = await measure(async () => {
    const reader = await io.reader("large");
    for (let i = 0; i < 128; i++) {
      const block = (i * 47981 + 431) % Math.floor((bigChunk * chunks) / page);
      const at = block * page;
      const data = await reader.read(at);
      check(data.length === page && data[0] === Math.floor(at / bigChunk) + 1);
    }
    await reader.close();
  });
  const data = new Uint8Array(page);
  result.appends = await measure(async () => {
    const writer = await io.writer("append");
    for (let i = 0; i < 1000; i++) {
      data.fill(i % 251);
      await writer.write(data);
    }
    await writer.close();
  });
  const reader = await io.reader("append");
  check((await reader.read(999 * page))[0] === 999 % 251);
  await reader.close();
  result.randomWrite = await diskWorkload(io);
  return result;
}

async function diskWorkload(io: BenchIO) {
  const data = new Uint8Array(page);
  const disk = await io.writer("disk");
  await disk.write(new Uint8Array(blocks * page));
  await disk.close();
  const elapsed = await measure(async () => {
    const disk = await io.randomWriter();
    for (const [i, at] of offsets.entries()) {
      data.fill(i + 1);
      await disk.write(at, data);
    }
    await disk.close();
  });
  const reopened = await io.reader("disk");
  for (const [i, at] of offsets.entries()) check((await reopened.read(at))[0] === i + 1);
  await reopened.close();
  return elapsed;
}

async function opfs(rootName: string) {
  const root = await navigator.storage.getDirectory();
  const dir = await root.getDirectoryHandle(rootName, { create: true });
  let rows: FileSystemDirectoryHandle;
  async function handle(name: string, create = false) {
    return ((await dir.getFileHandle(name, { create })) as SyncFile).createSyncAccessHandle();
  }
  return workloads({
    async seed() {
      rows = await dir.getDirectoryHandle("rows", { create: true });
      const encoder = new TextEncoder();
      for (let i = 0; i < records; i++) {
        const file = (await rows.getFileHandle(key(i), { create: true })) as SyncFile;
        const h = await file.createSyncAccessHandle();
        const data = encoder.encode(value(i));
        check(h.write(data) === data.length);
        h.close();
      }
    },
    async reopen() {
      rows = await (
        await (await navigator.storage.getDirectory()).getDirectoryHandle(rootName)
      ).getDirectoryHandle("rows");
      await rows.getFileHandle(key(records - 1));
    },
    async texts() {
      const texts = [];
      for (let i = 0; i < reads; i++) {
        const file = await rows.getFileHandle(key(i));
        texts.push(await (await file.getFile()).text());
      }
      return texts;
    },
    async writer(name) {
      const h = await handle(name, true);
      let pos = 0;
      return {
        write(data) {
          check(h.write(data, { at: pos }) === data.length);
          pos += data.length;
          h.flush();
        },
        close() {
          h.close();
        },
      };
    },
    async reader(name) {
      const h = await handle(name);
      return {
        read(at) {
          const data = new Uint8Array(page);
          check(h.read(data, { at }) === page);
          return data;
        },
        close() {
          h.close();
        },
      };
    },
    async randomWriter() {
      const h = await handle("disk");
      return {
        write(at, data) {
          check(h.write(data, { at }) === page);
          h.flush();
        },
        close() {
          h.close();
        },
      };
    },
  });
}

async function lookupIDB(folderId: string) {
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.open("yore-vfs");
    request.onerror = () => {
      reject(request.error ?? new Error("Database open failed"));
    };
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction("files");
      const get = tx
        .objectStore("files")
        .index("byParentName")
        .get([folderId, key(records - 1)]);
      tx.oncomplete = () => {
        db.close();
        if (get.result) resolve();
        else reject(new Error("Missing row"));
      };
      tx.onabort = () => {
        db.close();
        reject(tx.error ?? new Error("Transaction aborted"));
      };
    };
  });
}

async function indexed(rootName: string, diskOnly = false) {
  const fs = await import("../../sdk/system/files.ts");
  let folderId: string;
  const dir = "/Home/" + rootName;
  const path = (name: string) => dir + "/" + name;
  const paths = Array.from({ length: reads }, (_, i) => path(key(i)));
  const io: BenchIO = {
    async seed() {
      const folder = await fs.mkdir(dir);
      check(folder.id);
      folderId = folder.id;
      localStorage.setItem("bench2558.idb", folderId);
      // Seed the shipped schema in one transaction, outside the timer.
      const request = indexedDB.open("yore-vfs");
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        request.onsuccess = () => {
          resolve(request.result);
        };
        request.onerror = () => {
          reject(request.error ?? new Error("Database open failed"));
        };
      });
      const tx = db.transaction("files", "readwrite");
      for (let i = 0; i < records; i++) {
        tx.objectStore("files").add({
          id: crypto.randomUUID(),
          parentId: folder.id,
          name: key(i),
          type: "txt",
          body: value(i),
        });
      }
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => {
          resolve();
        };
        tx.onabort = () => {
          reject(tx.error ?? new Error("Transaction aborted"));
        };
      });
      db.close();
    },
    reopen: () => lookupIDB(folderId),
    texts: () => fs.readTexts(paths),
    writer: (name) => fs.openWrite(path(name)),
    async reader(name) {
      const blob = await fs.readBlob(path(name));
      return {
        async read(at) {
          return new Uint8Array(await blob.slice(at, at + page).arrayBuffer());
        },
        close() {},
      };
    },
    randomWriter() {
      return {
        async write(at, data) {
          const blob = await fs.readBlob(path("disk"));
          const next = new Blob([blob.slice(0, at), data, blob.slice(at + page)]);
          await fs.write(path("disk"), {
            type: "file",
            blob: next,
            size: next.size,
            versioning: false,
          });
        },
        close() {},
      };
    },
  };
  if (diskOnly) {
    await fs.mkdir(dir);
    return { randomWrite: await diskWorkload(io) };
  }
  return workloads(io);
}

if (typeof document === "undefined") {
  self.onmessage = async ({ data }: MessageEvent<string>) => {
    try {
      self.postMessage({ result: await opfs(data) });
    } catch (e) {
      self.postMessage({ error: String(e) });
    }
  };
}

export async function runBaseline(backend: string) {
  if (
    location.hostname !== "127.0.0.1" ||
    new URLSearchParams(location.search).get("user") !== "bench2558"
  )
    throw new Error("Use a disposable loopback profile with ?user=bench2558");
  const name = "bench-" + crypto.randomUUID();
  if (backend === "disk-idb") return indexed(name, true);
  if (backend === "idb") return indexed(name);
  if (backend !== "opfs") throw new Error("Choose idb or opfs");
  localStorage.setItem("bench2558.opfs", name);
  const worker = new Worker(import.meta.url, { type: "module" });
  try {
    return await new Promise<Times>((resolve, reject) => {
      worker.onmessage = ({ data }: MessageEvent<{ error: string } | { result: Times }>) => {
        if ("error" in data) reject(new Error(data.error));
        else resolve(data.result);
      };
      worker.onerror = (event) => {
        reject(new Error(event.message));
      };
      worker.postMessage(name);
    });
  } finally {
    worker.terminate();
  }
}

// Call in a newly launched browser on an inert same-origin page, before Yore boot.
// The metric ends at the first indexed/named record in a 10,000-record fixture.
export async function coldOpen(backend: "idb" | "opfs") {
  const id = localStorage.getItem("bench2558." + backend);
  if (location.hostname !== "127.0.0.1" || !id) throw new Error("Missing disposable fixture");
  return measure(async () => {
    if (backend === "idb") await lookupIDB(id);
    else {
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(id);
      const rows = await dir.getDirectoryHandle("rows");
      await rows.getFileHandle(key(records - 1));
    }
  });
}
