import { describe, expect, test } from "bun:test";
import {
  MIRROR_EXCLUDE,
  guestPathToRel,
  relToGuestPath,
  makeMirrorBridge,
  wrapVfsForMirror,
  type GuestFs,
  type MirrorChange,
} from "./mirror.ts";

// A minimal fake of the vendored VirtualFS: enough surface for the adapter,
// with writeFile mutating the entry's bytes IN PLACE (the reason the adapter
// wraps methods instead of the Map).
function fakeVfs(): GuestFs {
  const files = new Map<string, { data: Uint8Array; attrs: number }>();
  const dirs = new Set<string>(["c:\\", "c:\\windows", "c:\\temp"]);
  const handles = new Map<number, { path: string }>();
  const norm = (p: string) => p.toLowerCase().replace(/\//g, "\\");
  let nextHandle = 1;
  const vfs: GuestFs = {
    files,
    dirs,
    handles,
    _normPath: norm,
    createFile(path) {
      const key = norm(path);
      if (!files.has(key)) files.set(key, { data: new Uint8Array(0), attrs: 0x20 });
      const h = nextHandle++;
      handles.set(h, { path: key });
      return h;
    },
    writeFile(handle, data) {
      const fh = handles.get(handle >>> 0);
      if (!fh) return { ok: false, bytesWritten: 0 };
      const entry = files.get(fh.path)!;
      const grown = new Uint8Array(data.length);
      grown.set(data);
      entry.data = grown; // in place — no Map.set
      return { ok: true, bytesWritten: data.length };
    },
    deleteFile(path) {
      files.delete(norm(path));
      return true;
    },
    moveFile(src, dst) {
      const s = norm(src);
      const d = norm(dst);
      const e = files.get(s);
      if (e) {
        files.set(d, e);
        files.delete(s);
      }
      return true;
    },
    createDirectory(path) {
      dirs.add(norm(path));
      return true;
    },
    removeDirectory(path) {
      dirs.delete(norm(path));
      return true;
    },
  };
  return vfs;
}

describe("path mapping", () => {
  test("guest ↔ rel round-trips", () => {
    expect(guestPathToRel("c:\\sub\\note.txt")).toBe("sub/note.txt");
    expect(relToGuestPath("sub/note.txt")).toBe("c:\\sub\\note.txt");
    expect(guestPathToRel("c:\\note.txt")).toBe("note.txt");
  });

  test("system tree + exe alias are excluded", () => {
    for (const p of [
      "c:\\app.exe",
      "c:\\windows\\system.ini",
      "c:\\temp\\scratch.tmp",
      "c:\\program files\\x\\y.dat",
    ]) {
      expect(MIRROR_EXCLUDE.test(p)).toBe(true);
      expect(guestPathToRel(p)).toBeNull();
    }
    // A real save at the root or a program subdir IS mirrored.
    expect(guestPathToRel("c:\\note.txt")).toBe("note.txt");
    expect(guestPathToRel("c:\\saves\\game1.sav")).toBe("saves/game1.sav");
  });
});

describe("bridge over the guest FS", () => {
  test("reads/writes/removes by rel path", () => {
    const vfs = fakeVfs();
    const b = makeMirrorBridge(vfs);
    expect(b.readFile("x.txt")).toBeNull();
    b.writeFile("x.txt", new Uint8Array([1, 2, 3]));
    expect(Array.from(b.readFile("x.txt")!)).toEqual([1, 2, 3]);
    expect(b.dirExists("windows")).toBe(true);
    b.mkdir("saves");
    expect(b.dirExists("saves")).toBe(true);
    b.removePath("x.txt");
    expect(b.readFile("x.txt")).toBeNull();
  });
});

describe("wrapVfsForMirror emits FsChange for guest mutations", () => {
  test("create + in-place write both surface as write(rel)", () => {
    const vfs = fakeVfs();
    const changes: MirrorChange[] = [];
    wrapVfsForMirror(vfs, (c) => changes.push(c));

    const h = vfs.createFile("C:\\note.txt", 0, 0);
    vfs.writeFile(h, new Uint8Array([65, 66]), 2);
    vfs.writeFile(h, new Uint8Array([67]), 1); // second write, in place

    expect(changes).toEqual([
      { kind: "write", path: "note.txt" },
      { kind: "write", path: "note.txt" },
      { kind: "write", path: "note.txt" },
    ]);
    // The bridge sees the final bytes (proving in-place writes are captured).
    expect(Array.from(makeMirrorBridge(vfs).readFile("note.txt")!)).toEqual([67]);
  });

  test("delete + move + mkdir/rmdir", () => {
    const vfs = fakeVfs();
    const changes: MirrorChange[] = [];
    vfs.createFile("c:\\a.txt", 0, 0);
    wrapVfsForMirror(vfs, (c) => changes.push(c));

    vfs.deleteFile("c:\\a.txt");
    vfs.moveFile("c:\\b.txt", "c:\\c.txt");
    vfs.createDirectory("c:\\saves");
    vfs.removeDirectory("c:\\saves");

    expect(changes).toEqual([
      { kind: "delete", path: "a.txt" },
      { kind: "delete", path: "b.txt" },
      { kind: "write", path: "c.txt" },
      { kind: "write", path: "saves" },
      { kind: "delete", path: "saves" },
    ]);
  });

  test("writes to the system tree are NOT emitted", () => {
    const vfs = fakeVfs();
    const changes: MirrorChange[] = [];
    wrapVfsForMirror(vfs, (c) => changes.push(c));

    const h = vfs.createFile("c:\\windows\\app.ini", 0, 0);
    vfs.writeFile(h, new Uint8Array([1]), 1);
    vfs.createFile("c:\\temp\\scratch", 0, 0);

    expect(changes).toEqual([]);
  });
});
