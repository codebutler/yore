import { expect, test } from "bun:test";
import type { FileEntry, FileWriter, OpenWriteOpts } from "../../sdk/system/files.ts";
import { createPartialsStore, partialDirName } from "./partials-db.ts";
import type {
  PartialsVfs,
  PartialWriteRecord,
  WirePartialRecord,
  WirePartialStreamMeta,
} from "./partials-db.ts";

interface OpenWriteCall {
  path: string;
  opts: OpenWriteOpts;
  writes: number[];
  truncates: number[];
  closed: boolean;
  aborted: boolean;
}

/** In-memory VFS implementing the PartialsVfs contract with real openWrite semantics. */
function createMemoryVfs() {
  const dirs = new Set<string>(["/", "/Home", "/Home/Library"]);
  const files = new Map<string, { parts: Blob[]; mime?: string }>();
  const openWriteCalls: OpenWriteCall[] = [];
  let failNextWrite: Error | null = null;

  function normalize(path: string): string {
    const out = path.replace(/\/+/g, "/").replace(/\/$/, "");
    return out || "/";
  }

  function parentOf(path: string): string {
    const idx = path.lastIndexOf("/");
    return idx <= 0 ? "/" : path.slice(0, idx);
  }

  function baseOf(path: string): string {
    const idx = path.lastIndexOf("/");
    return idx < 0 ? path : path.slice(idx + 1);
  }

  function asBlob(data: BufferSource | Blob): Blob {
    if (data instanceof Blob) return data;
    return new Blob([data as BlobPart]);
  }

  function partsSize(parts: readonly Blob[]): number {
    let total = 0;
    for (const part of parts) total += part.size;
    return total;
  }

  function truncateParts(parts: readonly Blob[], target: number): Blob[] {
    const out: Blob[] = [];
    let kept = 0;
    for (const part of parts) {
      if (kept + part.size <= target) {
        out.push(part);
        kept += part.size;
        continue;
      }
      const need = target - kept;
      if (need > 0) out.push(part.slice(0, need));
      break;
    }
    return out;
  }

  const vfs: PartialsVfs = {
    appDataFolder(id: string): string {
      return `/Home/Library/${id}`;
    },
    stat(rawPath: string): Promise<FileEntry | null> {
      const path = normalize(rawPath);
      if (dirs.has(path)) {
        return Promise.resolve({ path, name: baseOf(path), type: "folder" });
      }
      const file = files.get(path);
      if (file) {
        return Promise.resolve({
          path,
          name: baseOf(path),
          type: "file",
          mime: file.mime,
          size: partsSize(file.parts),
        });
      }
      return Promise.resolve(null);
    },
    mkdir(rawPath: string): Promise<FileEntry> {
      const path = normalize(rawPath);
      const parent = parentOf(path);
      if (!dirs.has(parent))
        return Promise.reject(new Error(`ENOENT: parent not found: ${parent}`));
      dirs.add(path);
      return Promise.resolve({ path, name: baseOf(path), type: "folder" });
    },
    list(rawPath: string): Promise<FileEntry[]> {
      const path = normalize(rawPath);
      if (!dirs.has(path)) return Promise.reject(new Error(`ENOENT: ${path}`));
      const prefix = path === "/" ? "/" : `${path}/`;
      const out: FileEntry[] = [];
      for (const dir of dirs) {
        if (dir !== path && dir.startsWith(prefix) && !dir.slice(prefix.length).includes("/")) {
          out.push({ path: dir, name: baseOf(dir), type: "folder" });
        }
      }
      for (const [filePath, file] of files) {
        if (filePath.startsWith(prefix) && !filePath.slice(prefix.length).includes("/")) {
          out.push({
            path: filePath,
            name: baseOf(filePath),
            type: "file",
            mime: file.mime,
            size: partsSize(file.parts),
          });
        }
      }
      return Promise.resolve(out);
    },
    write(rawPath: string, record: PartialWriteRecord): Promise<FileEntry> {
      const path = normalize(rawPath);
      const parent = parentOf(path);
      if (!dirs.has(parent))
        return Promise.reject(new Error(`ENOENT: parent not found: ${parent}`));
      const blob =
        record.blob instanceof Blob
          ? record.blob
          : new Blob([typeof record.body === "string" ? record.body : ""]);
      files.set(path, {
        parts: blob.size > 0 ? [blob] : [],
        mime: typeof record.mime === "string" ? record.mime : undefined,
      });
      return Promise.resolve({
        path,
        name: baseOf(path),
        type: "file",
        mime: typeof record.mime === "string" ? record.mime : undefined,
        size: blob.size,
      });
    },
    openWrite(rawPath: string, opts: OpenWriteOpts = {}): Promise<FileWriter> {
      const path = normalize(rawPath);
      const parent = parentOf(path);
      if (!dirs.has(parent))
        return Promise.reject(new Error(`ENOENT: parent not found: ${parent}`));
      const existing = files.get(path);
      let parts: Blob[] = opts.append && existing ? existing.parts.slice() : [];
      let closed = false;
      const call: OpenWriteCall = {
        path,
        opts,
        writes: [],
        truncates: [],
        closed: false,
        aborted: false,
      };
      openWriteCalls.push(call);

      const persist = () => {
        files.set(path, { parts: parts.slice(), mime: opts.mime ?? existing?.mime });
      };
      if (!opts.append) persist();

      const guard = () => {
        if (closed) throw new Error("EBADF: writer is closed");
      };

      return Promise.resolve({
        path,
        get size() {
          return partsSize(parts);
        },
        write(data: BufferSource | Blob) {
          guard();
          if (failNextWrite) {
            const err = failNextWrite;
            failNextWrite = null;
            return Promise.reject(err);
          }
          const chunk = asBlob(data);
          call.writes.push(chunk.size);
          if (chunk.size === 0) return Promise.resolve();
          parts.push(chunk);
          persist();
          return Promise.resolve();
        },
        truncate(size: number) {
          guard();
          const total = partsSize(parts);
          if (size < 0 || size > total)
            return Promise.reject(new RangeError("truncate out of range"));
          call.truncates.push(size);
          parts = truncateParts(parts, size);
          persist();
          return Promise.resolve();
        },
        writeAt: () => Promise.reject(new Error("not used here")),
        flush() {
          guard();
          persist();
          return Promise.resolve();
        },
        sync: () => Promise.resolve(),
        close() {
          if (closed) return Promise.resolve();
          closed = true;
          call.closed = true;
          return Promise.resolve();
        },
        abort() {
          if (closed) return Promise.resolve();
          closed = true;
          call.aborted = true;
          return Promise.resolve();
        },
      });
    },
    readBlob(rawPath: string): Promise<Blob> {
      const path = normalize(rawPath);
      const file = files.get(path);
      if (!file) return Promise.reject(new Error(`ENOENT: ${path}`));
      return Promise.resolve(new Blob(file.parts, file.mime ? { type: file.mime } : undefined));
    },
    remove(rawPath: string): Promise<void> {
      const path = normalize(rawPath);
      if (!dirs.has(path) && !files.has(path)) return Promise.reject(new Error(`ENOENT: ${path}`));
      dirs.delete(path);
      files.delete(path);
      const prefix = `${path}/`;
      for (const dir of dirs) {
        if (dir.startsWith(prefix)) dirs.delete(dir);
      }
      for (const filePath of files.keys()) {
        if (filePath.startsWith(prefix)) files.delete(filePath);
      }
      return Promise.resolve();
    },
  };

  return {
    vfs,
    dirs,
    files,
    openWriteCalls,
    failNextWrite(err: Error) {
      failNextWrite = err;
    },
  };
}

