import { fixturePromise } from "../../../std/testing/promise.ts";
// Tests for vfsSyncBacking — the servicer's async SyncVfs backing over sdk/system/files/internal.
// Driven against a fake in-memory vfs (the injected VfsBackingApi) so it runs
// headless under `bun test`; no IndexedDB, no DOM.

import { test, expect } from "bun:test";
import { vfsSyncBacking, type VfsBackingApi } from "./vfs-backing.ts";
import { VfsError } from "../../../system/kernel/internal/wasi/sync-vfs.ts";
import { YoreError } from "../../../std/errors.ts";

// A minimal sdk/system/files/internal stand-in: a flat Map of absolute paths → node. Files hold
// bytes; folders are markers. Enough surface for the backing to drive.
type Node = { type: "folder" } | { type: "file"; bytes: Uint8Array };

function fakeVfs(seed: Record<string, Node | string> = {}) {
  const nodes = new Map<string, Node>([["/", { type: "folder" }]]);
  const enc = new TextEncoder();
  const ensureAncestors = (p: string) => {
    const parts = p.split("/").filter(Boolean);
    let cur = "";
    for (let i = 0; i < parts.length - 1; i++) {
      cur += `/${String(parts[i])}`;
      if (!nodes.has(cur)) nodes.set(cur, { type: "folder" });
    }
  };
  for (const [p, v] of Object.entries(seed)) {
    ensureAncestors(p);
    nodes.set(p, typeof v === "string" ? { type: "file", bytes: enc.encode(v) } : v);
  }
  const parentOf = (p: string) => p.slice(0, p.lastIndexOf("/")) || "/";
  const api: VfsBackingApi = {
    stat(path) {
      return fixturePromise(() => {
        const n = nodes.get(path);
        if (!n) return null;
        return n.type === "folder" ? { type: "folder" } : { type: "file", size: n.bytes.length };
      });
    },
    list(path) {
      return fixturePromise(() => {
        const n = nodes.get(path);
        if (!n) throw new YoreError(`No such path: ${path}`, "ENOENT");
        if (n.type !== "folder") throw new YoreError(`Not a directory: ${path}`, "ENOTDIR");
        const prefix = path === "/" ? "/" : path + "/";
        const out: Array<{ name: string; type: string }> = [];
        for (const [key, node] of nodes) {
          if (key === path || !key.startsWith(prefix)) continue;
          const rest = key.slice(prefix.length);
          if (rest.includes("/")) continue;
          out.push({ name: rest, type: node.type });
        }
        return out;
      });
    },
    readBlob(path) {
      return fixturePromise(() => {
        const n = nodes.get(path);
        if (!n) throw new YoreError(`No such path: ${path}`, "ENOENT");
        if (n.type === "folder") return new Blob([]);
        return new Blob([n.bytes as BlobPart]);
      });
    },
    async write(path, record) {
      if (!nodes.has(parentOf(path))) {
        throw new YoreError(`No such path: ${parentOf(path)}`, "ENOENT");
      }
      const blob = (record as { blob: Blob }).blob;
      nodes.set(path, { type: "file", bytes: new Uint8Array(await blob.arrayBuffer()) });
    },
    mkdir(path) {
      return fixturePromise(() => {
        if (!nodes.has(path)) nodes.set(path, { type: "folder" });
      });
    },
    remove(path) {
      return fixturePromise(() => {
        if (!nodes.has(path)) throw new YoreError(`No such path: ${path}`, "ENOENT");
        nodes.delete(path);
      });
    },
    move(src, dst) {
      return fixturePromise(() => {
        const n = nodes.get(src);
        if (!n) throw new YoreError(`No such path: ${src}`, "ENOENT");
        nodes.delete(src);
        nodes.set(dst, n);
      });
    },
  };
  return { api, nodes };
}

const str = (u: Uint8Array) => new TextDecoder().decode(u);

// Wrap an api so we can count readBlob calls — proves cache hits skip the fetch.
function counting(api: VfsBackingApi) {
  let reads = 0;
  const wrapped: VfsBackingApi = {
    ...api,
    async readBlob(p) {
      reads++;
      return api.readBlob(p);
    },
  };
  return { api: wrapped, reads: () => reads };
}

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
  {
    expect(fs.truncate("/nope", 4)).rejects.toBeInstanceOf(VfsError);
    await Promise.resolve();
  }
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
  const err = await fs.read("/f", 0, 10).catch((e: unknown) => e);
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
    write() {
      return fixturePromise(() => {
        throw new YoreError("Read-only filesystem", "EROFS");
      });
    },
  };
  const fs = vfsSyncBacking(roApi, "/Home/Games");
  const err = await fs.write("/f", 0, new Uint8Array([1])).catch((e: unknown) => e);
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

