// Tests for the VFSFS emscripten backend — drives its node_ops/stream_ops the
// way emscripten's FS layer would, against a fake `FS` and a synchronous
// MemVfs client. Proves the op logic (create/read/write/seek/readdir/rename/
// unlink + ENOENT-on-miss); real-engine errno/stream fidelity is verified
// in-browser by the first consumer.

import { test, expect } from "bun:test";
import { createVfsFs, type SyncFsClient } from "./emscripten-vfs-fs.ts";
import { MemVfs, VfsError } from "../../../system/kernel/internal/wasi/sync-vfs.ts";

const S_IFDIR = 0o040000;
const S_IFREG = 0o100000;
const DIR_MODE = S_IFDIR | 0o777;
const FILE_MODE = S_IFREG | 0o666;

// ── Fake emscripten FS ──────────────────────────────────────────────────────
interface TNode {
  parent: TNode | null;
  name: string;
  mode: number;
  id?: number;
  vfsRel?: string;
  node_ops?: unknown;
  stream_ops?: unknown;
}
class FakeErrnoError extends Error {
  errno: number;
  constructor(errno: number) {
    super("errno:" + String(errno));
    this.errno = errno;
  }
}
function fakeFS() {
  let idc = 0;
  return {
    createNode(parent: TNode | null, name: string, mode: number): TNode {
      return { parent, name, mode, id: ++idc };
    },
    isDir: (mode: number) => (mode & 0o170000) === S_IFDIR,
    isFile: (mode: number) => (mode & 0o170000) === S_IFREG,
    ErrnoError: FakeErrnoError,
  };
}

// MemVfs is a synchronous SyncVfs; add `move` to satisfy SyncFsClient.
function client(): SyncFsClient {
  const mem = new MemVfs();
  return {
    stat: (p) => mem.stat(p),
    list: (p) => mem.list(p),
    read: (p, o, l) => mem.read(p, o, l),
    write: (p, o, b) => mem.write(p, o, b),
    truncate: (p, s) => {
      mem.truncate(p, s);
    },
    mkdir: (p) => {
      mem.mkdir(p);
    },
    remove: (p) => {
      mem.remove(p);
    },
    move: (src, dst) => {
      const st = mem.stat(src);
      if (!st) throw new VfsError("ENOENT", src);
      const bytes = mem.read(src, 0, Infinity);
      mem.write(dst, 0, bytes);
      mem.remove(src);
    },
  };
}

// ── Typed views onto the ops the backend hangs off each node ─────────────────
// Directory node ops (lookup/mknod/readdir/rename/unlink/rmdir) vs the file
// node's own getattr/setattr — emscripten dispatches on each NODE's node_ops,
// so a file's size comes from the file node, not its parent dir.
interface DirOps {
  lookup(p: TNode, n: string): TNode;
  mknod(p: TNode, n: string, m: number, d: number): TNode;
  readdir(n: TNode): string[];
  rename(o: TNode, nd: TNode, nn: string): void;
  unlink(p: TNode, n: string): void;
  rmdir(p: TNode, n: string): void;
}
interface FileOps {
  getattr(n: TNode): { size: number; mode: number };
  setattr(n: TNode, a: { mode?: number; size?: number }): void;
}
interface FileStream {
  read(
    s: { node: TNode; position: number },
    b: Uint8Array,
    o: number,
    l: number,
    pos: number,
  ): number;
  write(
    s: { node: TNode; position: number },
    b: Uint8Array,
    o: number,
    l: number,
    pos: number,
  ): number;
  llseek(s: { node: TNode; position: number }, off: number, whence: number): number;
}
const dops = (n: TNode) => n.node_ops as DirOps;
const fops = (n: TNode) => n.node_ops as FileOps;
const fstream = (n: TNode) => n.stream_ops as FileStream;

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (u: Uint8Array) => new TextDecoder().decode(u);

function mountRoot() {
  const fs = createVfsFs(fakeFS(), client());
  const root = fs.mount({}) as TNode;
  return root;
}

