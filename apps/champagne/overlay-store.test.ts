import { expect, test } from "bun:test";
import { createOverlayStore, type OverlayFiles } from "./overlay-store.ts";
import type { OverlayChange } from "./protocol.ts";

// An in-memory YoreFS: folders and files by path; making a folder or file
// whose parent is missing fails as ENOENT, like the real one.
function fakeFiles(failWrites = new Set<string>()) {
  const folders = new Set<string>(["/Home", "/Home/Library"]);
  const data = new Map<string, Uint8Array | string>();
  const parentOk = (path: string) => {
    const parent = path.slice(0, path.lastIndexOf("/"));
    if (!folders.has(parent)) throw new Error("ENOENT: " + parent);
  };
  const files: OverlayFiles = {
    stat: (path) => Promise.resolve(folders.has(path) || data.has(path) ? {} : null),
    mkdir: (path) => {
      parentOk(path);
      folders.add(path);
      return Promise.resolve();
    },
    remove: (path) => {
      for (const f of folders) if (f === path || f.startsWith(path + "/")) folders.delete(f);
      for (const f of data.keys()) if (f === path || f.startsWith(path + "/")) data.delete(f);
      return Promise.resolve();
    },
    readText: (path) => {
      const value = data.get(path);
      return typeof value === "string"
        ? Promise.resolve(value)
        : Promise.reject(new Error("ENOENT"));
    },
    writeText: (path, text) => {
      parentOk(path);
      data.set(path, text);
      return Promise.resolve();
    },
    readBytes: (path) => {
      const value = data.get(path);
      return value instanceof Uint8Array
        ? Promise.resolve(value)
        : Promise.reject(new Error("ENOENT"));
    },
    writeBytes: (path, bytes) => {
      if (failWrites.delete(path)) return Promise.reject(new Error("storage full"));
      parentOk(path);
      data.set(path, bytes);
      return Promise.resolve();
    },
  };
  return { files, folders, data };
}

const FOLDER = "/Home/Library/champagne";
const dir = (path: string): OverlayChange => ({ path, kind: "dir", mode: 0o755, mtime: 1 });
const file = (path: string, text: string): OverlayChange => ({
  path,
  kind: "file",
  mode: 0o644,
  mtime: 2,
  data: new TextEncoder().encode(text),
});
const gone = (path: string): OverlayChange => ({ path, kind: "delete" });

test("a folder deleted and made again takes the files written into it", async () => {
  const fs = fakeFiles();
  const store = createOverlayStore(fs.files, FOLDER);
  store.apply([dir("/Users"), dir("/Users/a"), file("/Users/a/x", "one")]);
  await store.flush();
  store.apply([gone("/Users/a")]);
  await store.flush();
  store.apply([dir("/Users/a"), file("/Users/a/y", "two")]);
  await store.flush();
  expect(store.pending()).toBe(0);
  expect(fs.data.has(FOLDER + "/Mac/Users/a/y")).toBe(true);
  expect(fs.data.has(FOLDER + "/Mac/Users/a/x")).toBe(false);
  const loaded = await createOverlayStore(fs.files, FOLDER).load();
  expect(loaded.map((c) => c.path)).toEqual(["/Users", "/Users/a", "/Users/a/y"]);
});

test("a change that fails is kept and written later; the rest of its batch is not lost", async () => {
  const fs = fakeFiles(new Set([FOLDER + "/Mac/b"]));
  const store = createOverlayStore(fs.files, FOLDER);
  store.apply([file("/a", "1"), file("/b", "2"), file("/c", "3")]);
  await store.flush();
  // flush retried /b once already; its one failure is spent, so it is written.
  expect(store.pending()).toBe(0);
  expect([...fs.data.keys()].filter((k) => k.includes("/Mac/")).sort()).toEqual([
    FOLDER + "/Mac/a",
    FOLDER + "/Mac/b",
    FOLDER + "/Mac/c",
  ]);
});

test("the index only lists what was written", async () => {
  const fs = fakeFiles(new Set([FOLDER + "/Mac/b"]));
  const store = createOverlayStore(fs.files, FOLDER);
  store.apply([file("/a", "1"), file("/b", "2")]);
  // Before the retry: /b failed, so the saved index must not claim it.
  await new Promise((resolve) => setTimeout(resolve, 20));
  const index = JSON.parse(String(fs.data.get(FOLDER + "/overlay.json"))) as {
    entries: Record<string, unknown>;
  };
  expect(Object.keys(index.entries)).toEqual(["/a"]);
  expect(store.pending()).toBe(1);
  await store.flush();
  expect(store.pending()).toBe(0);
});

test("a newer change supersedes a waiting one, and a deletion its descendants", async () => {
  const fs = fakeFiles(new Set([FOLDER + "/Mac/d/x"]));
  const store = createOverlayStore(fs.files, FOLDER);
  store.apply([dir("/d"), file("/d/x", "old")]);
  store.apply([gone("/d")]);
  await store.flush();
  expect(store.pending()).toBe(0);
  expect(fs.data.has(FOLDER + "/Mac/d/x")).toBe(false);
  expect(await createOverlayStore(fs.files, FOLDER).load()).toEqual([]);
});
