import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
// Write-through adapter tests (#660). A faithful mini-VirtualFS (the vendored
// vendor/berrry-wine/lib/filesystem.js method semantics, trimmed to what the
// wrapper drives) + a recording client that keeps an in-memory rel→bytes store,
// so we can assert exactly what lands on the Yore side.

import { test, expect } from "bun:test";
import { createRequire } from "node:module";
import {
  wrapVfsWriteThrough,
  wrapLiveFs,
  type LiveGuestFs,
  type WriteThroughClient,
  type HostFsClient,
} from "./live-fs.ts";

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

  const fileName = (p: string): string => {
    const s = p.length > 3 && p.endsWith("\\") ? p.slice(0, -1) : p;
    const idx = s.lastIndexOf("\\");
    return idx >= 0 ? s.slice(idx + 1) : s;
  };

  const vfs = {
    files,
    dirs,
    handles,
    _normPath: norm,
    _resolvePath: norm, // tests pass absolute c:\ / z:\ paths already
    _parentDir: parentDir,
    _fileName: fileName,
    // Vendored VirtualFS parity (the read path the Z:\ drive drives).
    getFileAttributes(path: string): number {
      const n = norm(path);
      if (dirs.has(n)) return 0x10;
      const e = files.get(n);
      return e ? e.attrs || 0x80 : 0xffffffff;
    },
    findFirstFile(pattern: string): { handle: number; entry: unknown } {
      const n = norm(pattern);
      const dir = parentDir(n);
      const pat = fileName(n);
      const rx = new RegExp(
        "^" + pat.replace(/\./g, "\\.").replace(/\*/g, ".*").replace(/\?/g, ".") + "$",
        "i",
      );
      const results: Array<{ name: string; size: number; attrs: number }> = [];
      for (const [p, e] of files) {
        if (parentDir(p) === dir && rx.test(fileName(p))) {
          results.push({ name: fileName(p), size: e.data.length, attrs: e.attrs || 0x80 });
        }
      }
      for (const d of dirs) {
        if (parentDir(d) === dir && d !== dir && rx.test(fileName(d))) {
          results.push({ name: fileName(d), size: 0, attrs: 0x10 });
        }
      }
      return results.length ? { handle: 1, entry: results[0] } : { handle: 0, entry: null };
    },
    // VirtualFS.createFile is a thin wrapper over createFileResult, which the
    // guest's CreateFile import calls directly; the fake keeps that shape so a
    // wrapper on the wrong one of the two fails here.
    createFile(path: string, access: number, creation: number): number {
      return vfs.createFileResult(path, access, creation).handle;
    },
    createFileResult(
      path: string,
      _access: number,
      creation: number,
    ): { handle: number; error: number } {
      const n = norm(path);
      const exists = files.has(n);
      switch (creation) {
        case 1:
          if (exists) return { handle: 0, error: 80 };
          files.set(n, { data: new Uint8Array(0), attrs: 0x80 });
          break;
        case 2:
          files.set(n, { data: new Uint8Array(0), attrs: 0x80 });
          break;
        case 3:
          if (!exists) return { handle: 0, error: 2 };
          break;
        case 4:
          if (!exists) files.set(n, { data: new Uint8Array(0), attrs: 0x80 });
          break;
        case 5:
          if (!exists) return { handle: 0, error: 2 };
          requiredFixtureValue(
            files.get(n),
            "apps/berrrywine/live-fs.test.ts requires files.get(n)",
          ).data = new Uint8Array(0);
          break;
        default:
          return { handle: 0, error: 87 };
      }
      const h = nextH++;
      handles.set(h, { path: n, pos: 0 });
      dirs.add(parentDir(n));
      return { handle: h, error: 0 };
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
    _shellPathKind(path: string): string {
      return files.has(norm(path)) ? "file" : dirs.has(norm(path)) ? "dir" : "";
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
      if (!b && dirsMade.includes(rel)) return { type: "dir" as const, size: 0 };
      return b ? { type: "file" as const, size: b.length } : null;
    },
    list(rel: string) {
      return [...store.keys()]
        .filter((key) => key.startsWith(`${rel}/`))
        .map((key) => ({ name: key.slice(rel.length + 1), type: "file" as const }));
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

  expect(
    Array.from(
      requiredFixtureValue(
        client.store.get("save.dat"),
        'create + write + close writes through to the client requires client.store.get("save.dat")',
      ),
    ),
  ).toEqual([1, 2, 3, 4]);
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

  expect(
    Array.from(
      requiredFixtureValue(
        client.store.get("big.bin"),
        'large writes are chunked under capacity requires client.store.get("big.bin")',
      ),
    ),
  ).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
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

  expect(
    Array.from(
      requiredFixtureValue(
        client.store.get("f.txt"),
        'shrinking overwrite truncates the tail requires client.store.get("f.txt")',
      ),
    ),
  ).toEqual([1, 2]);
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
  expect(
    Array.from(
      requiredFixtureValue(
        client.store.get("b.txt"),
        'delete, move, mkdir, rmdir write through requires client.store.get("b.txt")',
      ),
    ),
  ).toEqual([1]);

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
  expect(
    Array.from(
      requiredFixtureValue(
        client.store.get("open.log"),
        'flush() persists still-open dirty files requires client.store.get("open.log")',
      ),
    ),
  ).toEqual([5, 5, 5]);
});

// copyFile persists the destination.
test("copyFile persists the destination", () => {
  const vfs = makeVfs();
  const client = makeClient();
  wrapVfsWriteThrough(vfs, client);

  vfs.files.set("c:\\src.dat", { data: new Uint8Array([1, 2, 3]), attrs: 0x20 });
  vfs.copyFile("c:\\src.dat", "c:\\dst.dat");
  expect(
    Array.from(
      requiredFixtureValue(
        client.store.get("dst.dat"),
        'copyFile persists the destination requires client.store.get("dst.dat")',
      ),
    ),
  ).toEqual([1, 2, 3]);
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

// ── Z:\ (host /Home) live drive ──────────────────────────────────────────────
// A real-case in-memory VFS behind a HostFsClient, so we can prove case
// resolution ("Documents" vs the guest's lowercase "documents"), lazy read
// hydration, and write-through with no exclusions.
function makeHostClient(capacity = 1024): HostFsClient & {
  store: Map<string, Uint8Array>;
  dirSet: Set<string>;
  seedFile(rel: string, bytes: Uint8Array): void;
  seedDir(rel: string): void;
  reads: number;
  broken?: "read" | "write";
} {
  const store = new Map<string, Uint8Array>(); // real-case rel → bytes
  const dirSet = new Set<string>();
  const relOf = (p: string): string => p.replace(/^\/+/, "");
  const parentOf = (rel: string): string => {
    const i = rel.lastIndexOf("/");
    return i < 0 ? "" : rel.slice(0, i);
  };
  const childName = (rel: string, dir: string): string => (dir ? rel.slice(dir.length + 1) : rel);
  const self = {
    store,
    dirSet,
    capacity,
    reads: 0,
    broken: undefined as "read" | "write" | undefined,
    seedFile(rel: string, bytes: Uint8Array) {
      store.set(rel, bytes);
      for (let p = parentOf(rel); p; p = parentOf(p)) dirSet.add(p);
    },
    seedDir(rel: string) {
      for (let p = rel; p; p = parentOf(p)) dirSet.add(p);
    },
    stat(rel: string) {
      const r = relOf(rel);
      if (r === "" || dirSet.has(r)) return { type: "dir" as const, size: 0 };
      const b = store.get(r);
      return b ? { type: "file" as const, size: b.length } : null;
    },
    list(rel: string) {
      const dir = relOf(rel);
      const out: Array<{ name: string; type: "file" | "dir" }> = [];
      for (const f of store.keys())
        if (parentOf(f) === dir) out.push({ name: childName(f, dir), type: "file" });
      for (const d of dirSet)
        if (parentOf(d) === dir) out.push({ name: childName(d, dir), type: "dir" });
      return out;
    },
    read(rel: string, offset: number, length: number) {
      self.reads++;
      if (self.broken === "read") throw new Error("EIO");
      const b = store.get(relOf(rel)) ?? new Uint8Array(0);
      return b.slice(offset, Math.min(b.length, offset + length));
    },
    write(rel: string, offset: number, bytes: Uint8Array) {
      if (self.broken === "write") throw new Error("EROFS");
      const r = relOf(rel);
      const existing = store.get(r) ?? new Uint8Array(0);
      const out = new Uint8Array(Math.max(existing.length, offset + bytes.length));
      out.set(existing);
      out.set(bytes, offset);
      store.set(r, out);
      for (let p = parentOf(r); p; p = parentOf(p)) dirSet.add(p);
    },
    truncate(rel: string, size: number) {
      const r = relOf(rel);
      const existing = store.get(r) ?? new Uint8Array(0);
      const out = new Uint8Array(size);
      out.set(existing.subarray(0, Math.min(existing.length, size)));
      store.set(r, out);
    },
    remove(rel: string) {
      const r = relOf(rel);
      // As the desktop's does: a folder with all that is in it.
      for (const key of store.keys()) if (key.startsWith(`${r}/`)) store.delete(key);
      store.delete(r);
      dirSet.delete(r);
    },
    mkdir(rel: string) {
      self.seedDir(relOf(rel));
    },
    move(src: string, dst: string) {
      const s = relOf(src);
      const d = relOf(dst);
      const b = store.get(s);
      if (b) {
        store.set(d, b);
        store.delete(s);
      }
    },
  };
  return self;
}

// Enumerating Z:\ lists /Home live and injects its entries into the vendored Map.
test("Z: findFirstFile hydrates /Home into the guest Map", () => {
  const vfs = makeVfs();
  const host = makeHostClient();
  host.seedDir("Documents");
  host.seedFile("readme.txt", new Uint8Array([1]));
  wrapLiveFs(vfs, { host });

  const first = vfs.findFirstFile("z:\\*");
  expect(first.handle).not.toBe(0); // something enumerated
  // Injected with lowercase keys (guest convention); the drive root is registered.
  expect(vfs.dirs.has("z:\\documents")).toBe(true);
  expect(vfs.files.has("z:\\readme.txt")).toBe(true);
  expect(vfs.dirs.has("z:\\")).toBe(true);
});

// Opening a Z: file pulls its real bytes in (case-resolved through the client).
test("Z: OPEN_EXISTING hydrates real bytes with case resolution", () => {
  const vfs = makeVfs();
  const host = makeHostClient();
  host.seedFile("Documents/Report.txt", new Uint8Array([10, 20, 30])); // real case
  wrapLiveFs(vfs, { host });

  // Guest opens the lowercase path — resolves to /Home/Documents/Report.txt.
  const h = vfs.createFile("z:\\documents\\report.txt", 0, 3 /* OPEN_EXISTING */);
  expect(h).not.toBe(0);
  expect(
    Array.from(
      requiredFixtureValue(
        vfs.files.get("z:\\documents\\report.txt"),
        'Z: OPEN_EXISTING hydrates real bytes with case resolution requires vfs.files.get("z:\\\\documents\\\\report.txt")',
      ).data,
    ),
  ).toEqual([10, 20, 30]);
});

// A file larger than one SAB round hydrates via a read loop.
test("Z: large file hydrates via chunked reads", () => {
  const vfs = makeVfs();
  const host = makeHostClient(4); // tiny capacity forces multiple reads
  const big = new Uint8Array(10);
  for (let i = 0; i < 10; i++) big[i] = i + 1;
  host.seedFile("big.bin", big);
  wrapLiveFs(vfs, { host });

  vfs.createFile("z:\\big.bin", 0, 3);
  expect(
    Array.from(
      requiredFixtureValue(
        vfs.files.get("z:\\big.bin"),
        'Z: large file hydrates via chunked reads requires vfs.files.get("z:\\\\big.bin")',
      ).data,
    ),
  ).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  expect(host.reads).toBeGreaterThan(1); // looped under capacity
});

// getFileAttributes reports live dir/file existence for un-hydrated Z: paths.
test("Z: getFileAttributes hydrates existence", () => {
  const vfs = makeVfs();
  const host = makeHostClient();
  host.seedDir("Programs");
  host.seedFile("note.txt", new Uint8Array([1]));
  wrapLiveFs(vfs, { host });

  expect(vfs.getFileAttributes("z:\\programs")).toBe(0x10); // directory
  expect(vfs.getFileAttributes("z:\\note.txt")).not.toBe(0xffffffff); // exists
  expect(vfs.getFileAttributes("z:\\nope.txt")).toBe(0xffffffff); // absent
});

// A Z: save persists to /Home under the real parent case, no exclusions.
test("Z: write-through persists to /Home (real dir case, no exclusions)", () => {
  const vfs = makeVfs();
  const host = makeHostClient();
  host.seedDir("Documents");
  host.seedDir("windows"); // a real /Home/windows folder (created by the user)
  wrapLiveFs(vfs, { host });

  // New file in the (real-case) Documents folder.
  let h = vfs.createFile("z:\\documents\\out.txt", 0, 2 /* CREATE_ALWAYS */);
  vfs.writeFile(h, new Uint8Array([7, 8, 9]), 3);
  vfs.closeHandle(h);
  expect(
    Array.from(
      requiredFixtureValue(
        host.store.get("Documents/out.txt"),
        'Z: write-through persists to /Home (real dir case, no exclusions) requires host.store.get("Documents/out.txt")',
      ),
    ),
  ).toEqual([7, 8, 9]);

  // A "windows"-named path is NOT excluded on Z: (that MIRROR_EXCLUDE filter is
  // C:-only — on the host drive it's an ordinary /Home/windows folder).
  h = vfs.createFile("z:\\windows\\ok.txt", 0, 2);
  vfs.writeFile(h, new Uint8Array([1]), 1);
  vfs.closeHandle(h);
  expect(host.store.has("windows/ok.txt")).toBe(true);
});

// With both drives, C: and Z: route to their own clients independently.
test("C: and Z: route to separate clients", () => {
  const vfs = makeVfs();
  const exe = makeClient();
  const host = makeHostClient();
  wrapLiveFs(vfs, { exe, host });

  let h = vfs.createFile("c:\\prog.cfg", 0, 2);
  vfs.writeFile(h, new Uint8Array([1]), 1);
  vfs.closeHandle(h);
  h = vfs.createFile("z:\\host.cfg", 0, 2);
  vfs.writeFile(h, new Uint8Array([2]), 1);
  vfs.closeHandle(h);

  expect(exe.store.has("prog.cfg")).toBe(true);
  expect(exe.store.has("host.cfg")).toBe(false);
  expect(host.store.has("host.cfg")).toBe(true);
  expect(host.store.has("prog.cfg")).toBe(false);
});

// The real vendored VirtualFS, so the hooks are checked against the methods the
// engine actually calls (a fake reproduces only what its author knew about).
function loadVirtualFs(): LiveGuestFs {
  const mod: unknown = createRequire(import.meta.url)("../../vendor/berrry-wine/lib/filesystem.js");
  if (typeof mod !== "object" || mod === null || !("VirtualFS" in mod)) {
    throw new Error("filesystem.js exports no VirtualFS");
  }
  const Ctor: unknown = mod.VirtualFS;
  if (typeof Ctor !== "function") throw new Error("VirtualFS is not a constructor");
  return new (Ctor as new () => LiveGuestFs)();
}

// Winamp lists Amp's songs through its Open dialog (a stub per file), then the
// MIDI plug-in opens one with CreateFileA, which reaches createFileResult.
test("Z: a guest CreateFile open of a listed file reads its real bytes (real VirtualFS)", () => {
  const vfs = loadVirtualFs();
  const host = makeHostClient();
  const midi = new Uint8Array([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6]); // "MThd"…
  host.seedFile("Home/Music/Numb.mid", midi);
  wrapLiveFs(vfs, { host });

  vfs.findFirstFile("z:\\home\\music\\*"); // the dialog's listing leaves a stub
  const { handle } = vfs.createFileResult("Z:\\Home\\Music\\Numb.mid", 0x80000000, 3);
  expect(handle).not.toBe(0);
  expect(
    Array.from(
      requiredFixtureValue(
        vfs.files.get("z:\\home\\music\\numb.mid"),
        "the opened file is in the guest Map",
      ).data,
    ),
  ).toEqual(Array.from(midi));
});

// GetLogicalDrives (and so the Open dialog's drive list) enumerates C:, D:
// and the VirtualFS's driveTypes; a Z: known only as a directory is invisible.
test("Z: is a fixed drive Win32 programs enumerate (real VirtualFS)", () => {
  const vfs = loadVirtualFs();
  wrapLiveFs(vfs, { host: makeHostClient() });
  expect(vfs.driveTypes?.get("z")).toBe(3);
});

// ── What a move, a copy and a delete may take away ───────────────────────────
// Over the real VirtualFS: which of its methods calls which matters here.

const PHOTO = new Uint8Array([1, 2, 3, 4, 5, 6, 7]);

function liveDrives() {
  const vfs = loadVirtualFs();
  const exe = makeClient();
  const host = makeHostClient(3);
  host.seedFile("Home/Pictures/Photo.bmp", PHOTO);
  wrapLiveFs(vfs, { exe, host });
  vfs.findFirstFile("z:\\home\\pictures\\*"); // a dialog's listing: names, no bytes
  return { vfs, exe, host };
}

test("Z: a file that was only listed is moved to C: with its bytes", () => {
  const { vfs, exe, host } = liveDrives();
  expect(vfs.moveFile("Z:\\Home\\Pictures\\Photo.bmp", "C:\\photo.bmp")).toBe(true);
  expect(exe.store.get("photo.bmp")).toEqual(PHOTO);
  expect(host.store.has("Home/Pictures/Photo.bmp")).toBe(false);
});

test("Z: a file that was only listed is copied to C: with its bytes", () => {
  const { vfs, exe, host } = liveDrives();
  expect(vfs.copyFile("Z:\\Home\\Pictures\\Photo.bmp", "C:\\photo.bmp", 1)).toBe(true);
  expect(exe.store.get("photo.bmp")).toEqual(PHOTO);
  expect(host.store.get("Home/Pictures/Photo.bmp")).toEqual(PHOTO);
});

test("Z: a file that was only listed can be read after a move within the drive", () => {
  const { vfs, host } = liveDrives();
  const there = "Z:\\Home\\Pictures\\Lake.bmp";
  expect(vfs.moveFile("Z:\\Home\\Pictures\\Photo.bmp", there)).toBe(true);
  expect(host.reads).toBe(0); // the desktop moves it
  expect(vfs.createFileResult(there, 0x80000000, 3).handle).not.toBe(0);
  expect(vfs.files.get(there.toLowerCase())?.data).toEqual(PHOTO);
});

test("a file moves as the desktop has it now, not as the guest once read it", () => {
  const { vfs, exe, host } = liveDrives();
  const { handle } = vfs.createFileResult("Z:\\Home\\Pictures\\Photo.bmp", 0x80000000, 3);
  vfs.closeHandle(handle);
  const newer = new Uint8Array([9, 9, 9, 9]);
  host.seedFile("Home/Pictures/Photo.bmp", newer);
  expect(vfs.moveFile("Z:\\Home\\Pictures\\Photo.bmp", "C:\\photo.bmp")).toBe(true);
  expect(exe.store.get("photo.bmp")).toEqual(newer);
});

test("a file that cannot be read is neither opened, copied nor moved", () => {
  const { vfs, exe, host } = liveDrives();
  const photo = "Z:\\Home\\Pictures\\Photo.bmp";
  host.broken = "read";
  expect(vfs.createFileResult(photo, 0x80000000, 3)).toEqual({ handle: 0, error: 30 });
  expect(vfs.copyFile(photo, "C:\\photo.bmp", 0)).toBe(false);
  expect(vfs.moveFile(photo, "C:\\photo.bmp")).toBe(false);
  expect(exe.store.size).toBe(0);
  expect(host.store.get("Home/Pictures/Photo.bmp")).toEqual(PHOTO);
});

test("a file that cannot be written at its new place stays where it is", () => {
  const { vfs, exe, host } = liveDrives();
  const photo = "Z:\\Home\\Pictures\\Photo.bmp";
  exe.failWrite = true;
  expect(vfs.moveFile(photo, "C:\\photo.bmp")).toBe(false);
  expect(vfs.copyFile(photo, "C:\\photo.bmp", 0)).toBe(false);
  expect(vfs.files.has("c:\\photo.bmp")).toBe(false);
  expect(vfs.files.has(photo.toLowerCase())).toBe(true);
  expect(host.store.get("Home/Pictures/Photo.bmp")).toEqual(PHOTO);
});

test("a file moved to a folder that is not kept stays on the desktop", () => {
  const { vfs, host } = liveDrives();
  const photo = "Z:\\Home\\Pictures\\Photo.bmp";
  expect(vfs.moveFile(photo, "C:\\WINDOWS\\TEMP\\p.bmp")).toBe(true);
  expect(host.store.get("Home/Pictures/Photo.bmp")).toEqual(PHOTO);
});

test("a name is taken when the desktop has it, known to the guest or not", () => {
  const { vfs, exe, host } = liveDrives();
  exe.store.set("late.txt", PHOTO); // put there since the program started
  host.seedFile("Home/Documents/Late.txt", PHOTO); // in a folder never listed
  for (const late of ["C:\\late.txt", "Z:\\Home\\Documents\\Late.txt"]) {
    expect(vfs.createFileResult(late, 0x40000000, 1)).toEqual({ handle: 0, error: 80 });
    expect(vfs.copyFile("Z:\\Home\\Pictures\\Photo.bmp", late, 1)).toBe(false);
  }
  expect(host.store.get("Home/Pictures/Photo.bmp")).toEqual(PHOTO);
});

test("a folder is not deleted as a file, nor while something is in it", () => {
  const { vfs, exe, host } = liveDrives();
  vfs.deleteFile("Z:\\Home\\Pictures");
  vfs.removeDirectory("Z:\\Home\\Pictures");
  expect(host.store.get("Home/Pictures/Photo.bmp")).toEqual(PHOTO);

  vfs.createDirectory("C:\\data");
  exe.store.set("data/late.txt", PHOTO); // the guest does not know of it
  expect(vfs.removeDirectory("C:\\data")).toBe(false);
  expect(exe.store.has("data/late.txt")).toBe(true);

  vfs.deleteFile("Z:\\Home\\Pictures\\Photo.bmp");
  expect(vfs.removeDirectory("Z:\\Home\\Pictures")).toBe(true);
  expect(host.dirSet.has("Home/Pictures")).toBe(false);
});

test("a file is read to its end, whatever size was noted down", () => {
  const { vfs, host } = liveDrives();
  const stat = host.stat.bind(host);
  host.stat = (rel) => {
    const st = stat(rel);
    return st?.type === "file" ? { ...st, size: 2 } : st;
  };
  vfs.createFileResult("Z:\\Home\\Pictures\\Photo.bmp", 0x80000000, 3);
  expect(vfs.files.get("z:\\home\\pictures\\photo.bmp")?.data).toEqual(PHOTO);
});

test("what could not be written is tried again at the end", () => {
  const vfs = makeVfs();
  const client = makeClient();
  const live = wrapVfsWriteThrough(vfs, client);
  client.failWrite = true;
  const h = vfs.createFile("c:\\x.dat", 0, 2);
  vfs.writeFile(h, PHOTO, PHOTO.length);
  vfs.closeHandle(h);
  expect(client.store.has("x.dat")).toBe(false);
  client.failWrite = false;
  live.flush();
  expect(client.store.get("x.dat")).toEqual(PHOTO);
});
