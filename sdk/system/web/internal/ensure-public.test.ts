import { fixturePromise } from "../../../std/testing/promise.ts";
// ensure-public.test.ts — mkdirp must create /Home/Library/web before Public.
// VFS mkdir is not recursive; a single mkdir(publicRoot()) is what left Serving
// ENOENT until Spin Publish (which uses its own mkdirp).

import { beforeAll, afterAll, describe, expect, test, beforeEach } from "bun:test";
import type { PublicVfs } from "./ensure-public.ts";
import { bindVfsFolders } from "../../testing/internal/folders.ts";

// Services here ask the bound filesystem for their folders.
let releaseFolders: () => void = () => {};
beforeAll(() => {
  releaseFolders = bindVfsFolders();
});
afterAll(() => {
  releaseFolders();
});

const mkdirCalls: string[] = [];
const written: { path: string; payload: Record<string, unknown> }[] = [];
const existing = new Map<string, Record<string, unknown>>();

const vfs: PublicVfs = {
  mkdir: (path: string) => {
    return fixturePromise(() => {
      mkdirCalls.push(path);
      if (existing.has(path)) {
        const err = new Error("EEXIST: already exists");
        throw err;
      }
      existing.set(path, { type: "folder", path });
      return { type: "folder", path };
    });
  },
  stat: (path: string) => {
    return fixturePromise(() => {
      const e = existing.get(path);
      if (!e) throw new Error("ENOENT");
      return e;
    });
  },
  write: (path: string, payload: Record<string, unknown>) => {
    return fixturePromise(() => {
      // Mimic real VFS: parent must exist.
      const parent = path.slice(0, path.lastIndexOf("/")) || "/";
      if (parent !== "/" && !existing.has(parent)) {
        throw new Error("ENOENT: no such directory " + parent);
      }
      written.push({ path, payload });
      existing.set(path, { ...payload, path, name: path.split("/").pop() });
      return existing.get(path);
    });
  },
  appFolderIcon: (icon: string) => ({ kind: "icon", icon }),
};

const { ensurePublicIndex, publicHasIndex } = await import("./ensure-public.ts");
const { publicRoot } = await import("../config.ts");

describe("ensurePublicIndex", () => {
  beforeEach(() => {
    mkdirCalls.length = 0;
    written.length = 0;
    existing.clear();
    // VFS init seeds /Home + /Home/Library — not Web/Public.
    existing.set("/Home", { type: "folder", path: "/Home" });
    existing.set("/Home/Library", { type: "folder", path: "/Home/Library" });
  });

  test("mkdirp creates Web + Public, then writes index.md", async () => {
    const seeded = await ensurePublicIndex({ vfs });
    expect(seeded).toBe(true);
    expect(mkdirCalls).toEqual(["/Home/Library", "/Home/Library/web", "/Home/Library/web/Public"]);
    expect(await publicHasIndex(vfs)).toBe(true);
    expect(written.some((w) => w.path === publicRoot() + "/index.md")).toBe(true);
  });

  test("prefers copying Site index when present", async () => {
    existing.set("/Home/Site", { type: "folder", path: "/Home/Site" });
    existing.set("/Home/Site/index.md", {
      type: "webpage",
      body: "# From Site\n",
      title: "Home",
      path: "/Home/Site/index.md",
      id: "site-id",
    });
    await ensurePublicIndex({ vfs });
    const pub = written.find((w) => w.path === publicRoot() + "/index.md");
    expect(pub?.payload.body).toBe("# From Site\n");
    expect(pub?.payload.id).toBeUndefined();
  });

  test("no-op when Public already has an index", async () => {
    existing.set(publicRoot(), { type: "folder", path: publicRoot() });
    existing.set(publicRoot() + "/index.md", {
      type: "webpage",
      body: "already",
      path: publicRoot() + "/index.md",
    });
    const seeded = await ensurePublicIndex({ vfs });
    expect(seeded).toBe(false);
    expect(written.length).toBe(0);
  });
});

test("public index operations retain the supplied filesystem receiver", async () => {
  existing.clear();
  existing.set("/Home", { type: "folder" });
  existing.set("/Home/Library", { type: "folder" });
  const called = new Set<string>();
  const owned: PublicVfs = {
    mkdir(...args) {
      expect(this).toBe(owned);
      called.add("mkdir");
      return vfs.mkdir(...args);
    },
    stat(...args) {
      expect(this).toBe(owned);
      called.add("stat");
      return vfs.stat(...args);
    },
    write(...args) {
      expect(this).toBe(owned);
      called.add("write");
      return vfs.write(...args);
    },
    appFolderIcon(...args) {
      expect(this).toBe(owned);
      called.add("icon");
      return vfs.appFolderIcon(...args);
    },
  };
  expect(await ensurePublicIndex({ vfs: owned })).toBe(true);
  expect([...called].sort((a, b) => a.localeCompare(b))).toEqual([
    "icon",
    "mkdir",
    "stat",
    "write",
  ]);
});