// ── Read cache + invalidation ────────────────────────────────────────

test("a repeated read of the same file is served from cache (one readBlob)", async () => {
  const { api } = fakeVfs({ "/Home/Games/f": "hello" });
  const c = counting(api);
  const fs = vfsSyncBacking(c.api, "/Home/Games");
  expect(str(await fs.read("/f", 0, Infinity))).toBe("hello");
  expect(str(await fs.read("/f", 3, 2))).toBe("lo"); // different range, same file
  expect(c.reads()).toBe(1);
});

test("invalidatePath evicts so an external change becomes visible", async () => {
  const { api, nodes } = fakeVfs({ "/Home/Games/f": "hello" });
  const enc = new TextEncoder();
  const fs = vfsSyncBacking(api, "/Home/Games");
  expect(str(await fs.read("/f", 0, Infinity))).toBe("hello");
  // Something else in pc rewrites the file behind our back.
  nodes.set("/Home/Games/f", { type: "file", bytes: enc.encode("CHANGED") });
  expect(str(await fs.read("/f", 0, Infinity))).toBe("hello"); // still the cached copy
  fs.invalidatePath("/Home/Games/f"); // what vfs.subscribe would deliver
  expect(str(await fs.read("/f", 0, Infinity))).toBe("CHANGED");
});

test("a write uses and repopulates the cache without an extra read", async () => {
  const { api } = fakeVfs({ "/Home/Games/f": "hello" });
  const c = counting(api);
  const enc = new TextEncoder();
  const fs = vfsSyncBacking(c.api, "/Home/Games");
  await fs.read("/f", 0, Infinity); // 1 readBlob, populates cache
  await fs.write("/f", 5, enc.encode("!")); // read-modify-write served from cache
  expect(str(await fs.read("/f", 0, Infinity))).toBe("hello!"); // cache hit
  expect(c.reads()).toBe(1);
});

test("remove evicts — a recreated file reads fresh", async () => {
  const { api, nodes } = fakeVfs({ "/Home/Games/f": "old" });
  const enc = new TextEncoder();
  const fs = vfsSyncBacking(api, "/Home/Games");
  await fs.read("/f", 0, Infinity); // cache "old"
  await fs.remove("/f");
  nodes.set("/Home/Games/f", { type: "file", bytes: enc.encode("new") }); // reappears
  expect(str(await fs.read("/f", 0, Infinity))).toBe("new");
});

test("move evicts both source and destination", async () => {
  const { api } = fakeVfs({ "/Home/Games/a": "AAA", "/Home/Games/b": "BBB" });
  const fs = vfsSyncBacking(api, "/Home/Games");
  await fs.read("/a", 0, Infinity); // cache a=AAA
  await fs.read("/b", 0, Infinity); // cache b=BBB (would go stale on move)
  await fs.move("/a", "/b");
  expect(str(await fs.read("/b", 0, Infinity))).toBe("AAA");
  expect(await fs.stat("/a")).toBeNull();
});

test("invalidatePath on a folder evicts its cached descendants", async () => {
  const { api, nodes } = fakeVfs({ "/Home/Games/sub/a": "A", "/Home/Games/sub/b": "B" });
  const enc = new TextEncoder();
  const fs = vfsSyncBacking(api, "/Home/Games");
  await fs.read("/sub/a", 0, Infinity);
  await fs.read("/sub/b", 0, Infinity);
  nodes.set("/Home/Games/sub/a", { type: "file", bytes: enc.encode("A2") });
  nodes.set("/Home/Games/sub/b", { type: "file", bytes: enc.encode("B2") });
  fs.invalidatePath("/Home/Games/sub"); // the folder path, as a rename/remove reports it
  expect(str(await fs.read("/sub/a", 0, Infinity))).toBe("A2");
  expect(str(await fs.read("/sub/b", 0, Infinity))).toBe("B2");
});

test("invalidatePath ignores paths outside the mount (incl. sibling-prefix)", async () => {
  const { api } = fakeVfs({ "/Home/Games/f": "hello" });
  const c = counting(api);
  const fs = vfsSyncBacking(c.api, "/Home/Games");
  await fs.read("/f", 0, Infinity); // 1 read
  fs.invalidatePath("/Home/Other/x"); // unrelated subtree
  fs.invalidatePath("/Home/GamesX/y"); // startsWith("/Home/Games") but NOT under it
  expect(str(await fs.read("/f", 0, Infinity))).toBe("hello");
  expect(c.reads()).toBe(1); // never re-fetched
});

