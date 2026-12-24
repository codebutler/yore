import { fixturePromise } from "../../sdk/std/testing/promise.ts";
import { expect, test, beforeAll, afterAll } from "bun:test";
import {
  bindFileSystem,
  type FileSystemHost,
} from "../../sdk/system/files/internal/files-binding.ts";
import { bindAppRuntime } from "../../sdk/system/apps.ts";
import type { FileChange } from "../../sdk/system/files.ts";
import { createTreeStore, probesForChildren, type TreeNodeData } from "./places-tree.ts";
import { bindFileServersHost, type FileServer } from "../../sdk/platform/file-servers.ts";
import { propertyAt } from "../../sdk/std/record.ts";
import { bindStorageHost, type KeyValueStorage } from "../../sdk/platform/storage-host.ts";

let unbindStorage = () => {};
beforeAll(() => {
  const local: KeyValueStorage = {
    get: () => null,
    set: () => {},
    delete: () => {},
    clear: () => {},
    entries: () => [],
  };
  unbindStorage = bindStorageHost({ local, session: local, onLocalChange: () => () => {} });
});
afterAll(() => {
  unbindStorage();
});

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

/** The folders that are watched now. */
const watched = new Set<string>();
/** Tells the tree of a change, as the filesystem does. */
let tell: (change: FileChange) => void = () => {};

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
    watch(path: string, changed: typeof tell, options?: { itemsOnly?: boolean }) {
      if (options?.itemsOnly) watched.add(path);
      else tell = changed;
      return { cancel: () => options?.itemsOnly && watched.delete(path) };
    },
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

test("a folder made while its parent is listed is in the tree", async () => {
  let isSlow = false;
  const unbind = bindFakeFolders((path) => (isSlow && path === "/Home/Documents" ? 40 : 1));
  const store = createTreeStore({ onChange: () => {} });
  const before = propertyAt(FOLDERS, "/Home/Documents") ?? [];
  try {
    await store.setCurrentPath("/Home/Documents");
    await settle();
    isSlow = true;
    const opened = store.toggle("/Home/Documents", true);
    await settle(10);
    // (What is being listed was read before.)
    FOLDERS["/Home/Documents"] = ["Made", ...before];
    tell({ path: "/Home/Documents/Made" });
    await opened;
    expect(childLabels(store.roots(), "/Home/Documents")).toEqual(["Wrench"]);
    await settle(500);
    expect(childLabels(store.roots(), "/Home/Documents")).toEqual(["Made", "Wrench"]);
  } finally {
    FOLDERS["/Home/Documents"] = before;
    store.destroy();
    unbind();
  }
});

test("the rows stay while they are listed again, and change all at once", async () => {
  let isSlow = false;
  const unbind = bindFakeFolders(() => (isSlow ? 40 : 1));
  const store = createTreeStore({ onChange: () => {} });
  const before = propertyAt(FOLDERS, "/") ?? [];
  try {
    await store.setCurrentPath("/Home/Documents");
    await settle();
    isSlow = true;
    FOLDERS["/"] = [...before, "Usb"];
    tell({ kind: "mount", path: "/Usb" });
    const seen: unknown[] = [];
    for (let turn = 0; turn < 500; turn++) {
      const now = [childLabels(store.roots(), "/"), childLabels(store.roots(), "/Home")];
      if (JSON.stringify(now) !== JSON.stringify(seen.at(-1))) seen.push(now);
      if (now[0]?.includes("Usb")) break;
      await settle(5);
    }
    const home = ["Desktop", "Documents", "Music"];
    expect(seen).toEqual([
      [before, home],
      [[...before, "Usb"], home],
    ]);
  } finally {
    FOLDERS["/"] = before;
    store.destroy();
    unbind();
  }
});

test("the folders whose items show are watched, until the tree goes", async () => {
  const unbind = bindFakeFolders(() => 1);
  const store = createTreeStore({ onChange: () => {} });
  try {
    await store.setCurrentPath("/Home/Documents");
    await settle();
    expect([...watched].sort()).toEqual(["/", "/Home"]);
  } finally {
    store.destroy();
    unbind();
  }
  expect([...watched]).toEqual([]);
});

