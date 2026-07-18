// Write-through adapter tests (#660). A faithful mini-VirtualFS (the vendored
// vendor/wine-assembly/lib/filesystem.js method semantics, trimmed to what the
// wrapper drives) + a recording client that keeps an in-memory rel→bytes store,
// so we can assert exactly what lands on the pc side.

import { test, expect } from "bun:test";
import { wrapVfsWriteThrough, type LiveGuestFs, type WriteThroughClient } from "./live-fs.ts";

// ── Faithful mini VirtualFS ──────────────────────────────────────────────────
function makeVfs(): LiveGuestFs {
  const files = new Map<string, { data: Uint8Array; attrs: number }>();
  const dirs = new Set<string>(["c:", "c:\\"]);
  const handles = new Map<number, { path: string; pos: number; closed?: boolean }>();
  let nextH = 0xf0000001;

  const norm = (p: string): string => {
    let n = p.toLowerCase().replace(/\//g, "\\");
    const parts = n.split("\\");
    const out: string[] = [];
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (part === "" && i > 0) continue;
      if (part === ".") continue;
      if (part === ".." && out.length > 1) {
        out.pop();
        continue;
      }
      out.push(part);
    }
    n = out.join("\\");
    if (n.length > 3 && n.endsWith("\\")) n = n.slice(0, -1);
    return n;
  };
  const parentDir = (p: string): string => {
    const s = p.length > 3 && p.endsWith("\\") ? p.slice(0, -1) : p;
    const idx = s.lastIndexOf("\\");
    if (idx <= 2) return s.slice(0, 3);
    return s.slice(0, idx);
  };

  const vfs = {
    files,
    dirs,
    handles,
    _normPath: norm,
    _resolvePath: norm, // tests pass absolute c:\ paths already
    createFile(path: string, access: number, creation: number): number {
      const n = norm(path);
      const exists = files.has(n);
      switch (creation) {
        case 1:
          if (exists) return 0;
          files.set(n, { data: new Uint8Array(0), attrs: 0x80 });
          break;
        case 2:
          files.set(n, { data: new Uint8Array(0), attrs: 0x80 });
          break;
        case 3:
          if (!exists) return 0;
          break;
        case 4:
          if (!exists) files.set(n, { data: new Uint8Array(0), attrs: 0x80 });
          break;
        case 5:
          if (!exists) return 0;
          files.get(n)!.data = new Uint8Array(0);
          break;
        default:
          return 0;
      }
      const h = nextH++;
      handles.set(h, { path: n, pos: 0 });
      dirs.add(parentDir(n));
      return h;
    },
    writeFile(handle: number, data: Uint8Array, n: number): { ok: boolean; bytesWritten: number } {
      const fh = handles.get(handle >>> 0);
      if (!fh) return { ok: false, bytesWritten: 0 };
      let entry = files.get(fh.path);
      if (!entry) {
        entry = { data: new Uint8Array(0), attrs: 0x80 };
        files.set(fh.path, entry);
      }
      const end = fh.pos + n;
      if (end > entry.data.length) {
        const grown = new Uint8Array(end);
        grown.set(entry.data);
        entry.data = grown;
      }
      entry.data.set(data.subarray(0, n), fh.pos);
      fh.pos += n;
      return { ok: true, bytesWritten: n };
    },
    closeHandle(handle: number): boolean {
      const fh = handles.get(handle >>> 0);
      if (fh) fh.closed = true;
      return true;
    },
    deleteFile(path: string): boolean {
      return files.delete(norm(path));
    },
    moveFile(src: string, dst: string): boolean {
      const entry = files.get(norm(src));
      if (!entry) return false;
      files.set(norm(dst), entry);
      files.delete(norm(src));
      return true;
    },
    copyFile(src: string, dst: string): boolean {
      const entry = files.get(norm(src));
      if (!entry) return false;
      files.set(norm(dst), { data: new Uint8Array(entry.data), attrs: entry.attrs });
      return true;
    },
    createDirectory(path: string): boolean {
      const n = norm(path);
      if (dirs.has(n)) return false;
      dirs.add(n);
      return true;
    },
    removeDirectory(path: string): boolean {
      return dirs.delete(norm(path));
    },
  };
  return vfs as unknown as LiveGuestFs;
}

