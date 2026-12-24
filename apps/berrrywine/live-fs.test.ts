import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
// Live-drive adapter tests (#660): the engine's own VirtualFS over desktops in
// memory, to see what lands on the desktop and what is taken from it.

import { test, expect } from "bun:test";
import { createRequire } from "node:module";
import type { ReplaceAnswer } from "../../sdk/system/kernel/futex.ts";
import { wrapLiveFs, type LiveGuestFs, type DriveClient } from "./live-fs.ts";

// ── The guest's files ────────────────────────────────────────────────────────
// The real vendored VirtualFS, so the hooks are checked against the methods the
// engine actually calls (a fake reproduces only what its author knew about).
const READ_WRITE = 0xc0000000; // GENERIC_READ | GENERIC_WRITE

function loadVirtualFs(): LiveGuestFs {
  const mod: unknown = createRequire(import.meta.url)("../../vendor/berrry-wine/lib/filesystem.js");
  if (typeof mod !== "object" || mod === null || !("VirtualFS" in mod)) {
    throw new Error("filesystem.js exports no VirtualFS");
  }
  const Ctor: unknown = mod.VirtualFS;
  if (typeof Ctor !== "function") throw new Error("VirtualFS is not a constructor");
  return new (Ctor as new () => LiveGuestFs)();
}