function sampleMeta(reqId = "req-1"): WirePartialStreamMeta {
  return {
    reqId,
    peerPubkey: "pubkey-abc",
    proven: true,
    peerScreenName: "Alice",
    sourcePath: "/Shared/track.mp3",
    name: "track.mp3",
    hash: "deadbeef",
    expectedSize: 16,
  };
}

function sampleRecord(reqId: string, bytes: string, updatedAt = 100): WirePartialRecord {
  const blob = new Blob([bytes]);
  return {
    ...sampleMeta(reqId),
    receivedBytes: blob.size,
    blob,
    updatedAt,
  };
}

test("partialDirName encodes path-unsafe reqIds into collision-free single segments", () => {
  expect(partialDirName("req-123")).toBe("req-123");
  expect(partialDirName("../escape/path")).toBe("%2E%2E%2Fescape%2Fpath");
  expect(partialDirName(".")).toBe("%2E");
  expect(partialDirName("a/b")).not.toBe(partialDirName("a_b"));
  expect(() => partialDirName("")).toThrow(RangeError);
});

test("put streams partial bytes via openWrite and appends only the new tail on checkpoints", async () => {
  const mem = createMemoryVfs();
  const store = createPartialsStore(mem.vfs);

  await store.put(sampleRecord("req-1", "hello ", 100));
  await store.put(sampleRecord("req-1", "hello world!", 200));

  expect(mem.openWriteCalls).toHaveLength(2);
  expect(mem.openWriteCalls[0]).toMatchObject({
    opts: { append: false, mime: "application/octet-stream", versioning: false },
    writes: [6],
    closed: true,
    aborted: false,
  });
  expect(mem.openWriteCalls[1]).toMatchObject({
    opts: { append: true, mime: "application/octet-stream", versioning: false },
    writes: [6], // Only "world!" was appended, not the full 12 bytes.
    closed: true,
    aborted: false,
  });

  const restored = await store.get("req-1");
  expect(restored).not.toBeNull();
  expect(restored?.receivedBytes).toBe(12);
  expect(restored?.updatedAt).toBe(200);
  expect(await restored?.blob.text()).toBe("hello world!");
});