// ── Recording client (rel → bytes) ───────────────────────────────────────────
function makeClient(capacity = 1024): WriteThroughClient & {
  store: Map<string, Uint8Array>;
  dirsMade: string[];
  writeCount: number;
  truncateCount: number;
  failWrite?: boolean;
} {
  const store = new Map<string, Uint8Array>();
  const dirsMade: string[] = [];
  const self = {
    store,
    dirsMade,
    capacity,
    writeCount: 0,
    truncateCount: 0,
    failWrite: false,
    stat(rel: string) {
      const b = store.get(rel);
      return b ? { type: "file" as const, size: b.length } : null;
    },
    write(rel: string, offset: number, bytes: Uint8Array) {
      if (self.failWrite) throw new Error("EIO");
      self.writeCount++;
      const existing = store.get(rel) ?? new Uint8Array(0);
      const out = new Uint8Array(Math.max(existing.length, offset + bytes.length));
      out.set(existing);
      out.set(bytes, offset);
      store.set(rel, out);
    },
    truncate(rel: string, size: number) {
      self.truncateCount++;
      const existing = store.get(rel) ?? new Uint8Array(0);
      const out = new Uint8Array(size);
      out.set(existing.subarray(0, Math.min(existing.length, size)));
      store.set(rel, out);
    },
    remove(rel: string) {
      store.delete(rel);
    },
    mkdir(rel: string) {
      dirsMade.push(rel);
    },
    move(src: string, dst: string) {
      const b = store.get(src);
      if (b) {
        store.set(dst, b);
        store.delete(src);
      }
    },
  };
  return self;
}

// A whole-file create → write → close lands the exact bytes at the rel path.
test("create + write + close writes through to the client", () => {
  const vfs = makeVfs();
  const client = makeClient();
  wrapVfsWriteThrough(vfs, client);

  const h = vfs.createFile("c:\\save.dat", 0, 2 /* CREATE_ALWAYS */);
  vfs.writeFile(h, new Uint8Array([1, 2, 3, 4]), 4);
  vfs.closeHandle(h);

  expect(Array.from(client.store.get("save.dat")!)).toEqual([1, 2, 3, 4]);
  expect(client.writeCount).toBe(1); // one write, no spurious truncate
  expect(client.truncateCount).toBe(0);
});

