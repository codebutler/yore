import { describe, expect, test } from "bun:test";
import type { MountedAfpVolume } from "../../sdk/system/appletalk.ts";
import {
  createAfterTalkStore,
  formatFileSize,
  joinRemotePath,
  parentDirPath,
  type AfterTalkOps,
} from "./store.ts";

function makeOps() {
  let mounts: MountedAfpVolume[] = [];
  let sharing = true;
  let folders = ["/Shared"];
  let held = false;
  const openedInFiler: string[] = [];
  const mountListeners = new Set<(m: readonly MountedAfpVolume[]) => void>();
  const sharingListeners = new Set<(on: boolean) => void>();
  const folderListeners = new Set<(f: readonly string[]) => void>();

  const ops: AfterTalkOps = {
    acquireStation() {
      held = true;
      return Promise.resolve({
        release() {
          held = false;
        },
      });
    },
    discover() {
      return Promise.resolve([
        {
          object: "Quadra 650",
          type: "AFPServer",
          zone: "*",
          net: 65280,
          node: 42,
          socket: 250,
          address: "65280.42",
          isSelf: false,
        },
      ]);
    },
    probe(target) {
      return Promise.resolve({
        target,
        transport: target.includes(":") && !target.startsWith("65280.") ? "dsi" : "appletalk",
        address: target.startsWith("10.") ? target : "65280.42",
        serverName: target.startsWith("10.") ? "Netatalk" : "Quadra 650",
        machineType: "Macintosh",
        afpVersions: ["AFPVersion 2.1"],
        uams: ["No User Authent"],
      });
    },
    listVolumes() {
      return Promise.resolve([{ name: "Macintosh HD", hasPassword: false }]);
    },
    browseDir(_t, _v, path) {
      if (path === "/Docs") {
        return Promise.resolve([
          {
            name: "Guide.txt",
            path: "/Docs/Guide.txt",
            isDir: false,
            size: 512,
            rsrcSize: 0,
            modifiedAt: 1_700_000_000_000,
            createdAt: 1_700_000_000_000,
            macType: "TEXT",
            macCreator: "ttxt",
            mime: "text/plain",
            offspring: 0,
          },
        ]);
      }
      return Promise.resolve([
        {
          name: "Docs",
          path: "/Docs",
          isDir: true,
          size: 0,
          rsrcSize: 0,
          modifiedAt: 1_700_000_000_000,
          createdAt: 1_700_000_000_000,
          macType: "",
          macCreator: "",
          mime: "inode/directory",
          offspring: 1,
        },
      ]);
    },
    readFile: () => Promise.resolve(new TextEncoder().encode("hello")),
    writeFile: () => Promise.resolve(),
    mkdir: () => Promise.resolve(),
    remove: () => Promise.resolve(),
    mount(opts) {
      const rec: MountedAfpVolume = {
        path: `/Volumes/${opts.volume}`,
        server: "Quadra 650",
        address: "65280.42",
        transport: "appletalk",
        volume: opts.volume,
        readOnly: Boolean(opts.readOnly),
        user: opts.user ?? null,
        mountedAt: Date.now(),
      };
      mounts = [...mounts, rec];
      for (const fn of mountListeners) fn(mounts);
      return Promise.resolve(rec);
    },
    unmount(mountPath) {
      const before = mounts.length;
      mounts = mounts.filter((m) => m.path !== mountPath);
      for (const fn of mountListeners) fn(mounts);
      return Promise.resolve(mounts.length < before);
    },
    readVfsBytes: () => Promise.resolve(new Uint8Array([1, 2, 3])),
    writeVfsBytes: () => Promise.resolve(),
    openInFiler(path) {
      openedInFiler.push(path);
      return Promise.resolve();
    },
    getStatus: () => ({
      state: "serving",
      serverName: "Yore Mac",
      address: "65280.129",
      volumes: ["Shared"],
      reason: null,
      macs: [],
    }),
    onStatus: () => () => {},
    getMounts: () => mounts,
    onMounts: (fn) => {
      mountListeners.add(fn);
      return () => {
        mountListeners.delete(fn);
      };
    },
    getFileSharing: () => sharing,
    onFileSharing: (fn) => {
      sharingListeners.add(fn);
      return () => {
        sharingListeners.delete(fn);
      };
    },
    setFileSharing(on) {
      sharing = on;
      for (const fn of sharingListeners) fn(on);
      return Promise.resolve(true);
    },
    getSharedFolders: () => folders,
    onSharedFolders: (fn) => {
      folderListeners.add(fn);
      return () => {
        folderListeners.delete(fn);
      };
    },
    shareFolder(path) {
      folders = [...folders, path];
      for (const fn of folderListeners) fn(folders);
      return Promise.resolve("added");
    },
    unshareFolder(path) {
      folders = folders.filter((f) => f !== path);
      for (const fn of folderListeners) fn(folders);
      return Promise.resolve();
    },
    isLanEnabled: () => true,
    enableLan: () => Promise.resolve(),
  };

  return { ops, openedInFiler, isHeld: () => held };
}

describe("aftertalk store", () => {
  test("path and size helpers", () => {
    expect(formatFileSize(512)).toBe("512 B");
    expect(formatFileSize(2048)).toBe("2.0 KB");
    expect(parentDirPath("/Docs/Guide.txt")).toBe("/Docs");
    expect(parentDirPath("/Docs")).toBe("/");
    expect(joinRemotePath("/", "Notes.txt")).toBe("/Notes.txt");
    expect(joinRemotePath("/Docs", "Notes.txt")).toBe("/Docs/Notes.txt");
  });

  test("activate discovers servers, browses directories, mounts, opens in Filer, and ejects", async () => {
    const { ops, openedInFiler, isHeld } = makeOps();
    const store = createAfterTalkStore(ops);

    await store.activate();
    expect(isHeld()).toBe(true);
    expect(store.servers.get()).toHaveLength(1);
    expect(store.selectedServer.get()?.label).toBe("Quadra 650");
    expect(store.volumes.get().map((v) => v.name)).toEqual(["Macintosh HD"]);
    expect(store.selectedVolume.get()).toBe("Macintosh HD");
    expect(store.entries.get().map((e) => e.name)).toEqual(["Docs"]);

    await store.navigateTo("/Docs");
    expect(store.currentPath.get()).toBe("/Docs");
    expect(store.entries.get().map((e) => e.name)).toEqual(["Guide.txt"]);

    await store.navigateUp();
    expect(store.currentPath.get()).toBe("/");

    const mounted = await store.mountSelectedVolume();
    expect(mounted?.path).toBe("/Volumes/Macintosh HD");
    expect(store.activeMountForSelectedVolume.get()?.path).toBe("/Volumes/Macintosh HD");

    await store.openMountedPath("/Volumes/Macintosh HD");
    expect(openedInFiler).toEqual(["/Volumes/Macintosh HD"]);

    await store.ejectMount("/Volumes/Macintosh HD");
    expect(store.mounts.get()).toHaveLength(0);

    await store.toggleFileSharing(false);
    expect(store.fileSharing.get()).toBe(false);

    store.dispose();
    expect(isHeld()).toBe(false);
  });
});