test("put handles shrinking replacement and empty zero-byte partials", async () => {
  const mem = createMemoryVfs();
  const store = createPartialsStore(mem.vfs);

  await store.put(sampleRecord("req-shrink", "abcdefgh", 10));
  await store.put(sampleRecord("req-shrink", "xyz", 20));
  const shrunk = await store.get("req-shrink");
  expect(shrunk?.receivedBytes).toBe(3);
  expect(await shrunk?.blob.text()).toBe("xyz");
  expect(mem.openWriteCalls[1]?.truncates).toEqual([0]);

  await store.put(sampleRecord("req-empty", "", 30));
  const empty = await store.get("req-empty");
  expect(empty?.receivedBytes).toBe(0);
  expect(await empty?.blob.text()).toBe("");
});

test("openStream supports chunked streaming, abort-and-resume, truncate, and read-back", async () => {
  const mem = createMemoryVfs();
  const store = createPartialsStore(mem.vfs);
  const enc = new TextEncoder();

  const w1 = await store.openStream(sampleMeta("stream-1"));
  await w1.write(enc.encode("part1-"));
  await w1.write(enc.encode("part2-"));
  expect(w1.receivedBytes).toBe(12);
  await w1.abort();

  // Aborting leaves durable bytes intact for resume and read-back.
  const mid = await store.get("stream-1");
  expect(mid?.receivedBytes).toBe(12);
  expect(await mid?.blob.text()).toBe("part1-part2-");

  // Resume with append: true, trim trailing bytes, then append final chunk.
  const w2 = await store.openStream(sampleMeta("stream-1"), { append: true });
  expect(w2.receivedBytes).toBe(12);
  await w2.truncate(6);
  expect(w2.receivedBytes).toBe(6);
  await w2.write(enc.encode("resumed"));
  await w2.close();

  const done = await store.get("stream-1");
  expect(done?.receivedBytes).toBe(13);
  expect(await done?.blob.text()).toBe("part1-resumed");
});

test("put aborts the FileWriter when a chunk write fails", async () => {
  const mem = createMemoryVfs();
  const store = createPartialsStore(mem.vfs);
  mem.failNextWrite(new Error("disk full"));

  let caught: unknown;
  try {
    await store.put(sampleRecord("req-fail", "payload"));
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(Error);
  expect((caught as Error).message).toBe("disk full");
  expect(mem.openWriteCalls[0]?.aborted).toBe(true);
  expect(mem.openWriteCalls[0]?.closed).toBe(false);
});

test("all lists valid partials, skips corrupt folders, and remove cleans up idempotently", async () => {
  const mem = createMemoryVfs();
  const store = createPartialsStore(mem.vfs);

  expect(await store.all()).toEqual([]);

  await store.put(sampleRecord("req-a", "alpha", 1));
  await store.put(sampleRecord("req/b", "beta", 2));

  // Inject a corrupt entry (bad JSON) and an orphan folder (missing data.bin).
  const badDir = `${store.partialsDir()}/corrupt`;
  await mem.vfs.mkdir(badDir);
  await mem.vfs.write(`${badDir}/meta.json`, { type: "file", body: "{not json" });
  await mem.vfs.write(`${badDir}/data.bin`, { type: "file", body: "x" });

  const orphanDir = `${store.partialsDir()}/orphan`;
  await mem.vfs.mkdir(orphanDir);
  await mem.vfs.write(`${orphanDir}/meta.json`, {
    type: "file",
    body: JSON.stringify({ ...sampleMeta("orphan"), receivedBytes: 1, updatedAt: 1 }),
  });

  const rows = await store.all();
  expect(rows.map((r) => r.reqId).sort()).toEqual(["req-a", "req/b"]);
  expect(rows.map((r) => r.proven)).toEqual([true, true]);
  // What an older Wire kept says nothing of a proof: it had none.
  const oldMeta = `${store.partialDir("req-a")}/meta.json`;
  const { proven: _, ...old } = sampleMeta("req-a");
  await mem.vfs.write(oldMeta, {
    type: "file",
    body: JSON.stringify({ ...old, receivedBytes: 5, updatedAt: 1 }),
  });
  expect(await store.get("req-a")).toMatchObject({ reqId: "req-a", proven: false });
  const beta = rows.find((r) => r.reqId === "req/b");
  expect(await beta?.blob.text()).toBe("beta");

  // Cleanup removes the partial directory; second remove is a no-op.
  await store.remove("req-a");
  expect(await store.get("req-a")).toBeNull();
  await store.remove("req-a");
  expect((await store.all()).map((r) => r.reqId)).toEqual(["req/b"]);
});