// Writes over the per-round capacity are chunked; the reassembled file is exact.
test("large writes are chunked under capacity", () => {
  const vfs = makeVfs();
  const client = makeClient(4); // tiny capacity to force chunking
  wrapVfsWriteThrough(vfs, client);

  const big = new Uint8Array(10);
  for (let i = 0; i < 10; i++) big[i] = i + 1;
  const h = vfs.createFile("c:\\big.bin", 0, 2);
  vfs.writeFile(h, big, 10);
  vfs.closeHandle(h);

  expect(Array.from(client.store.get("big.bin")!)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  expect(client.writeCount).toBe(3); // ceil(10/4)
});

// A shrinking overwrite truncates so no stale tail survives.
test("shrinking overwrite truncates the tail", () => {
  const vfs = makeVfs();
  const client = makeClient();
  wrapVfsWriteThrough(vfs, client);

  let h = vfs.createFile("c:\\f.txt", 0, 2);
  vfs.writeFile(h, new Uint8Array([9, 9, 9, 9, 9, 9]), 6);
  vfs.closeHandle(h);
  // Rewrite shorter.
  h = vfs.createFile("c:\\f.txt", 0, 2 /* CREATE_ALWAYS truncates */);
  vfs.writeFile(h, new Uint8Array([1, 2]), 2);
  vfs.closeHandle(h);

  expect(Array.from(client.store.get("f.txt")!)).toEqual([1, 2]);
  expect(client.truncateCount).toBe(1);
});

// Opening an existing file read-only and closing it persists nothing (no
// version-history spam of unchanged bytes).
test("OPEN_EXISTING without a write does not persist", () => {
  const vfs = makeVfs();
  const client = makeClient();
  // Seed as if importSiblings put it there (in-memory only).
  vfs.files.set("c:\\readme.txt", { data: new Uint8Array([7, 7]), attrs: 0x20 });
  wrapVfsWriteThrough(vfs, client);

  const h = vfs.createFile("c:\\readme.txt", 0, 3 /* OPEN_EXISTING */);
  vfs.closeHandle(h);

  expect(client.store.has("readme.txt")).toBe(false);
  expect(client.writeCount).toBe(0);
});

// delete / move / mkdir / rmdir stream straight through.
test("delete, move, mkdir, rmdir write through", () => {
  const vfs = makeVfs();
  const client = makeClient();
  wrapVfsWriteThrough(vfs, client);

  const h = vfs.createFile("c:\\a.txt", 0, 2);
  vfs.writeFile(h, new Uint8Array([1]), 1);
  vfs.closeHandle(h);
  expect(client.store.has("a.txt")).toBe(true);

  vfs.moveFile("c:\\a.txt", "c:\\b.txt");
  expect(client.store.has("a.txt")).toBe(false);
  expect(Array.from(client.store.get("b.txt")!)).toEqual([1]);

  vfs.deleteFile("c:\\b.txt");
  expect(client.store.has("b.txt")).toBe(false);

  vfs.createDirectory("c:\\sub");
  expect(client.dirsMade).toContain("sub");
  vfs.removeDirectory("c:\\sub");
  expect(client.store.has("sub")).toBe(false); // remove op ran (no-op on a dir key)
});

// The win98 system tree + exe alias are excluded — never persisted.
test("excluded paths (windows tree, exe alias) are not persisted", () => {
  const vfs = makeVfs();
  const client = makeClient();
  wrapVfsWriteThrough(vfs, client);

  let h = vfs.createFile("c:\\windows\\system\\x.ini", 0, 2);
  vfs.writeFile(h, new Uint8Array([1]), 1);
  vfs.closeHandle(h);
  h = vfs.createFile("c:\\app.exe", 0, 2);
  vfs.writeFile(h, new Uint8Array([2]), 1);
  vfs.closeHandle(h);

  expect(client.store.size).toBe(0);
  expect(client.writeCount).toBe(0);
});

// A file the guest left open (never closed) is persisted by flush().
test("flush() persists still-open dirty files", () => {
  const vfs = makeVfs();
  const client = makeClient();
  const live = wrapVfsWriteThrough(vfs, client);

  const h = vfs.createFile("c:\\open.log", 0, 2);
  vfs.writeFile(h, new Uint8Array([5, 5, 5]), 3);
  // no closeHandle — still dirty
  expect(client.store.has("open.log")).toBe(false);

  live.flush();
  expect(Array.from(client.store.get("open.log")!)).toEqual([5, 5, 5]);
});

// copyFile persists the destination.
test("copyFile persists the destination", () => {
  const vfs = makeVfs();
  const client = makeClient();
  wrapVfsWriteThrough(vfs, client);

  vfs.files.set("c:\\src.dat", { data: new Uint8Array([1, 2, 3]), attrs: 0x20 });
  vfs.copyFile("c:\\src.dat", "c:\\dst.dat");
  expect(Array.from(client.store.get("dst.dat")!)).toEqual([1, 2, 3]);
});

// A persist failure is swallowed — the guest op still returns normally.
test("client errors do not crash the guest op", () => {
  const vfs = makeVfs();
  const client = makeClient();
  client.failWrite = true;
  wrapVfsWriteThrough(vfs, client);

  const h = vfs.createFile("c:\\x.dat", 0, 2);
  const r = vfs.writeFile(h, new Uint8Array([1]), 1);
  expect(r.ok).toBe(true); // in-memory write succeeded
  expect(() => vfs.closeHandle(h)).not.toThrow(); // flush swallowed the failure
});
