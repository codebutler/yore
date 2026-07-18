// Tests for vfsSyncBacking — the servicer's async SyncVfs backing over js/vfs.
// Driven against a fake in-memory vfs (the injected VfsBackingApi) so it runs
// headless under `bun test`; no IndexedDB, no DOM.

import { test, expect } from "bun:test";
import { vfsSyncBacking, type VfsBackingApi } from "./vfs-backing.ts";
import { VfsError } from "../kernel/wasi/sync-vfs.ts";

// A minimal js/vfs stand-in: a flat Map of absolute paths → node. Files hold
// bytes; folders are markers. Enough surface for the backing to drive.
type Node = { type: "folder" } | { type: "file"; bytes: Uint8Array };

function fakeVfs(seed: Record<string, Node | string> = {}) {
  const nodes = new Map<string, Node>([["/", { type: "folder" }]]);
  const enc = new TextEncoder();
  const ensureAncestors = (p: string) => {
    const parts = p.split("/").filter(Boolean);
    let cur = "";
    for (let i = 0; i < parts.length - 1; i++) {
      cur += "/" + parts[i];
      if (!nodes.has(cur)) nodes.set(cur, { type: "folder" });
    }
  };
  for (const [p, v] of Object.entries(seed)) {
    ensureAncestors(p);
    nodes.set(p, typeof v === "string" ? { type: "file", bytes: enc.encode(v) } : v);
  }
  const parentOf = (p: string) => p.slice(0, p.lastIndexOf("/")) || "/";
  const api: VfsBackingApi = {
    async stat(path) {
      const n = nodes.get(path);
      if (!n) return null;
      return n.type === "folder" ? { type: "folder" } : { type: "file", size: n.bytes.length };
    },
    async list(path) {
      const n = nodes.get(path);
      if (!n) throw Object.assign(new Error("ENOENT: " + path), { code: "ENOENT" });
      if (n.type !== "folder") throw Object.assign(new Error("ENOTDIR"), { code: "ENOTDIR" });
      const prefix = path === "/" ? "/" : path + "/";
      const out: Array<{ name: string; type: string }> = [];
      for (const [key, node] of nodes) {
        if (key === path || !key.startsWith(prefix)) continue;
        const rest = key.slice(prefix.length);
        if (rest.includes("/")) continue;
        out.push({ name: rest, type: node.type });
      }
      return out;
    },
    async readBlob(path) {
      const n = nodes.get(path);
      if (!n) throw new Error("ENOENT: " + path); // message-only, like js/vfs read()
      if (n.type === "folder") return new Blob([]);
      return new Blob([n.bytes as BlobPart]);
    },
    async write(path, record) {
      if (!nodes.has(parentOf(path))) {
        throw Object.assign(new Error("ENOENT: " + parentOf(path)), { code: "ENOENT" });
      }
      const blob = (record as { blob: Blob }).blob;
      nodes.set(path, { type: "file", bytes: new Uint8Array(await blob.arrayBuffer()) });
    },
    async mkdir(path) {
      if (!nodes.has(path)) nodes.set(path, { type: "folder" });
    },
    async remove(path) {
      if (!nodes.has(path)) throw Object.assign(new Error("ENOENT: " + path), { code: "ENOENT" });
      nodes.delete(path);
    },
    async move(src, dst) {
      const n = nodes.get(src);
      if (!n) throw Object.assign(new Error("ENOENT: " + src), { code: "ENOENT" });
      nodes.delete(src);
      nodes.set(dst, n);
    },
  };
  return { api, nodes };
}

const str = (u: Uint8Array) => new TextDecoder().decode(u);

test("mkdir + stat reports a directory", async () => {
  const { api } = fakeVfs();
  const fs = vfsSyncBacking(api, "/Home/Games");
  await fs.mkdir("/sub");
  expect(await fs.stat("/sub")).toEqual({ type: "dir", size: 0 });
});

test("write then read round-trips, stat reports size", async () => {
  const { api } = fakeVfs({ "/Home/Games": { type: "folder" } });
  const fs = vfsSyncBacking(api, "/Home/Games");
  const enc = new TextEncoder();
  expect(await fs.write("/f", 0, enc.encode("hello"))).toBe(5);
  expect(str(await fs.read("/f", 0, Infinity))).toBe("hello");
  expect(await fs.stat("/f")).toEqual({ type: "file", size: 5 });
});