// Write via stream_ops; read the whole file back via stream_ops.
function writeFile(node: TNode, bytes: Uint8Array, pos = 0) {
  fstream(node).write({ node, position: pos }, bytes, 0, bytes.length, pos);
}
function readAll(node: TNode, size: number): Uint8Array {
  const buf = new Uint8Array(size);
  const n = fstream(node).read({ node, position: 0 }, buf, 0, size, 0);
  return buf.subarray(0, n);
}

test("mount returns a directory root at vfsRel '/'", () => {
  const root = mountRoot();
  expect(root.vfsRel).toBe("/");
  expect((root.mode & 0o170000) === S_IFDIR).toBe(true);
});

test("mknod + stream write/read round-trips a file; getattr reports size", () => {
  const root = mountRoot();
  const f = dops(root).mknod(root, "cart.tic", FILE_MODE, 0);
  expect(f.vfsRel).toBe("/cart.tic");
  writeFile(f, enc("hello"));
  expect(dec(readAll(f, 64))).toBe("hello");
  expect(fops(f).getattr(f).size).toBe(5);
});

test("offset write extends; range read honors position", () => {
  const root = mountRoot();
  const f = dops(root).mknod(root, "f", FILE_MODE, 0);
  writeFile(f, enc("hello"));
  writeFile(f, enc(" world"), 5);
  expect(dec(readAll(f, 64))).toBe("hello world");
  // read 5 bytes from position 6
  const buf = new Uint8Array(5);
  const n = fstream(f).read({ node: f, position: 6 }, buf, 0, 5, 6);
  expect(dec(buf.subarray(0, n))).toBe("world");
});

test("readdir lists '.'/'..' plus children; nested dirs work", () => {
  const root = mountRoot();
  dops(root).mknod(root, "sub", DIR_MODE, 0);
  const sub = dops(root).lookup(root, "sub");
  expect((sub.mode & 0o170000) === S_IFDIR).toBe(true);
  const child = dops(sub).mknod(sub, "a.tic", FILE_MODE, 0);
  writeFile(child, enc("x"));
  expect(dops(root).readdir(root).sort()).toEqual([".", "..", "sub"]);
  expect(dops(sub).readdir(sub).sort()).toEqual([".", "..", "a.tic"]);
});

test("lookup of a missing name throws ErrnoError(ENOENT)", () => {
  const root = mountRoot();
  let err: unknown;
  try {
    dops(root).lookup(root, "nope");
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(FakeErrnoError);
  expect((err as FakeErrnoError).errno).toBe(2); // ENOENT
});

test("rename moves a file; the old name is gone", () => {
  const root = mountRoot();
  const f = dops(root).mknod(root, "old.tic", FILE_MODE, 0);
  writeFile(f, enc("data"));
  dops(root).rename(f, root, "new.tic");
  expect(f.vfsRel).toBe("/new.tic");
  const moved = dops(root).lookup(root, "new.tic");
  expect(dec(readAll(moved, 64))).toBe("data");
  expect(() => dops(root).lookup(root, "old.tic")).toThrow();
});

test("unlink removes a file", () => {
  const root = mountRoot();
  dops(root).mknod(root, "f", FILE_MODE, 0);
  writeFile(dops(root).lookup(root, "f"), enc("x"));
  dops(root).unlink(root, "f");
  expect(() => dops(root).lookup(root, "f")).toThrow();
});

test("setattr size truncates via the client; llseek SEEK_END uses live size", () => {
  const root = mountRoot();
  const f = dops(root).mknod(root, "f", FILE_MODE, 0);
  writeFile(f, enc("hello world"));
  expect(fstream(f).llseek({ node: f, position: 0 }, 0, 2)).toBe(11); // SEEK_END
  fops(f).setattr(f, { size: 5 });
  expect(dec(readAll(f, 64))).toBe("hello");
  expect(fstream(f).llseek({ node: f, position: 0 }, 0, 2)).toBe(5);
});