// ── The desktop ──────────────────────────────────────────────────────────────
// Case-sensitive ("Documents" against the guest's "documents"), in memory.
type Broken = "read" | "write" | "sync" | "list" | "remove" | undefined;
function makeClient(capacity = 1024): DriveClient & {
  store: Map<string, Uint8Array>;
  dirSet: Set<string>;
  seedFile(rel: string, bytes: Uint8Array): void;
  seedDir(rel: string): void;
  reads: number;
  writeCount: number;
  truncateCount: number;
  /** What fails from now on. `sync`: the disk is full when the file is saved. */
  broken?: Broken;
  /** What was thrown away; null where there is no Trash. */
  trash: string[] | null;
  /** The files the user was asked about, and the answer to all of them. */
  asked: string[];
  answer: ReplaceAnswer;
} {
  const store = new Map<string, Uint8Array>(); // real-case rel → bytes
  const held = new Map<string, Uint8Array>(); // written, and not saved yet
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
    writeCount: 0,
    truncateCount: 0,
    broken: undefined as Broken,
    trash: [] as string[] | null,
    asked: [] as string[],
    answer: "yes" as ReplaceAnswer,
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
      const b = held.get(r) ?? store.get(r);
      return b ? { type: "file" as const, size: b.length } : null;
    },
    list(rel: string) {
      if (self.broken === "list") throw new Error("EIO");
      const dir = relOf(rel);
      if (dir && !dirSet.has(dir)) throw new Error("ENOENT");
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
      self.writeCount++;
      const r = relOf(rel);
      const existing = held.get(r) ?? store.get(r) ?? new Uint8Array(0);
      const out = new Uint8Array(Math.max(existing.length, offset + bytes.length));
      out.set(existing);
      out.set(bytes, offset);
      held.set(r, out);
    },
    sync() {
      const files = [...held];
      held.clear();
      if (self.broken === "sync") throw new Error("ENOSPC");
      for (const [r, bytes] of files) {
        store.set(r, bytes);
        for (let p = parentOf(r); p; p = parentOf(p)) dirSet.add(p);
      }
    },
    truncate(rel: string, size: number) {
      self.truncateCount++;
      const r = relOf(rel);
      const existing = held.get(r) ?? store.get(r) ?? new Uint8Array(0);
      const out = new Uint8Array(size);
      out.set(existing.subarray(0, Math.min(existing.length, size)));
      held.set(r, out);
    },
    remove(rel: string) {
      if (self.broken === "remove") throw new Error("EIO");
      const r = relOf(rel);
      // As the desktop's does: a folder with all that is in it.
      for (const key of store.keys()) if (key.startsWith(`${r}/`)) store.delete(key);
      store.delete(r);
      dirSet.delete(r);
    },
    throwAway(rel: string) {
      if (!self.trash) return false;
      self.remove(rel);
      const r = relOf(rel);
      for (const dir of dirSet) if (dir.startsWith(`${r}/`)) dirSet.delete(dir);
      self.trash.push(r);
      return true;
    },
    mayReplace(rel: string) {
      self.asked.push(relOf(rel));
      return self.answer;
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

// A whole-file create → write → close lands the exact bytes at the rel path.
test("create + write + close writes through to the client", () => {
  const vfs = loadVirtualFs();
  const client = makeClient();
  wrapLiveFs(vfs, { exe: client });

  const h = vfs.createFile("c:\\save.dat", READ_WRITE, 2 /* CREATE_ALWAYS */);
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
  const vfs = loadVirtualFs();
  const client = makeClient(4); // tiny capacity to force chunking
  wrapLiveFs(vfs, { exe: client });

  const big = new Uint8Array(10);
  for (let i = 0; i < 10; i++) big[i] = i + 1;
  const h = vfs.createFile("c:\\big.bin", READ_WRITE, 2);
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

// A save of several rounds that fails leaves what was there, whole or absent,
// so that a second try at the same name is not refused because of the first.
test("a large save that fails leaves the old file, and no new one", () => {
  const vfs = loadVirtualFs();
  const client = makeClient(4);
  client.seedFile("old.bin", new Uint8Array(9).fill(1));
  const live = wrapLiveFs(vfs, { exe: client });
  client.broken = "sync";
  for (const name of ["old.bin", "new.bin"]) {
    const h = vfs.createFile(`c:\\${name}`, READ_WRITE, 2);
    vfs.writeFile(h, new Uint8Array(10).fill(2), 10);
    vfs.closeHandle(h);
  }
  expect(client.store.get("old.bin")).toEqual(new Uint8Array(9).fill(1));
  expect(client.store.has("new.bin")).toBe(false);
  expect(live.flush()).toHaveLength(2);

  client.broken = undefined;
  expect(live.flush()).toEqual([]);
  expect(client.store.get("old.bin")).toEqual(new Uint8Array(10).fill(2));
  expect(client.store.get("new.bin")).toEqual(new Uint8Array(10).fill(2));
});

// A shrinking overwrite truncates so no stale tail survives.
test("shrinking overwrite truncates the tail", () => {
  const vfs = loadVirtualFs();
  const client = makeClient();
  wrapLiveFs(vfs, { exe: client });

  let h = vfs.createFile("c:\\f.txt", READ_WRITE, 2);
  vfs.writeFile(h, new Uint8Array([9, 9, 9, 9, 9, 9]), 6);
  vfs.closeHandle(h);
  // Rewrite shorter.
  h = vfs.createFile("c:\\f.txt", READ_WRITE, 2 /* CREATE_ALWAYS truncates */);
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
  const vfs = loadVirtualFs();
  const client = makeClient();
  // Seed as if importSiblings put it there (in-memory only).
  vfs.files.set("c:\\readme.txt", { data: new Uint8Array([7, 7]), attrs: 0x20 });
  wrapLiveFs(vfs, { exe: client });

  const h = vfs.createFile("c:\\readme.txt", READ_WRITE, 3 /* OPEN_EXISTING */);
  vfs.closeHandle(h);

  expect(client.store.has("readme.txt")).toBe(false);
  expect(client.writeCount).toBe(0);
});

// delete / move / mkdir / rmdir stream straight through.
test("delete, move, mkdir, rmdir write through", () => {
  const vfs = loadVirtualFs();
  const client = makeClient();
  wrapLiveFs(vfs, { exe: client });

  const h = vfs.createFile("c:\\a.txt", READ_WRITE, 2);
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
  expect(client.dirSet.has("sub")).toBe(true);
  vfs.removeDirectory("c:\\sub");
  expect(client.dirSet.has("sub")).toBe(false);
});

// The win98 system tree + exe alias are excluded — never persisted.
test("excluded paths (windows tree, exe alias) are not persisted", () => {
  const vfs = loadVirtualFs();
  const client = makeClient();
  wrapLiveFs(vfs, { exe: client });

  let h = vfs.createFile("c:\\windows\\system\\x.ini", READ_WRITE, 2);
  vfs.writeFile(h, new Uint8Array([1]), 1);
  vfs.closeHandle(h);
  h = vfs.createFile("c:\\app.exe", READ_WRITE, 2);
  vfs.writeFile(h, new Uint8Array([2]), 1);
  vfs.closeHandle(h);

  expect(client.store.size).toBe(0);
  expect(client.writeCount).toBe(0);
});

// A file the guest left open (never closed) is persisted by flush().
test("flush() persists still-open dirty files", () => {
  const vfs = loadVirtualFs();
  const client = makeClient();
  const live = wrapLiveFs(vfs, { exe: client });

  const h = vfs.createFile("c:\\open.log", READ_WRITE, 2);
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
  const vfs = loadVirtualFs();
  const client = makeClient();
  wrapLiveFs(vfs, { exe: client });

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
  const vfs = loadVirtualFs();
  const client = makeClient();
  client.broken = "write";
  wrapLiveFs(vfs, { exe: client });

  const h = vfs.createFile("c:\\x.dat", READ_WRITE, 2);
  const r = vfs.writeFile(h, new Uint8Array([1]), 1);
  expect(r.ok).toBe(true); // in-memory write succeeded
  expect(() => vfs.closeHandle(h)).not.toThrow(); // flush swallowed the failure
});

// ── Z:\ (host /Home) live drive ──────────────────────────────────────────────

// Enumerating Z:\ lists /Home live and injects its entries into the vendored Map.
test("Z: findFirstFile hydrates /Home into the guest Map", () => {
  const vfs = loadVirtualFs();
  const host = makeClient();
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
  const vfs = loadVirtualFs();
  const host = makeClient();
  host.seedFile("Documents/Report.txt", new Uint8Array([10, 20, 30])); // real case
  wrapLiveFs(vfs, { host });

  // Guest opens the lowercase path — resolves to /Home/Documents/Report.txt.
  const h = vfs.createFile("z:\\documents\\report.txt", READ_WRITE, 3 /* OPEN_EXISTING */);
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
  const vfs = loadVirtualFs();
  const host = makeClient(4); // tiny capacity forces multiple reads
  const big = new Uint8Array(10);
  for (let i = 0; i < 10; i++) big[i] = i + 1;
  host.seedFile("big.bin", big);
  wrapLiveFs(vfs, { host });

  vfs.createFile("z:\\big.bin", READ_WRITE, 3);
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
  const vfs = loadVirtualFs();
  const host = makeClient();
  host.seedDir("Programs");
  host.seedFile("note.txt", new Uint8Array([1]));
  wrapLiveFs(vfs, { host });

  expect(vfs.getFileAttributes("z:\\programs")).toBe(0x10); // directory
  expect(vfs.getFileAttributes("z:\\note.txt")).not.toBe(0xffffffff); // exists
  expect(vfs.getFileAttributes("z:\\nope.txt")).toBe(0xffffffff); // absent
});

// A Z: save persists to /Home under the real parent case, no exclusions.
test("Z: write-through persists to /Home (real dir case, no exclusions)", () => {
  const vfs = loadVirtualFs();
  const host = makeClient();
  host.seedDir("Documents");
  host.seedDir("windows"); // a real /Home/windows folder (created by the user)
  wrapLiveFs(vfs, { host });

  // New file in the (real-case) Documents folder.
  let h = vfs.createFile("z:\\documents\\out.txt", READ_WRITE, 2 /* CREATE_ALWAYS */);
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
  h = vfs.createFile("z:\\windows\\ok.txt", READ_WRITE, 2);
  vfs.writeFile(h, new Uint8Array([1]), 1);
  vfs.closeHandle(h);
  expect(host.store.has("windows/ok.txt")).toBe(true);
});

// With both drives, C: and Z: route to their own clients independently.
test("C: and Z: route to separate clients", () => {
  const vfs = loadVirtualFs();
  const exe = makeClient();
  const host = makeClient();
  wrapLiveFs(vfs, { exe, host });

  let h = vfs.createFile("c:\\prog.cfg", READ_WRITE, 2);
  vfs.writeFile(h, new Uint8Array([1]), 1);
  vfs.closeHandle(h);
  h = vfs.createFile("z:\\host.cfg", READ_WRITE, 2);
  vfs.writeFile(h, new Uint8Array([2]), 1);
  vfs.closeHandle(h);

  expect(exe.store.has("prog.cfg")).toBe(true);
  expect(exe.store.has("host.cfg")).toBe(false);
  expect(host.store.has("host.cfg")).toBe(true);
  expect(host.store.has("prog.cfg")).toBe(false);
});

// Winamp lists Amp's songs through its Open dialog (a stub per file), then the
// MIDI plug-in opens one with CreateFileA, which reaches createFileResult.
test("Z: a guest CreateFile open of a listed file reads its real bytes (real VirtualFS)", () => {
  const vfs = loadVirtualFs();
  const host = makeClient();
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
  wrapLiveFs(vfs, { host: makeClient() });
  expect(vfs.driveTypes?.get("z")).toBe(3);
});

// ── What a move, a copy and a delete may take away ───────────────────────────
// Over the real VirtualFS: which of its methods calls which matters here.

const PHOTO = new Uint8Array([1, 2, 3, 4, 5, 6, 7]);

type TestClient = ReturnType<typeof makeClient>;

/** Both drives, with a photo on Z:. `seed` puts there what is on the desktop
 *  from the start; it can also come later, as from another program. */
function liveDrives(seed?: (desktop: { exe: TestClient; host: TestClient }) => void) {
  const vfs = loadVirtualFs();
  const exe = makeClient();
  const host = makeClient(3);
  host.seedFile("Home/Pictures/Photo.bmp", PHOTO);
  seed?.({ exe, host });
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
  exe.broken = "write";
  expect(vfs.moveFile(photo, "C:\\photo.bmp")).toBe(false);
  expect(vfs.copyFile(photo, "C:\\photo.bmp", 0)).toBe(false);
  expect(vfs.files.has("c:\\photo.bmp")).toBe(false);
  expect(vfs.files.has(photo.toLowerCase())).toBe(true);
  expect(host.store.get("Home/Pictures/Photo.bmp")).toEqual(PHOTO);
});

test("a file is not moved to a folder that is not kept", () => {
  const { vfs, host } = liveDrives();
  const photo = "Z:\\Home\\Pictures\\Photo.bmp";
  expect(vfs.moveFile(photo, "C:\\WINDOWS\\TEMP\\p.bmp")).toBe(false);
  expect(vfs.copyFile(photo, "C:\\WINDOWS\\TEMP\\p.bmp")).toBe(true);
  expect(vfs.files.has("c:\\windows\\temp\\p.bmp")).toBe(true);
  // What is not on the desktop anyway moves as it likes.
  expect(vfs.moveFile("C:\\WINDOWS\\TEMP\\p.bmp", "C:\\WINDOWS\\p.bmp")).toBe(true);
  expect(host.store.get("Home/Pictures/Photo.bmp")).toEqual(PHOTO);
});

test("a name is taken when the desktop has it, known to the guest or not", () => {
  const { vfs, host } = liveDrives((desktop) => {
    desktop.exe.seedFile("late.txt", PHOTO); // and not given to the guest
    desktop.host.seedFile("Home/Documents/Late.txt", PHOTO); // in a folder never listed
  });
  for (const late of ["C:\\late.txt", "Z:\\Home\\Documents\\Late.txt"]) {
    expect(vfs.createFileResult(late, 0x40000000, 1)).toEqual({ handle: 0, error: 80 });
    expect(vfs.copyFile("Z:\\Home\\Pictures\\Photo.bmp", late, 1)).toBe(false);
    expect(vfs.moveFileResult("Z:\\Home\\Pictures\\Photo.bmp", late, false)).toBe(183);
  }
  expect(host.store.get("Home/Pictures/Photo.bmp")).toEqual(PHOTO);
});

test("a move replaces what has the new name only when it is asked to", () => {
  const { vfs, exe, host } = liveDrives((desktop) => {
    desktop.exe.seedFile("photo.bmp", new Uint8Array([9]));
    desktop.exe.seedFile("late.bmp", PHOTO); // not given to the guest
  });
  const photo = "Z:\\Home\\Pictures\\Photo.bmp";
  expect(vfs.moveFileResult(photo, "C:\\photo.bmp", false)).toBe(183);
  expect(exe.store.get("photo.bmp")).toEqual(new Uint8Array([9]));
  expect(host.store.get("Home/Pictures/Photo.bmp")).toEqual(PHOTO);
  expect(vfs.moveFileResult(photo, "C:\\photo.bmp", true)).toBe(0);
  expect(exe.store.get("photo.bmp")).toEqual(PHOTO);
  expect(host.store.has("Home/Pictures/Photo.bmp")).toBe(false);
  expect(vfs.moveFileResult("C:\\late.bmp", "C:\\new.bmp", false)).toBe(0);
  expect(exe.store.get("new.bmp")).toEqual(PHOTO);
  expect(vfs.moveFileResult("C:\\none.bmp", "C:\\new.bmp", false)).toBe(2);
});

test("a folder is not deleted as a file, nor while something is in it", () => {
  const { vfs, exe, host } = liveDrives();
  vfs.deleteFile("Z:\\Home\\Pictures");
  vfs.removeDirectory("Z:\\Home\\Pictures");
  expect(host.store.get("Home/Pictures/Photo.bmp")).toEqual(PHOTO);

  vfs.createDirectory("C:\\data");
  exe.seedFile("data/late.txt", PHOTO); // the guest does not know of it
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

test("a file that could not be saved goes by the desktop's name for it", () => {
  const vfs = loadVirtualFs();
  const host = makeClient();
  host.seedFile("Home/Papers/List.txt", PHOTO);
  const live = wrapLiveFs(vfs, { host });
  const { handle } = vfs.createFileResult("z:\\home\\papers\\list.txt", READ_WRITE, 3);
  host.broken = "write";
  vfs.writeFile(handle, new Uint8Array([8]), 1);
  expect(live.flush()).toEqual([{ drive: "z", path: "Home/Papers/List.txt" }]);
});

test("what could not be written is tried again at the end", () => {
  const vfs = loadVirtualFs();
  const client = makeClient();
  const live = wrapLiveFs(vfs, { exe: client });
  client.broken = "write";
  const h = vfs.createFile("c:\\x.dat", 0x40000000, 2);
  vfs.writeFile(h, PHOTO, PHOTO.length);
  expect(vfs.flushFileBuffers(h)).toBe(29); // the program hears of it
  expect(vfs.closeHandle(h)).toBe(false);
  expect(client.store.has("x.dat")).toBe(false);
  expect(live.flush()).toEqual([{ drive: "c", path: "x.dat" }]); // and the user, at the end
  client.broken = undefined;
  expect(live.flush()).toEqual([]);
  expect(client.store.get("x.dat")).toEqual(PHOTO);
});

const MOVE = 1;
const COPY = 2;
const DELETE = 3;
const RENAME = 4;

/** The files of a drive, by the names a guest would use. */
const filesOf = (client: { store: Map<string, Uint8Array> }): string[] =>
  Array.from(client.store.keys(), (rel) => rel.toLowerCase()).sort();

test("a folder the shell moves to the other drive arrives there whole", () => {
  const { vfs, exe, host } = liveDrives();
  exe.seedFile("data/sub/deep.txt", PHOTO); // neither is known to the guest
  exe.seedDir("data/empty");
  expect(vfs.shellFileOperation(MOVE, ["C:\\data"], ["Z:\\Home\\data"], 0)).toBe(0);
  expect(host.store.get("Home/data/sub/deep.txt")).toEqual(PHOTO);
  expect(host.dirSet.has("Home/data/empty")).toBe(true);
  expect(exe.store.size).toBe(0);
  expect(exe.dirSet.size).toBe(0);

  expect(vfs.shellFileOperation(MOVE, ["Z:\\Home\\data"], ["C:\\back"], 0)).toBe(0);
  expect(exe.store.get("back/sub/deep.txt")).toEqual(PHOTO);
  expect(filesOf(host)).toEqual(["home/pictures/photo.bmp"]);
});

test("the shell moves no folder to where nothing is kept", () => {
  const { vfs, exe, host } = liveDrives((desktop) => {
    desktop.host.seedFile("Home/Pictures/2024/Lake.bmp", PHOTO);
  });
  const files = filesOf(host);
  for (const to of ["C:\\Program Files\\Pics", "C:\\WINDOWS\\TEMP\\Pics"]) {
    expect(vfs.shellFileOperation(MOVE, ["Z:\\Home\\Pictures"], [to], 0)).not.toBe(0);
    expect(filesOf(host)).toEqual(files);
  }
  expect(exe.store.size).toBe(0);
});

test("without a folder for C: nothing moves there", () => {
  const vfs = loadVirtualFs();
  const host = makeClient();
  host.seedFile("Home/Pictures/Photo.bmp", PHOTO);
  wrapLiveFs(vfs, { host });
  expect(vfs.shellFileOperation(MOVE, ["Z:\\Home\\Pictures"], ["C:\\Pics"], 0)).not.toBe(0);
  expect(vfs.moveFile("Z:\\Home\\Pictures\\Photo.bmp", "C:\\photo.bmp")).toBe(false);
  expect(host.store.get("Home/Pictures/Photo.bmp")).toEqual(PHOTO);
});

test("a folder the shell renames keeps what is in it", () => {
  const { vfs, host } = liveDrives();
  host.seedFile("Home/Pictures/2024/Lake.bmp", PHOTO); // in a folder never listed
  const renamed = vfs.shellFileOperation(RENAME, ["Z:\\Home\\Pictures"], ["Z:\\Home\\Old"], 0);
  expect(renamed).toBe(0);
  expect(filesOf(host)).toEqual(["home/old/2024/lake.bmp", "home/old/photo.bmp"]);
  expect(host.dirSet.has("Home/Pictures")).toBe(false);
});

test("the shell copies what the guest has not listed", () => {
  const { vfs, exe } = liveDrives((desktop) => {
    desktop.host.seedFile("Home/Pictures/2024/Lake.bmp", PHOTO);
    desktop.host.seedFile("Home/Songs/One.mid", PHOTO);
    desktop.exe.seedDir("songs");
  });
  expect(vfs.shellFileOperation(COPY, ["Z:\\Home\\Pictures"], ["C:\\pics"], 0)).toBe(0);
  expect(exe.store.get("pics/2024/lake.bmp")).toEqual(PHOTO);

  expect(vfs.shellFileOperation(COPY, ["Z:\\Home\\Songs\\*.mid"], ["C:\\songs"], 0)).toBe(0);
  expect(exe.store.get("songs/one.mid")).toEqual(PHOTO);
});

for (const broken of ["list", "read", "write"] as const) {
  test(`the shell takes nothing away when the desktop cannot ${broken}`, () => {
    const { vfs, exe, host } = liveDrives();
    (broken === "write" ? exe : host).broken = broken;
    expect(vfs.shellFileOperation(MOVE, ["Z:\\Home\\Pictures"], ["C:\\pics"], 0)).not.toBe(0);
    expect(host.store.get("Home/Pictures/Photo.bmp")).toEqual(PHOTO);
  });
}

test("a folder the shell deletes goes, unless the desktop refuses", () => {
  const { vfs, host } = liveDrives();
  host.broken = "remove";
  expect(vfs.shellFileOperation(DELETE, ["Z:\\Home\\Pictures"], [], 0)).not.toBe(0);
  host.broken = undefined;
  expect(vfs.shellFileOperation(DELETE, ["Z:\\Home\\Pictures"], [], 0)).toBe(0);
  expect(host.store.size).toBe(0);
  expect(host.dirSet.has("Home/Pictures")).toBe(false);
});

const NOT_THERE = 0xffffffff; // INVALID_FILE_ATTRIBUTES
const TO_TRASH = 0x40; // FOF_ALLOWUNDO
const NO_QUESTIONS = 0x10; // FOF_NOCONFIRMATION

test("a folder the shell deletes with undo goes to the Trash as a whole", () => {
  const { vfs, host } = liveDrives();
  host.seedDir("Home/Pictures/Empty");
  expect(vfs.shellFileOperation(DELETE, ["Z:\\Home\\Pictures"], [], TO_TRASH)).toBe(0);
  expect(host.trash).toEqual(["Home/Pictures"]);
  expect(host.store.size).toBe(0);
  expect(vfs.getFileAttributes("Z:\\Home\\Pictures\\Photo.bmp")).toBe(NOT_THERE);
});

test("what a program wrote into a folder goes to the Trash with it", () => {
  const { vfs, host } = liveDrives();
  const { handle } = vfs.createFileResult("Z:\\Home\\Pictures\\New.txt", READ_WRITE, 2);
  vfs.writeFile(handle, PHOTO, PHOTO.length); // still open
  let had: string[] = [];
  host.throwAway = (rel) => {
    had = filesOf(host);
    host.remove(rel);
    return true;
  };
  expect(vfs.shellFileOperation(DELETE, ["Z:\\Home\\Pictures"], [], TO_TRASH)).toBe(0);
  expect(had).toEqual(["home/pictures/new.txt", "home/pictures/photo.bmp"]);
});

test("a folder is deleted where there is no Trash, or none was asked for", () => {
  for (const flags of [TO_TRASH, 0]) {
    const { vfs, host } = liveDrives();
    if (flags) host.trash = null;
    expect(vfs.shellFileOperation(DELETE, ["Z:\\Home\\Pictures"], [], flags)).toBe(0);
    expect(host.trash ?? []).toEqual([]);
    expect(host.store.size).toBe(0);
  }
});

for (const func of [COPY, MOVE]) {
  const name = func === COPY ? "copies" : "moves";
  const NEW = new Uint8Array([5, 5]);
  const onto = (answer: ReplaceAnswer, flags = 0) => {
    const drives = liveDrives((desktop) => {
      desktop.exe.seedFile("a.txt", NEW);
      desktop.exe.seedFile("b.txt", NEW);
      desktop.host.seedFile("Home/Old/a.txt", PHOTO); // unknown to the guest
      desktop.host.seedFile("Home/Old/b.txt", PHOTO);
    });
    drives.host.answer = answer;
    const from = ["C:\\a.txt", "C:\\b.txt"];
    const error = drives.vfs.shellFileOperation(func, from, ["Z:\\Home\\Old"], flags);
    return { ...drives, error };
  };

  test(`the shell ${name} onto a file only when the user says so`, () => {
    const no = onto("no");
    expect(no.error).toBe(0x75); // cancelled, and the second was not begun
    expect(no.host.asked).toEqual(["Home/Old/a.txt"]);
    expect(no.host.store.get("Home/Old/a.txt")).toEqual(PHOTO);
    expect(no.exe.store.get("a.txt")).toEqual(NEW);

    const yes = onto("yes");
    expect(yes.error).toBe(0);
    expect(yes.host.asked).toEqual(["Home/Old/a.txt", "Home/Old/b.txt"]);
    expect(yes.host.store.get("Home/Old/b.txt")).toEqual(NEW);
  });

  test(`the shell ${name} without a question after Replace All, or when told so`, () => {
    const all = onto("all");
    expect(all.error).toBe(0);
    expect(all.host.asked).toEqual(["Home/Old/a.txt"]);
    expect(all.host.store.get("Home/Old/b.txt")).toEqual(NEW);

    const told = onto("no", NO_QUESTIONS);
    expect(told.error).toBe(0);
    expect(told.host.asked).toEqual([]);
    expect(told.host.store.get("Home/Old/a.txt")).toEqual(NEW);
  });
}

test("a program that replaces a file itself asks no one", () => {
  const { vfs, exe, host } = liveDrives();
  exe.seedFile("new.bmp", new Uint8Array([5]));
  host.answer = "no";
  expect(vfs.copyFile("C:\\new.bmp", "Z:\\Home\\Pictures\\Photo.bmp", false)).toBe(true);
  expect(host.asked).toEqual([]);
});

test("C: a program is told of a file that it was not given", () => {
  const { vfs, exe } = liveDrives((desktop) => {
    desktop.exe.seedFile("Saves/Game1.sav", PHOTO);
  });
  expect(vfs.getFileAttributes("C:\\saves\\game1.sav")).toBe(0x20);
  expect(exe.reads).toBe(0); // the name alone
  expect(vfs.getFileAttributes("C:\\saves")).not.toBe(NOT_THERE);
  expect(vfs.getFileAttributes("C:\\saves\\game2.sav")).toBe(NOT_THERE);
  expect(vfs.findFirstFile("C:\\saves\\game2.sav").handle).toBe(0);
});

test("C: a file that the program was not given is found by name and size, and not read", () => {
  const { vfs, exe } = liveDrives((desktop) => {
    desktop.exe.seedFile("Saves/Game1.sav", PHOTO);
  });
  const found = vfs.findFirstFile("C:\\saves\\game1.sav");
  expect(found.handle).not.toBe(0);
  expect(found.entry).toMatchObject({ name: "game1.sav", size: PHOTO.length, attrs: 0x20 });
  expect(exe.reads).toBe(0);
  expect(vfs.files.has("c:\\saves\\game1.sav")).toBe(false);
  // It opens with its bytes all the same.
  vfs.createFileResult("C:\\saves\\game1.sav", 0x80000000, 3);
  expect(vfs.files.get("c:\\saves\\game1.sav")?.data).toEqual(PHOTO);
});

test("C: a file that the program was not given opens with its bytes", () => {
  const { vfs, exe } = liveDrives((desktop) => {
    desktop.exe.seedFile("Saves/Game1.sav", PHOTO);
    desktop.exe.seedFile("Saves/Game2.sav", PHOTO);
  });
  expect(vfs.createFileResult("C:\\saves\\game1.sav", 0x80000000, 3).handle).not.toBe(0);
  expect(vfs.files.get("c:\\saves\\game1.sav")?.data).toEqual(PHOTO);

  exe.broken = "read";
  const unread = vfs.createFileResult("C:\\saves\\game2.sav", 0x80000000, 3);
  expect(unread).toEqual({ handle: 0, error: 30 }); // not "there is none"
});

test("C: code that came after the start is not given to the program", () => {
  const { vfs } = liveDrives((desktop) => {
    desktop.exe.seedFile("late.dll", new Uint8Array([0x4d, 0x5a, 1, 2]));
  });
  expect(vfs.getFileAttributes("C:\\late.dll")).toBe(0x20); // it is there
  expect(vfs.findFirstFile("C:\\late.dll").handle).not.toBe(0);
  expect(vfs.createFileResult("C:\\late.dll", 0x80000000, 3)).toEqual({ handle: 0, error: 5 });
  expect(vfs.files.has("c:\\late.dll")).toBe(false);
});

const CODE = new Uint8Array([0x4d, 0x5a, 1, 2]);
const OTHER_CODE = new Uint8Array([0x4d, 0x5a, 3]);

/** A folder on C: that got a program after the start, and what the guest has of
 *  code that is not its own. */
function lateCode() {
  const { vfs, exe, host } = liveDrives((desktop) => {
    desktop.exe.seedFile("data/late.dll", CODE);
    desktop.exe.seedFile("data/list.txt", PHOTO);
  });
  const got = () => Array.from(vfs.files).filter(([, { data }]) => data[0] === 0x4d);
  const names = () => Array.from(vfs.files.keys()).filter((path) => path.endsWith(".dll"));
  return { vfs, exe, host, got, names };
}

test("C: code that came later is copied and moved without the program getting it", () => {
  const { vfs, exe, host, got, names } = lateCode();
  expect(vfs.copyFile("C:\\data\\late.dll", "C:\\copy.dll", 1)).toBe(true);
  expect(exe.store.get("copy.dll")).toEqual(CODE);
  expect(vfs.copyFile("C:\\data\\late.dll", "C:\\copy.dll", 1)).toBe(false); // it is there
  expect(vfs.getFileAttributes("C:\\copy.dll")).toBe(0x20);
  expect(vfs.moveFileResult("C:\\copy.dll", "C:\\moved.dll", false)).toBe(0);
  expect(vfs.moveFileResult("C:\\data\\late.dll", "C:\\moved.dll", true)).toBe(0);
  expect(filesOf(exe)).toEqual(["data/list.txt", "moved.dll"]);
  expect(exe.store.get("moved.dll")).toEqual(CODE);
  expect(names()).toEqual([]);
  expect(vfs.createFileResult("C:\\moved.dll", 0x80000000, 3)).toEqual({ handle: 0, error: 5 });

  expect(vfs.moveFile("C:\\moved.dll", "Z:\\Home\\moved.dll")).toBe(true);
  expect(host.store.get("Home/moved.dll")).toEqual(CODE);
  expect(exe.store.has("moved.dll")).toBe(false);
  expect(got()).toEqual([]);
});

test("C: the shell takes code that came later along with its folder", () => {
  const { vfs, exe, got, names } = lateCode();
  expect(vfs.shellFileOperation(COPY, ["C:\\data"], ["C:\\copy"], 0)).toBe(0);
  expect(vfs.shellFileOperation(MOVE, ["C:\\data"], ["C:\\moved"], 0)).toBe(0);
  expect(filesOf(exe)).toEqual([
    "copy/late.dll",
    "copy/list.txt",
    "moved/late.dll",
    "moved/list.txt",
  ]);
  expect(exe.store.get("copy/late.dll")).toEqual(CODE);
  expect(exe.store.get("moved/late.dll")).toEqual(CODE);
  expect(vfs.files.get("c:\\moved\\list.txt")?.data).toEqual(PHOTO);
  expect(got()).toEqual([]);
  expect(names()).toEqual([]);
  expect(vfs.shellFileOperation(DELETE, ["C:\\copy"], [], NO_QUESTIONS)).toBe(0);
  expect(filesOf(exe)).toEqual(["moved/late.dll", "moved/list.txt"]);
});

test("C: a call that names code that came later leaves it out", () => {
  const { vfs, exe, names } = lateCode();
  expect(vfs.createDirectory("C:\\data\\late.dll")).toBe(false);
  expect(vfs.removeDirectory("C:\\data\\late.dll")).toBe(false);
  expect(vfs._shellPathKind("C:\\data\\late.dll")).toBe("file");
  // Where nothing is kept only the program would have it.
  expect(vfs.copyFile("C:\\data\\late.dll", "C:\\WINDOWS\\late.dll", 0)).toBe(false);
  exe.broken = "write";
  expect(vfs.copyFile("C:\\data\\late.dll", "C:\\copy.dll", 0)).toBe(false);
  expect(names()).toEqual([]);
  expect(exe.store.get("data/late.dll")).toEqual(CODE);
});

test("C: code put in the place of the program's own is copied as it is now", () => {
  const vfs = loadVirtualFs();
  const exe = makeClient();
  wrapLiveFs(vfs, { exe });
  vfs.files.set("c:\\plug.dll", { data: CODE, attrs: 0x20 });
  exe.seedFile("plug.dll", CODE);
  expect(vfs.copyFile("C:\\plug.dll", "C:\\same.dll", 0)).toBe(true);
  expect(vfs.files.get("c:\\same.dll")?.data).toEqual(CODE); // its own stays its own

  exe.seedFile("plug.dll", OTHER_CODE);
  expect(vfs.copyFile("C:\\plug.dll", "C:\\same.dll", 0)).toBe(true);
  expect(exe.store.get("same.dll")).toEqual(OTHER_CODE);
  expect(vfs.files.has("c:\\same.dll")).toBe(false);
  expect(vfs.files.get("c:\\plug.dll")?.data).toEqual(CODE);
});

test("C: the program does not write over code put in the place of its own", () => {
  const vfs = loadVirtualFs();
  const exe = makeClient();
  wrapLiveFs(vfs, { exe });
  vfs.files.set("c:\\plug.dll", { data: CODE, attrs: 0x20 });
  exe.seedFile("plug.dll", CODE);
  const own = vfs.createFileResult("C:\\plug.dll", READ_WRITE, 3).handle;
  expect(vfs.writeFile(own, new Uint8Array([0x4d]), 1).ok).toBe(true);
  expect(vfs.flushFileBuffers(own)).toBe(0);

  exe.seedFile("plug.dll", OTHER_CODE);
  expect(vfs.writeFile(own, new Uint8Array([0x5a]), 1)).toMatchObject({ ok: false, error: 5 });
  expect(vfs.closeHandle(own)).toBe(true);
  expect(vfs.createFileResult("C:\\plug.dll", READ_WRITE, 3)).toEqual({ handle: 0, error: 5 });
  expect(vfs.createFileResult("C:\\plug.dll", 0x80000000, 3).handle).not.toBe(0);
  expect(vfs.files.get("c:\\plug.dll")?.data).toEqual(CODE);
  expect(exe.store.get("plug.dll")).toEqual(OTHER_CODE);
});

test("C: a file changed on the desktop is read anew, code excepted", () => {
  const vfs = loadVirtualFs();
  const exe = makeClient();
  const live = wrapLiveFs(vfs, { exe });
  const given = (name: string, bytes: number[]) => {
    vfs.files.set(`c:\\${name}`, { data: new Uint8Array(bytes), attrs: 0x20 });
  };
  const read = (name: string) => {
    vfs.closeHandle(vfs.createFileResult(`C:\\${name}`, 0x80000000, 3).handle);
    return vfs.files.get(`c:\\${name}`)?.data;
  };
  given("list.txt", [1]);
  given("sub\\deep.txt", [1]);
  given("plug.dll", [0x4d, 0x5a, 1]);
  exe.seedFile("List.txt", PHOTO);
  exe.seedFile("sub/deep.txt", PHOTO);
  exe.seedFile("plug.dll", new Uint8Array([0x4d, 0x5a, 2]));
  expect(read("list.txt")).toEqual(new Uint8Array([1])); // not known to be old
  for (const rel of ["List.txt", "sub", "plug.dll"]) live.changed(rel);
  expect(read("list.txt")).toEqual(PHOTO);
  expect(read("sub\\deep.txt")).toEqual(PHOTO);
  expect(read("plug.dll")).toEqual(new Uint8Array([0x4d, 0x5a, 1]));
  const { reads } = exe;
  read("list.txt");
  expect(exe.reads).toBe(reads); // once
});

test("OPEN_ALWAYS empties no file the guest was not given", () => {
  const { vfs, exe, host } = liveDrives((desktop) => {
    desktop.exe.seedFile("Saves/Slot1.dat", PHOTO);
    desktop.host.seedFile("Home/Documents/List.txt", PHOTO); // in a folder never listed
  });
  const opened: Array<[string, () => Uint8Array | undefined]> = [
    ["C:\\saves\\slot1.dat", () => exe.store.get("Saves/Slot1.dat")],
    ["Z:\\Home\\Documents\\List.txt", () => host.store.get("Home/Documents/List.txt")],
  ];
  for (const [path, onDesktop] of opened) {
    const { handle } = vfs.createFileResult(path, READ_WRITE, 4);
    expect(handle).not.toBe(0);
    vfs.writeFile(handle, new Uint8Array([8]), 1);
    expect(vfs.closeHandle(handle)).toBe(true);
    expect(onDesktop()).toEqual(new Uint8Array([8, ...PHOTO.subarray(1)]));
  }
});

test("OPEN_ALWAYS is refused where the file cannot be read, or looked for", () => {
  for (const broken of ["read", "list"] as const) {
    const { vfs, exe, host } = liveDrives((desktop) => {
      desktop.exe.seedFile("data/late.txt", PHOTO);
      desktop.host.seedFile("Home/Documents/List.txt", PHOTO);
    });
    exe.broken = host.broken = broken;
    for (const path of ["C:\\data\\late.txt", "Z:\\Home\\Documents\\List.txt"])
      expect(vfs.createFileResult(path, READ_WRITE, 4)).toEqual({ handle: 0, error: 30 });
  }
});

test("C: a file moves as the desktop has it now", () => {
  const { vfs, exe, host } = liveDrives();
  vfs.files.set("c:\\notes.txt", { data: new Uint8Array([1]), attrs: 0x20 }); // from the start
  exe.seedFile("notes.txt", PHOTO); // edited since
  expect(vfs.moveFile("C:\\notes.txt", "Z:\\Home\\notes.txt")).toBe(true);
  expect(host.store.get("Home/notes.txt")).toEqual(PHOTO);
  expect(exe.store.has("notes.txt")).toBe(false);
});

test("a file that is open to read moves as the desktop has it now", () => {
  const { vfs, exe, host } = liveDrives();
  const photo = "Z:\\Home\\Pictures\\Photo.bmp";
  expect(vfs.createFileResult(photo, 0x80000000, 3).handle).not.toBe(0);
  const newer = new Uint8Array([9, 9, 9, 9]);
  host.seedFile("Home/Pictures/Photo.bmp", newer);
  expect(vfs.moveFile(photo, "C:\\photo.bmp")).toBe(true);
  expect(exe.store.get("photo.bmp")).toEqual(newer);
});

test("a file changed on the desktop is read again when it is opened again", () => {
  const { vfs, host } = liveDrives();
  const photo = "Z:\\Home\\Pictures\\Photo.bmp";
  vfs.closeHandle(vfs.createFileResult(photo, 0x80000000, 3).handle);
  host.seedFile("Home/Pictures/Photo.bmp", new Uint8Array([9, 9, 9, 9]));
  const { handle } = vfs.createFileResult(photo, READ_WRITE, 3);
  vfs.writeFile(handle, new Uint8Array([8]), 1);
  expect(vfs.closeHandle(handle)).toBe(true);
  expect(host.store.get("Home/Pictures/Photo.bmp")).toEqual(new Uint8Array([8, 9, 9, 9]));
});

test("a write goes into the file as the desktop has it, not as it was opened", () => {
  const { vfs, exe, host } = liveDrives((desktop) => {
    desktop.exe.seedFile("notes.txt", PHOTO);
  });
  vfs.files.set("c:\\notes.txt", { data: PHOTO.slice(), attrs: 0x20 }); // given at the start
  const newer = new Uint8Array([9, 9, 9, 9]);
  const opened: Array<[string, typeof exe, string]> = [
    ["Z:\\Home\\Pictures\\Photo.bmp", host, "Home/Pictures/Photo.bmp"],
    ["C:\\notes.txt", exe, "notes.txt"],
  ];
  for (const [path, drive, rel] of opened) {
    const { handle } = vfs.createFileResult(path, READ_WRITE, 3);
    drive.seedFile(rel, newer);
    vfs.writeFile(handle, new Uint8Array([8]), 1);
    vfs.writeFile(handle, new Uint8Array([7]), 1);
    expect(vfs.closeHandle(handle)).toBe(true);
    expect(drive.store.get(rel)).toEqual(new Uint8Array([8, 7, 9, 9]));
  }
});

// UnmapViewOfFile and FlushViewOfFile put a view's bytes into the file's, and call
// no method of the VirtualFS.
const MAPPED = new Uint8Array([6, 6, 6]);
const mapped: Array<[string, (vfs: LiveGuestFs, handle: number) => unknown, number[]]> = [
  ["closes", () => undefined, [6, 6, 6, 4, 5, 6, 7]],
  ["writes", (vfs, h) => vfs.writeFile(h, new Uint8Array([8]), 1), [8, 6, 6, 4, 5, 6, 7]],
  ["cuts the file", (vfs, h) => vfs.setEndOfFileResult(h), []],
];
for (const [then, act, expected] of mapped) {
  test(`what a program writes through a mapped view is saved when it ${then}`, () => {
    const { vfs, host } = liveDrives();
    const photo = "Z:\\Home\\Pictures\\Photo.bmp";
    const { handle } = vfs.createFileResult(photo, READ_WRITE, 3);
    vfs.files.get(photo.toLowerCase())?.data.set(MAPPED);
    act(vfs, handle);
    expect(vfs.closeHandle(handle)).toBe(true);
    expect(host.store.get("Home/Pictures/Photo.bmp")).toEqual(new Uint8Array(expected));
  });
}

test("a mapped view that outlives its file handle is saved by the next move, or the end", () => {
  const vfs = loadVirtualFs();
  const exe = makeClient();
  const host = makeClient();
  host.seedFile("Home/a.dat", PHOTO);
  host.seedFile("Home/b.dat", PHOTO);
  const live = wrapLiveFs(vfs, { exe, host });
  for (const name of ["a", "b"]) {
    const { handle } = vfs.createFileResult(`Z:\\Home\\${name}.dat`, READ_WRITE, 3);
    vfs.closeHandle(handle);
    vfs.files.get(`z:\\home\\${name}.dat`)?.data.set(MAPPED);
  }
  const expected = new Uint8Array([...MAPPED, ...PHOTO.subarray(3)]);
  expect(vfs.moveFile("Z:\\Home\\a.dat", "Z:\\Home\\c.dat")).toBe(true);
  expect(host.store.get("Home/c.dat")).toEqual(expected);
  expect(live.flush()).toEqual([]);
  expect(host.store.get("Home/b.dat")).toEqual(expected);
});

test("a file that cannot be read again is not written over", () => {
  const { vfs, host } = liveDrives();
  const { handle } = vfs.createFileResult("Z:\\Home\\Pictures\\Photo.bmp", READ_WRITE, 3);
  host.broken = "read";
  expect(vfs.writeFile(handle, new Uint8Array([8]), 1).ok).toBe(false);
  expect(vfs.setEndOfFileResult(handle)).not.toBe(0);
  vfs.closeHandle(handle);
  expect(host.store.get("Home/Pictures/Photo.bmp")).toEqual(PHOTO);
});

test("a file moved while it is open is written at its new place", () => {
  const { vfs, exe, host } = liveDrives();
  const photo = "Z:\\Home\\Pictures\\Photo.bmp";
  const { handle } = vfs.createFileResult(photo, READ_WRITE, 3);
  expect(vfs.moveFile(photo, "C:\\photo.bmp")).toBe(true);
  vfs.writeFile(handle, new Uint8Array([8]), 1);
  expect(vfs.closeHandle(handle)).toBe(true);
  expect(exe.store.get("photo.bmp")).toEqual(new Uint8Array([8, ...PHOTO.subarray(1)]));
  expect(filesOf(host)).toEqual([]);
});

test("a file that is written over keeps its place on the desktop", () => {
  const { vfs, host } = liveDrives((desktop) => {
    desktop.host.seedFile("Home/Pictures/Lake.bmp", new Uint8Array(20));
  });
  let moved = 0;
  host.move = () => {
    moved++;
  };
  expect(vfs.moveFile("Z:\\Home\\Pictures\\Photo.bmp", "Z:\\Home\\Pictures\\Lake.bmp")).toBe(true);
  expect(moved).toBe(0); // so its earlier versions are still its own
  expect(host.store.get("Home/Pictures/Lake.bmp")).toEqual(PHOTO);
  expect(host.store.has("Home/Pictures/Photo.bmp")).toBe(false);
});

test("what the desktop does not delete is not said to be gone", () => {
  const { vfs, host } = liveDrives((desktop) => {
    desktop.host.seedDir("Home/Empty");
  });
  host.broken = "remove";
  expect(vfs.deleteFile("Z:\\Home\\Pictures\\Photo.bmp")).toBe(false);
  expect(vfs.removeDirectory("Z:\\Home\\Empty")).toBe(false);
  expect(vfs.getFileAttributes("Z:\\Home\\Pictures\\Photo.bmp")).toBe(0x20);
  expect(vfs.getFileAttributes("Z:\\Home\\Empty")).toBe(0x10);
});

test("a file cut short is saved so", () => {
  const { vfs, host } = liveDrives();
  const photo = "Z:\\Home\\Pictures\\Photo.bmp";
  const { handle } = vfs.createFileResult(photo, READ_WRITE, 3);
  expect(vfs.setEndOfFileResult(handle)).toBe(0); // at its start
  expect(vfs.closeHandle(handle)).toBe(true);
  expect(host.store.get("Home/Pictures/Photo.bmp")).toEqual(new Uint8Array(0));
});

test("a file renamed on the desktop is not made twice", () => {
  const { vfs, host } = liveDrives();
  host.seedFile("Home/Pictures/PHOTO.BMP", PHOTO);
  host.store.delete("Home/Pictures/Photo.bmp");
  vfs.findFirstFile("Z:\\Home\\Pictures\\*");
  const { handle } = vfs.createFileResult("Z:\\Home\\Pictures\\photo.bmp", 0x40000000, 2);
  vfs.closeHandle(handle);
  expect(Array.from(host.store.keys())).toEqual(["Home/Pictures/PHOTO.BMP"]);
});