test("nothing below /Neighbors is listed to draw a triangle", async () => {
  // Expanding Neighbors with N peers used to list every peer's shares (one
  // network request each) just to decide whether each host had a triangle,
  // and again on every roster change.
  const peers = ["Ada", "Bob", "Cy", "Dee", "Eve"];
  const listed: string[] = [];
  const tree: Record<string, string[]> = {
    ...FOLDERS,
    "/Neighbors": peers,
    ...Object.fromEntries(peers.map((p) => [`/Neighbors/${p}`, ["Shared"]])),
  };
  const entry = (path: string) => ({
    id: path,
    path,
    name: path.slice(path.lastIndexOf("/") + 1),
    type: "folder",
  });
  const unbindFs = bindFileSystem({
    list: (path: string) => {
      listed.push(path);
      return Promise.resolve(
        (tree[path] ?? []).map((n) => entry(path === "/" ? `/${n}` : `${path}/${n}`)),
      );
    },
    stat: (path: string) => Promise.resolve(entry(path)),
    listMounts: () => [{ path: "/Neighbors" }],
    isEjectable: () => false,
    watch: () => ({ cancel() {} }),
    invalidate: () => {},
  } as unknown as FileSystemHost);
  const unbindApps = bindAppRuntime({
    APPS: {},
    iconForType: () => null,
  } as unknown as Parameters<typeof bindAppRuntime>[0]);
  const store = createTreeStore({ onChange: () => {} });
  try {
    await settle(20);
    await store.toggle("/Neighbors", true);
    await settle(20);
    expect(childLabels(store.roots(), "/Neighbors")).toEqual(peers);
    // Every host still has a triangle; none was listed to earn it.
    const neighborRoot = store.roots().find((r) => r.id === "/Neighbors");
    if (!neighborRoot) throw new Error("Neighbors root is missing");
    const hostNodes = neighborRoot.children;
    if (!hostNodes) throw new Error("Neighbors root has no host nodes");
    expect(hostNodes.every((h) => Array.isArray(h.children))).toBe(true);
    expect(listed.filter((p) => p.startsWith("/Neighbors"))).toEqual(["/Neighbors"]);
    // Expanding one host lists that host only.
    await store.toggle("/Neighbors/Bob", true);
    expect(listed.filter((p) => p.startsWith("/Neighbors/"))).toEqual(["/Neighbors/Bob"]);
    expect(probesForChildren("/Neighbors/Bob/Shared")).toBe(false);
    expect(probesForChildren("/Home")).toBe(true);
  } finally {
    store.destroy();
    unbindApps();
    unbindFs();
  }
});

test("a folder that does not say what is in it holds up none of the others", async () => {
  const unbind = bindFakeFolders((path) => (path === "/Home/Music" ? 60_000 : 0));
  const store = createTreeStore({ onChange: () => {} });
  await store.setCurrentPath("/Home/Documents");
  const home = store.roots()[0]?.children?.find(({ id }) => id === "/Home");
  const kids = home?.children ?? [];
  // It may have some.
  expect(kids.map(({ id, children }) => [id, children !== undefined])).toEqual([
    ["/Home/Desktop", false],
    ["/Home/Documents", true],
    ["/Home/Music", true],
  ]);
  store.destroy();
  unbind();
});

test("a server that is offline says so beside its name, and one that answers is gone to", async () => {
  const server = (name: string, state: FileServer["state"]): FileServer => ({
    id: `smb://nas/${name}`,
    what: "server",
    label: `${name} on nas`,
    user: "",
    state,
    path: state === "off" ? null : `/${name} on nas`,
  });
  const servers = [server("papers", "lost"), server("photos", "on")];
  const unbindServers = bindFileServersHost({
    read: () => servers,
    subscribe: () => () => {},
    look: () => () => {},
    folders: () => Promise.resolve([]),
    connect: () => Promise.reject(new Error("nobody asked for that")),
    lookForDevices: () => Promise.resolve(),
    disconnect: () => Promise.resolve(),
    forget: () => Promise.resolve(),
  });
  const entry = (path: string) => ({ id: path, path, name: path.slice(1), type: "folder" });
  const unbindFs = bindFileSystem({
    list: () => Promise.resolve([]),
    stat: (path: string) => Promise.resolve(entry(path)),
    listMounts: () => servers.map(({ path }) => ({ path })),
    isEjectable: () => true,
    watch: () => ({ cancel() {} }),
    invalidate: () => {},
  } as unknown as FileSystemHost);
  const unbindApps = bindAppRuntime({
    APPS: {},
    iconForType: () => null,
  } as unknown as Parameters<typeof bindAppRuntime>[0]);
  const store = createTreeStore({ onChange: () => {} });
  try {
    await settle();
    const row = (id: string) => store.roots().find((each) => each.id === id);
    expect(row("/papers on nas")).toMatchObject({ label: "papers on nas", detail: "offline" });
    expect(row("/photos on nas")?.detail).toBeUndefined();
    // It is back, and nobody had asked it yet.
    expect(await store.activate("/papers on nas")).toBe("/papers on nas");
  } finally {
    store.destroy();
    unbindApps();
    unbindFs();
    unbindServers();
  }
});
