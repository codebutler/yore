import { describe, expect, test } from "bun:test";
import {
  LINUX_ROOT_PATH,
  LINUX_ROOT_SUBPATH,
  folderPolicyForPath,
  folderPolicyForSubPath,
  isLinuxRootPath,
  isLinuxRootSubPath,
} from "./folder-policy.ts";
import { createMemoryByteTree, createMemoryMetaStore } from "./backends/memory-tree-store.ts";
import { createTreeUserFs, createTreeUserFsStorage } from "./backends/tree-user-fs.ts";
import { createVfsInstance } from "./vfs-instance.ts";
import { QUIET_MS } from "./versions-policy.ts";
import {
  holdsProgramData,
  isHiddenBelow,
  isHiddenIn,
  isReservedIn,
  overlapOf,
  sharedPathIn,
} from "../../sharing/internal/reserved.ts";
import { vfsAppDataFolder, vfsFolder } from "./vfs-folders.ts";

describe("folder-wide policy for /Home/Library/linux", () => {
  test("disables versioning, sync, sharing, search indexing, Desktop and Recents under /Home/Library/linux", () => {
    expect(isLinuxRootPath(LINUX_ROOT_PATH)).toBe(true);
    expect(isLinuxRootPath(`${LINUX_ROOT_PATH}/etc/hosts`)).toBe(true);
    expect(isLinuxRootPath("/Home/Library/linux-other")).toBe(false);
    expect(isLinuxRootPath("/Home/Library/Linux")).toBe(false);
    expect(isLinuxRootSubPath(LINUX_ROOT_SUBPATH)).toBe(true);
    expect(isLinuxRootSubPath(`${LINUX_ROOT_SUBPATH}/usr/bin/sh`)).toBe(true);
    expect(isLinuxRootSubPath("/Documents/notes.txt")).toBe(false);

    const linuxPolicy = folderPolicyForPath("/Home/Library/linux/etc/hosts");
    expect(linuxPolicy).toEqual({
      versioning: false,
      sync: false,
      sharing: false,
      searchIndex: false,
      desktopSideEffects: false,
      recents: false,
      guestUnlink: "hard-delete",
      filerDelete: "trash",
    });

    // Ordinary Home paths retain full Yore document features
    const docPolicy = folderPolicyForPath("/Home/Documents/readme.txt");
    expect(docPolicy).toEqual({
      versioning: true,
      sync: true,
      sharing: true,
      searchIndex: true,
      desktopSideEffects: true,
      recents: true,
      guestUnlink: "hard-delete",
      filerDelete: "trash",
    });

    // Neighbor sharing reservation also blocks /Home/Library/linux
    expect(
      isReservedIn("/Home/Library/linux", { folder: vfsFolder, appDataFolder: vfsAppDataFolder }),
    ).toBe(true);
    expect(
      isReservedIn("/Home/Library/linux/etc", {
        folder: vfsFolder,
        appDataFolder: vfsAppDataFolder,
      }),
    ).toBe(true);
  });

  test("a folder that holds every program's data is never given away", () => {
    const folders = { folder: vfsFolder, appDataFolder: vfsAppDataFolder };
    for (const path of ["/", "/Home", "/Home/", "/Home/Library"]) {
      expect(holdsProgramData(path, folders), path).toBe(true);
      expect(isReservedIn(path, folders), path).toBe(true);
    }
    for (const path of ["/Home/Documents", "/Home/Lib", "/Home/Library Books"]) {
      expect(holdsProgramData(path, folders), path).toBe(false);
      expect(isReservedIn(path, folders), path).toBe(false);
    }
    // One program's own folder holds only its own data, but is still never shared.
    expect(holdsProgramData("/Home/Library/cards", folders)).toBe(false);
    expect(isReservedIn("/Home/Library/cards", folders)).toBe(true);
    for (const path of ["//Home", "/Home//Library/", "/Home/Pictures/../Library"])
      expect(holdsProgramData(path, folders), path).toBe(true);
  });

  test("a shared folder is written one way, and one that may not be shared has no spelling that passes", () => {
    const folders = { folder: vfsFolder, appDataFolder: vfsAppDataFolder };
    for (const path of [
      "/Home/Pictures",
      "/Pictures",
      "Pictures",
      "//Pictures/",
      "/Home//Pictures",
    ])
      expect(sharedPathIn(path, folders), path).toBe("/Pictures");
    expect(sharedPathIn("/Home/Pictures/2026", folders)).toBe("/Pictures/2026");
    // A name's own spaces are part of it.
    expect(sharedPathIn("/Home/Library ", folders)).toBe("/Library ");
    for (const path of [
      "",
      "/",
      "/Home",
      "/Home/",
      "/Library",
      "Library",
      "//Library",
      "/Library/cards",
      "/Home//Library",
      "/./Library",
      "/Pictures/../Library",
      "/Trash",
      "/Desktop",
      // Stored as "/Home/Pictures", it would load as the other one.
      "/Home/Home/Pictures",
      "/Home/Home",
    ]) {
      expect(sharedPathIn(path, folders), path).toBeNull();
      expect(isReservedIn(path, folders), path).toBe(true);
    }
  });

  test("a hidden folder, and any folder in one, is never shared", () => {
    const folders = { folder: vfsFolder, appDataFolder: vfsAppDataFolder };
    for (const path of ["/.ssh", "/Home/.ssh", ".config/app", "/Documents/.keys/old"]) {
      expect(isHiddenIn(path, folders), path).toBe(true);
      expect(sharedPathIn(path, folders), path).toBeNull();
    }
    for (const path of ["/Documents", "/a.b", "/Desktop"])
      expect(isHiddenIn(path, folders), path).toBe(false);
    // Only what is below the home folder counts, or else its whole name.
    expect(isHiddenBelow("/srv/.homes/ada/Music", "/srv/.homes/ada")).toBe(false);
    expect(isHiddenBelow("/srv/.keys", "/home/ada")).toBe(true);
  });

  test("of two shared folders, neither is in the other", () => {
    expect(overlapOf("/Documents/Papers", ["/Documents"])).toBe("inside");
    expect(overlapOf("/Documents", ["/Music", "/Documents/Papers"])).toBe("holds");
    expect(overlapOf("/Documents 2", ["/Documents"])).toBeNull();
  });

  test("supports explicit versioning opt-in for guest home or per-record override", () => {
    const optedInSubtree = folderPolicyForPath("/Home/Library/linux/home/user/notes.txt", {
      versioningOptInSubPaths: ["/Library/linux/home"],
    });
    expect(optedInSubtree.versioning).toBe(true);
    expect(optedInSubtree.sync).toBe(false);
    expect(optedInSubtree.sharing).toBe(false);

    const optedInRecord = folderPolicyForSubPath("/Library/linux/home/user/todo.md", {
      recordVersioning: true,
    });
    expect(optedInRecord.versioning).toBe(true);

    const optedOutDoc = folderPolicyForPath("/Home/Documents/scratch.bin", {
      recordVersioning: false,
    });
    expect(optedOutDoc.versioning).toBe(false);
  });

  test("enforces no version capture in userFS for writes, renames, checkpoints and sessions under /Home/Library/linux", async () => {
    let clock = 1_000_000;
    const tree = createMemoryByteTree({}, () => clock);
    const meta = createMemoryMetaStore();
    const storage = createTreeUserFsStorage({ tree, meta, name: "tree:test", now: () => clock });
    const userFs = createTreeUserFs(storage, { now: () => clock });
    const vfs = createVfsInstance({ userFs });
    await vfs.init();

    // Ordinary document in /Home/Documents DOES capture versions
    await vfs.writeText("/Home/Documents/doc.txt", "v1");
    clock += QUIET_MS + 1000;
    await vfs.writeText("/Home/Documents/doc.txt", "v2");
    expect((await vfs.listVersions("/Home/Documents/doc.txt")).length).toBeGreaterThan(0);

    // File under /Home/Library/linux captures ZERO versions across writes, renames,
    // explicit checkpoints, and document sessions (e.g. Text opening /etc/hosts)
    await vfs.mkdir("/Home/Library/linux/etc");
    const created = await vfs.writeText("/Home/Library/linux/etc/hosts", "127.0.0.1 localhost\n");
    clock += QUIET_MS + 1000;
    await vfs.writeText("/Home/Library/linux/etc/hosts", "127.0.0.1 yore\n");
    clock += QUIET_MS + 1000;
    await vfs.move("/Home/Library/linux/etc/hosts", "/Home/Library/linux/etc/hosts.bak");
    const cp = await vfs.checkpoint("/Home/Library/linux/etc/hosts.bak", { label: "manual" });
    expect(cp).toBeNull();

    const session = await vfs.beginSession("/Home/Library/linux/etc/hosts.bak", { app: "text" });
    clock += QUIET_MS + 1000;
    await vfs.writeText("/Home/Library/linux/etc/hosts.bak", "127.0.0.1 yore-edited\n", {
      session: session.id,
    });
    await session.end();

    expect(await vfs.listVersionsById(created.id as string)).toEqual([]);

    // Explicit per-record versioning: true opt-in works inside /Home/Library/linux
    await vfs.mkdir("/Home/Library/linux/home/user");
    const opted = await vfs.write("/Home/Library/linux/home/user/diary.txt", {
      type: "txt",
      body: "day 1",
      versioning: true,
    });
    clock += QUIET_MS + 1000;
    await vfs.write("/Home/Library/linux/home/user/diary.txt", {
      type: "txt",
      body: "day 2",
      versioning: true,
    });
    expect((await vfs.listVersionsById(opted.id as string)).length).toBe(1);

    await vfs.dispose();
  });

  test("Filer deletion moves /Home/Library/linux entries to Trash while direct remove hard-deletes", async () => {
    const tree = createMemoryByteTree();
    const meta = createMemoryMetaStore();
    const storage = createTreeUserFsStorage({ tree, meta, name: "tree:test" });
    const userFs = createTreeUserFs(storage);
    const vfs = createVfsInstance({ userFs });
    await vfs.init();

    await vfs.mkdir("/Home/Library/linux/etc");
    await vfs.writeText("/Home/Library/linux/etc/motd", "welcome");
    const trashed = await vfs.moveToTrash("/Home/Library/linux/etc/motd");
    expect(trashed.startsWith("/Home/Trash/")).toBe(true);
    expect(await vfs.stat("/Home/Library/linux/etc/motd")).toBeNull();
    expect((await vfs.stat(trashed))?.originalPath).toBe("/Home/Library/linux/etc/motd");

    const restored = await vfs.restoreFromTrash(trashed);
    expect(restored).toBe("/Home/Library/linux/etc/motd");
    expect(await vfs.readText(restored)).toBe("welcome");

    // Direct remove hard-deletes without touching Trash
    await vfs.remove("/Home/Library/linux/etc/motd");
    expect(await vfs.stat("/Home/Library/linux/etc/motd")).toBeNull();
    expect(await vfs.list("/Home/Trash")).toEqual([]);

    await vfs.dispose();
  });

  test("preserves case-sensitive filenames and rejects NUL bytes in userFS", async () => {
    const tree = createMemoryByteTree();
    const meta = createMemoryMetaStore();
    const storage = createTreeUserFsStorage({ tree, meta, name: "tree:test" });
    const userFs = createTreeUserFs(storage);
    await userFs.init();
    await userFs.mkdir("/Library");
    await userFs.mkdir("/Library/linux");

    await userFs.write("/Library/linux/Makefile", { type: "file", body: "UPPER" });
    await userFs.write("/Library/linux/makefile", { type: "file", body: "lower" });

    const upper = await userFs.read("/Library/linux/Makefile");
    const lower = await userFs.read("/Library/linux/makefile");
    expect(upper.id).not.toBe(lower.id);
    expect(upper.body).toBe("UPPER");
    expect(lower.body).toBe("lower");

    const writeErr = await userFs
      .write("/Library/linux/bad\0name", { type: "file", body: "x" })
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect(String(writeErr)).toMatch(/EINVAL/);
    const moveErr = await userFs.move("/Library/linux/Makefile", "/Library/linux/bad\0dst").then(
      () => null,
      (error: unknown) => error,
    );
    expect(String(moveErr)).toMatch(/EINVAL/);
    const renameErr = await userFs.renameById(upper.id, { name: "bad\0rename" }).then(
      () => null,
      (error: unknown) => error,
    );
    expect(String(renameErr)).toMatch(/EINVAL/);

    await userFs.dispose();
  });

  test("YoreLink startHost refuses sharing documents under /Home/Library/linux", async () => {
    const { createYoreLink } = await import("../../../net/yorelink/internal/yorelink-doc.ts");
    const collab = createYoreLink<{ path: string }>({
      appId: "test-app",
      scheme: "test",
      createBinding: () => ({}),
    });
    const shareErr = await collab.startHost({ path: "/Home/Library/linux/etc/hosts" }).then(
      () => null,
      (error: unknown) => error,
    );
    expect(String(shareErr)).toMatch(/Folder policy disables YoreLink sharing/);
  });

  test("documents noteDocumentRecent ignores /Home/Library/linux while recording /Home/Documents", async () => {
    const { forgetDocumentRecent, noteDocumentRecent, storedDocumentRecents } =
      await import("../../documents.ts");
    const { bindStorageHost } = await import("../../../platform/storage-host.ts");
    const makeKv = () => {
      const store = new Map<string, string>();
      return {
        get: (k: string) => store.get(k) ?? null,
        set: (k: string, v: string) => {
          store.set(k, v);
        },
        delete: (k: string) => {
          store.delete(k);
        },
        clear: () => {
          store.clear();
        },
        entries: (prefix?: string) =>
          [...store.entries()].filter(([k]) => !prefix || k.startsWith(prefix)),
      };
    };
    const release = bindStorageHost({
      local: makeKv(),
      session: makeKv(),
      onLocalChange: () => () => {},
    });
    try {
      const cfg = {
        appLabel: "TestLinuxRecents",
        ext: ".txt",
        defaultName: "Untitled",
        type: "txt",
      };
      forgetDocumentRecent(cfg);
      noteDocumentRecent(cfg, "/Home/Library/linux/etc/hosts");
      noteDocumentRecent(cfg, "/Home/Documents/notes.txt");
      expect(storedDocumentRecents(cfg)).toEqual(["/Home/Documents/notes.txt"]);
    } finally {
      release();
    }
  });

  test("folder-sync walkLocalTree never descends into /Home/Library/linux", async () => {
    const { walkLocalTree } = await import("../../sync/internal/manifest.ts");
    const { bindFileSystem } = await import("./files-binding.ts");
    const { applicationVfs } = await import("./vfs-instance.ts");

    const tree = createMemoryByteTree();
    const meta = createMemoryMetaStore();
    const storage = createTreeUserFsStorage({ tree, meta, name: "tree:sync" });
    const vfs = createVfsInstance({ userFs: createTreeUserFs(storage) });
    await vfs.init();
    await vfs.mkdir("/Home/Library/linux/etc");
    await vfs.writeText("/Home/Library/linux/etc/hosts", "127.0.0.1");

    const release = bindFileSystem({ ...applicationVfs(vfs), invalidate: vfs.invalidate });
    try {
      const scan = await walkLocalTree("/Home/Library/linux", "peer-a", () => 1);
      expect(scan.entries.size).toBe(0);
    } finally {
      release();
      await vfs.dispose();
    }
  });
});
