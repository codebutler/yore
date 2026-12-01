// The browser's tree-backed /Home (#2558): live files in OPFS under
// `yorefs/`, Yore metadata in the `yore-files` IndexedDB database. Opt-in
// until the default cutover is decided: localStorage["yore.files.backend"]
// = "tree", or `?yorefs=tree` on the URL. It starts empty and never reads
// or changes the old `yore-vfs` store, so a profile switched back finds its
// old files untouched.

import { readLocalStorage } from "../../../../platform/storage.ts";
import type { UserFsBackend } from "../user-fs-contract.ts";
import { createIdbMetaStore } from "./idb-meta-store.ts";
import { createMirroredMetaStore } from "./mirrored-meta-store.ts";
import { createOpfsTree, createOpfsWriter } from "./opfs-tree.ts";
import type { ByteTree } from "./tree-store.ts";
import { createTreeUserFs, createTreeUserFsStorage } from "./tree-user-fs.ts";

export const TREE_OPFS_ROOT = "yorefs";

/** Whether this page asked for the tree-backed /Home. */
export function treeBackendRequested(): boolean {
  if (readLocalStorage("yore.files.backend") === "tree") return true;
  const search = (globalThis as { location?: { search?: string } }).location?.search ?? "";
  return new URLSearchParams(search).get("yorefs") === "tree";
}

/** A tree whose OPFS directory and writer are opened on first use. A browser
 *  without OPFS fails that use loudly: no silent empty profile. */
function lazyOpfsTree(): ByteTree {
  let opened: Promise<ByteTree> | null = null;
  const open = () =>
    (opened ??= (async () => {
      const storage = (navigator as { storage?: StorageManager }).storage;
      if (!storage?.getDirectory)
        throw new Error("This browser has no private file system for /Home");
      const root = await (
        await storage.getDirectory()
      ).getDirectoryHandle(TREE_OPFS_ROOT, {
        create: true,
      });
      return createOpfsTree(root, [TREE_OPFS_ROOT], await createOpfsWriter());
    })().catch((error: unknown) => {
      opened = null;
      throw error;
    }));
  return {
    stat: async (path) => (await open()).stat(path),
    list: async (path) => (await open()).list(path),
    read: async (path) => (await open()).read(path),
    mkdir: async (path) => (await open()).mkdir(path),
    write: async (path, data, options) => (await open()).write(path, data, options),
    truncate: async (path, size) => (await open()).truncate(path, size),
    move: async (from, to) => (await open()).move(from, to),
    remove: async (path, options) => (await open()).remove(path, options),
  };
}

export function createBrowserTreeUserFs(): UserFsBackend {
  const ownerId = crypto.randomUUID();
  const storage = createTreeUserFsStorage({
    tree: lazyOpfsTree(),
    meta: createMirroredMetaStore(createIdbMetaStore()),
    name: "opfs:yorefs",
    ownerId,
    // One tab owns a profile (#2568): any other session's owner is gone.
    aliveOwners: () => Promise.resolve(new Set([ownerId])),
  });
  return createTreeUserFs(storage);
}