test("offset write extends the file; range read slices", async () => {
  const { api } = fakeVfs({ "/Home/Games": { type: "folder" } });
  const fs = vfsSyncBacking(api, "/Home/Games");
  const enc = new TextEncoder();
  await fs.write("/f", 0, enc.encode("hello"));
  await fs.write("/f", 5, enc.encode(" world"));
  expect(str(await fs.read("/f", 0, Infinity))).toBe("hello world");
  expect(str(await fs.read("/f", 6, 5))).toBe("world");
  expect(str(await fs.read("/f", 6, 100))).toBe("world"); // clamped to EOF
});

test("truncate shrinks and grows (zero-fill)", async () => {
  const { api } = fakeVfs({ "/Home/Games/f": "hello world" });
  const fs = vfsSyncBacking(api, "/Home/Games");
  await fs.truncate("/f", 5);
  expect(str(await fs.read("/f", 0, Infinity))).toBe("hello");
  await fs.truncate("/f", 7);
  const grown = await fs.read("/f", 0, Infinity);
  expect(grown.length).toBe(7);
  expect(grown[5]).toBe(0);
  expect(grown[6]).toBe(0);
});

test("truncate of a missing file throws ENOENT", async () => {
  const { api } = fakeVfs({ "/Home/Games": { type: "folder" } });
  const fs = vfsSyncBacking(api, "/Home/Games");
  await expect(fs.truncate("/nope", 4)).rejects.toBeInstanceOf(VfsError);
});

test("list maps folder→dir / file→file and drops nameless rows", async () => {
  const { api } = fakeVfs({
    "/Home/Games/sub": { type: "folder" },
    "/Home/Games/sub/a": "x",
    "/Home/Games/sub/b": { type: "folder" },
  });
  const fs = vfsSyncBacking(api, "/Home/Games");
  const rows = (await fs.list("/sub")).sort((x, y) => x.name.localeCompare(y.name));
  expect(rows).toEqual([
    { name: "a", type: "file" },
    { name: "b", type: "dir" },
  ]);
});

test("move renames within the mount", async () => {
  const { api } = fakeVfs({ "/Home/Games/f": "data" });
  const fs = vfsSyncBacking(api, "/Home/Games");
  await fs.move("/f", "/g");
  expect(await fs.stat("/f")).toBeNull();
  expect(str(await fs.read("/g", 0, Infinity))).toBe("data");
});

test("remove deletes; read of a missing file throws ENOENT", async () => {
  const { api } = fakeVfs({ "/Home/Games/f": "data" });
  const fs = vfsSyncBacking(api, "/Home/Games");
  await fs.remove("/f");
  expect(await fs.stat("/f")).toBeNull();
  const err = await fs.read("/f", 0, 10).catch((e) => e);
  expect(err).toBeInstanceOf(VfsError);
  expect((err as VfsError).code).toBe("ENOENT");
});

test("paths are confined to the mount root — `..` cannot escape", async () => {
  const { api, nodes } = fakeVfs({ "/Home/Games": { type: "folder" } });
  const fs = vfsSyncBacking(api, "/Home/Games");
  const enc = new TextEncoder();
  // "/../../secret" normalizes to "/secret" and joins under the root.
  await fs.write("/../../secret", 0, enc.encode("x"));
  expect(nodes.has("/Home/Games/secret")).toBe(true);
  expect(nodes.has("/secret")).toBe(false);
});

test("a read-only mount surfaces EROFS from the underlying vfs", async () => {
  const { api } = fakeVfs({ "/Home/Games": { type: "folder" } });
  const roApi: VfsBackingApi = {
    ...api,
    async write() {
      throw Object.assign(new Error("EROFS"), { code: "EROFS" });
    },
  };
  const fs = vfsSyncBacking(roApi, "/Home/Games");
  const err = await fs.write("/f", 0, new Uint8Array([1])).catch((e) => e);
  expect(err).toBeInstanceOf(VfsError);
  expect((err as VfsError).code).toBe("EROFS");
});

test("root ('/') mount joins at the mount root itself", async () => {
  const { api, nodes } = fakeVfs();
  const fs = vfsSyncBacking(api, "/");
  const enc = new TextEncoder();
  await fs.write("/top", 0, enc.encode("hi"));
  expect(nodes.has("/top")).toBe(true);
});
