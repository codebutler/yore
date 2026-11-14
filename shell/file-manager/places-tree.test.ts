import { fixturePromise } from "../../sdk/std/testing/promise.ts";
import { expect, test } from "bun:test";
import {
  bindFileSystem,
  type FileSystemHost,
} from "../../sdk/system/files/internal/files-binding.ts";
import { bindAppRuntime } from "../../sdk/system/apps.ts";
import { createTreeStore, type TreeNodeData } from "./places-tree.ts";
import { propertyAt } from "../../sdk/std/record.ts";

// A tiny folder tree served with a delay per listing, so the store's boot
// rebuild and an immediate setCurrentPath overlap the way they do when the
// file picker or Filer opens on a deep folder.
const FOLDERS: Record<string, string[]> = {
  "/": ["Apps", "Home", "System"],
  "/Apps": [],
  "/System": [],
  "/Home": ["Desktop", "Documents", "Music"],
  "/Home/Desktop": [],
  "/Home/Music": [],
  "/Home/Documents": ["Wrench"],
  "/Home/Documents/Wrench": [],
};

function bindFakeFolders(delay: (path: string) => number): () => void {
  const entry = (path: string) => ({
    id: path,
    path,
    name: path.slice(path.lastIndexOf("/") + 1),
    type: "folder",
  });
  const host = {
    list: (path: string) =>
      new Promise((resolve, reject) => {
        const names = propertyAt(FOLDERS, path);
        setTimeout(() => {
          if (names) resolve(names.map((n) => entry(path === "/" ? `/${n}` : `${path}/${n}`)));
          else reject(new Error(`ENOENT ${path}`));
        }, delay(path));
      }),
    stat: (path: string) => fixturePromise(() => entry(path)),
    listMounts: () => [],
    isEjectable: () => false,
    watch: () => ({ cancel() {} }),
    invalidate: () => {},
  };
  const unbindFs = bindFileSystem(host as unknown as FileSystemHost);
  const unbindApps = bindAppRuntime({
    APPS: {},
    iconForType: () => null,
  } as unknown as Parameters<typeof bindAppRuntime>[0]);
  return () => {
    unbindApps();
    unbindFs();
  };
}

function childLabels(nodes: readonly TreeNodeData[], id: string): string[] | undefined {
  for (const node of nodes) {
    if (node.id === id) return node.children?.map((c) => c.label);
    const found = node.children && childLabels(node.children, id);
    if (found) return found;
  }
  return undefined;
}

async function settle(ms = 80): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

test("a reveal that overlaps the boot rebuild still shows the revealed folders' children", async () => {
  // The rebuild's listing of "/" lands AFTER the reveal's, so it replaces the
  // node the reveal loaded "/Home" into (the Save a Copy picker showed an
  // expanded Home with no children until something else rebuilt the tree).
  let rootListings = 0;
  const unbind = bindFakeFolders((path) => (path === "/" ? (rootListings++ === 0 ? 20 : 1) : 1));
  const store = createTreeStore({ onChange: () => {} });
  try {
    await store.setCurrentPath("/Home/Documents/Wrench");
    await settle();
    const roots = store.roots();
    expect([...store.expanded()].sort()).toEqual(["/", "/Home", "/Home/Documents"]);
    expect(childLabels(roots, "/")).toEqual(["Apps", "Home", "System"]);
    expect(childLabels(roots, "/Home")).toEqual(["Desktop", "Documents", "Music"]);
    expect(childLabels(roots, "/Home/Documents")).toEqual(["Wrench"]);
  } finally {
    store.destroy();
    unbind();
  }
});

test("expanding a folder while a rebuild runs keeps its children", async () => {
  const unbind = bindFakeFolders((path) => (path === "/" ? 15 : 3));
  const store = createTreeStore({ onChange: () => {} });
  try {
    await store.toggle("/Home", true);
    await settle();
    expect(childLabels(store.roots(), "/Home")).toEqual(["Desktop", "Documents", "Music"]);
  } finally {
    store.destroy();
    unbind();
  }
});