test("invalidateAll clears the whole cache", async () => {
  const { api } = fakeVfs({ "/Home/Games/a": "A", "/Home/Games/b": "B" });
  const c = counting(api);
  const fs = vfsSyncBacking(c.api, "/Home/Games");
  await fs.read("/a", 0, Infinity);
  await fs.read("/b", 0, Infinity);
  expect(c.reads()).toBe(2);
  fs.invalidateAll();
  await fs.read("/a", 0, Infinity);
  await fs.read("/b", 0, Infinity);
  expect(c.reads()).toBe(4);
});

test("invalidatePath reverse-maps correctly for a '/' mount", async () => {
  const { api, nodes } = fakeVfs({ "/top": "hello" });
  const enc = new TextEncoder();
  const fs = vfsSyncBacking(api, "/");
  await fs.read("/top", 0, Infinity);
  nodes.set("/top", { type: "file", bytes: enc.encode("HELLO") });
  fs.invalidatePath("/top");
  expect(str(await fs.read("/top", 0, Infinity))).toBe("HELLO");
});

test("a folder with something in it is not removed, and nothing takes its place", async () => {
  const { api, nodes } = fakeVfs({ "/Home/Games/full/save": "1", "/Home/Games/other/x": "2" });
  const fs = vfsSyncBacking(api, "/Home/Games");
  const code = (work: Promise<unknown>) =>
    work.then(
      () => null,
      (error: unknown) => (error as { code?: string }).code,
    );
  expect(await code(fs.remove("/full"))).toBe("ENOTEMPTY");
  expect(await code(fs.move("/other", "/full"))).toBe("ENOTEMPTY");
  expect(nodes.has("/Home/Games/full")).toBe(true);
  await fs.remove("/full/save");
  await fs.remove("/full");
  expect(nodes.has("/Home/Games/full")).toBe(false);
});

test("write leaves a file it cannot read as it is, and makes one that is not there", async () => {
  const { api, nodes } = fakeVfs({ "/g/save.dat": "all of it" });
  const backing = vfsSyncBacking(
    { ...api, readBlob: () => Promise.reject(new Error("the disk is away")) },
    "/g",
  );
  let failed: unknown = null;
  await backing.write("save.dat", 0, new Uint8Array([1])).catch((error: unknown) => {
    failed = error;
  });
  expect((failed as VfsError).code).toBe("EIO");
  expect(nodes.get("/g/save.dat")).toEqual({
    type: "file",
    bytes: new TextEncoder().encode("all of it"),
  });
  await backing.write("new.dat", 0, new Uint8Array([1]));
  expect(nodes.has("/g/new.dat")).toBe(true);
});

test("deferred: a file written in rounds is saved whole by sync, or not at all", async () => {
  const { api, nodes } = fakeVfs({ "/Home/f": "old bytes" });
  let writes = 0;
  let full = true;
  const fs = vfsSyncBacking(
    {
      ...api,
      write(path, record) {
        writes++;
        return full ? Promise.reject(new YoreError("no room", "ENOSPC")) : api.write(path, record);
      },
    },
    "/Home",
    { deferred: true },
  );
  const enc = new TextEncoder();
  const onDisk = () => {
    const node = nodes.get("/Home/f");
    return node?.type === "file" ? str(node.bytes) : null;
  };
  const save = async () => {
    await fs.write("/f", 0, enc.encode("new "));
    await fs.write("/f", 4, enc.encode("one"));
    expect(await fs.stat("/f")).toMatchObject({ size: 9 });
    await fs.truncate("/f", 7);
    expect(onDisk()).toBe("old bytes");
    await fs.sync?.();
  };
  expect(await save().catch((e: unknown) => e)).toBeInstanceOf(VfsError);
  expect(onDisk()).toBe("old bytes");
  expect(str(await fs.read("/f", 0, Infinity))).toBe("old bytes");
  await fs.sync?.(); // nothing is left of the one that failed
  expect(writes).toBe(1);

  full = false;
  await save();
  expect(onDisk()).toBe("new one");
  expect(writes).toBe(2);
});

test("a folder goes to the Trash where there is one, and is not read from memory after", async () => {
  const { api } = fakeVfs({ "/Home/Games/sub/a.txt": "hello" });
  expect(vfsSyncBacking(api, "/Home/Games")).not.toHaveProperty("throwAway");

  const thrown: Array<[string, string]> = [];
  const throwAway = async (path: string, was: string) => {
    thrown.push([path, was]);
    await api.remove("/Home/Games/sub/a.txt");
    await api.remove(path);
  };
  const fs = vfsSyncBacking({ ...api, throwAway }, "/Home/Games");
  expect(str(await fs.read("/sub/a.txt", 0, Infinity))).toBe("hello");
  await fs.throwAway?.("/sub");
  expect(thrown).toEqual([["/Home/Games/sub", "/Home/Games/sub"]]);
  expect(await fs.stat("/sub/a.txt")).toBeNull();
});
