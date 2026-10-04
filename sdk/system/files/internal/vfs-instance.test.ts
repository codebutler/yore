import { bindFileSystem } from "./files-binding.ts";
import { notifyChange } from "./changes.ts";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";

import { followById } from "../follow.ts";
import { createNativeSqliteUserFs } from "./backends/native-sqlite-user-fs.ts";
import { createNativeVfs } from "./native-vfs.ts";
import { createVfsInstance, type BackendFs, type VfsCatalog } from "./vfs-instance.ts";

const catalog = Object.freeze({
  fixture: Object.freeze({
    label: "Fixture",
    kind: "app",
    category: "app",
    module: async () => ({}),
  }),
}) satisfies VfsCatalog;

test("two native VFS instances isolate mounts, records, subscriptions, and disposal", async () => {
  const firstRoot = mkdtempSync(join(tmpdir(), "yore-vfs-instance-a-"));
  const secondRoot = mkdtempSync(join(tmpdir(), "yore-vfs-instance-b-"));
  const first = createNativeVfs({ rootDirectory: firstRoot, catalog });
  const second = createNativeVfs({ rootDirectory: secondRoot, catalog });
  const firstEvents: unknown[] = [];
  const secondEvents: unknown[] = [];
  try {
    await Promise.all([first.init(), second.init()]);
    expect(first.listMounts().map(({ path }) => path)).toEqual(["/Home", "/Apps", "/System"]);
    expect(second.listMounts().map(({ path }) => path)).toEqual(["/Home", "/Apps", "/System"]);
    expect((await first.list("/Apps")).map(({ name }) => name)).toContain("Fixture.app");

    first.watch("/Home", (event) => firstEvents.push(event));
    second.watch("/Home", (event) => secondEvents.push(event));
    const firstRecord = await first.write("/Home/Documents/isolation.txt", {
      type: "file",
      body: "first",
    });
    expect(await second.stat("/Home/Documents/isolation.txt")).toBeNull();
    expect(firstEvents).toHaveLength(1);
    expect(secondEvents).toHaveLength(0);

    const followed: unknown[] = [];
    let resolveFollow!: () => void;
    const followObserved = new Promise<void>((resolve) => {
      resolveFollow = resolve;
    });
    const unfollow = followById(first, firstRecord.id, {
      onChange: (entry) => {
        followed.push(entry);
        resolveFollow();
      },
    });
    await second.write("/Home/Documents/isolation.txt", { type: "file", body: "second" });
    expect(followed).toHaveLength(0);
    await first.writeById(firstRecord.id, { type: "file", body: "updated" });
    await followObserved;
    expect(followed).toHaveLength(1);
    unfollow();

    const firstWriter = await first.openWrite("/Home/Documents/live.bin", {
      deferPersistence: true,
    });
    const secondWriter = await second.openWrite("/Home/Documents/live.bin", {
      deferPersistence: true,
    });
    await firstWriter.write(new Uint8Array([1, 2, 3]));
    await secondWriter.write(new Uint8Array([4]));
    expect((await first.stat("/Home/Documents/live.bin"))?.size).toBe(3);
    expect((await second.stat("/Home/Documents/live.bin"))?.size).toBe(1);
    await Promise.all([firstWriter.close(), secondWriter.close()]);

    const firstDisposal = first.dispose();
    expect(first.dispose()).toBe(firstDisposal);
    await firstDisposal;
    expect(() => first.stat("/Home")).toThrow("VFS instance is disposed");
    expect((await second.read("/Home/Documents/isolation.txt")).body).toBe("second");
  } finally {
    await first.dispose().catch(() => {});
    await second.dispose().catch(() => {});
  }
});

test("public exports use the explicitly bound original browser instance", async () => {
  const browser = { ...(await import("../../files.ts")), ...(await import("./browser-files.ts")) };
  const release = bindFileSystem(await import("./browser-file-operations.ts"));
  try {
    expect({
      frozen: Object.isFrozen(browser.vfs),
      hasInit: "init" in browser.vfs,
      hasDispose: "dispose" in browser.vfs,
      statIdentity: browser.vfs.stat === browser.vfs.stat,
    }).toEqual({ frozen: true, hasInit: false, hasDispose: false, statIdentity: true });
    expect(browser.listMounts()).toEqual([
      { path: "/Home", backend: "userFS", writable: "yes" },
      { path: "/Apps", backend: "staticFs", writable: "no" },
      { path: "/System", backend: "staticFs", writable: "no" },
      { path: "/Neighbors", backend: "netFS", writable: "partial" },
    ]);
    const events: unknown[] = [];
    const unsubscribe = browser.watch("/Home", (event) => events.push(event));
    notifyChange("/Home/Desktop", { kind: "browser-regression" });
    unsubscribe.cancel();
    expect(events).toEqual([{ path: "/Home/Desktop", kind: "browser-regression" }]);
  } finally {
    release();
  }
});

test("dispose drains an admitted readURL before revoking its late object URL", async () => {
  const rootDirectory = mkdtempSync(join(tmpdir(), "yore-vfs-instance-late-url-"));
  const baseUserFs = createNativeSqliteUserFs({ rootDirectory });
  let delayStat = false;
  let statEntered!: () => void;
  const entered = new Promise<void>((resolve) => {
    statEntered = resolve;
  });
  let releaseStat!: () => void;
  const statReleased = new Promise<void>((resolve) => {
    releaseStat = resolve;
  });
  const userFs = {
    ...baseUserFs,
    async stat(path: string) {
      if (delayStat && path === "/Documents/late-url.bin") {
        statEntered();
        await statReleased;
      }
      return baseUserFs.stat(path);
    },
  };
  const instance = createVfsInstance({ userFs, catalog });
  let url: string | null = null;
  try {
    await instance.init();
    await instance.write("/Home/Documents/late-url.bin", {
      type: "file",
      blob: new Blob(["late-owned-url"]),
    });
    delayStat = true;
    const read = instance.readURL("/Home/Documents/late-url.bin");
    await entered;
    const disposal = instance.dispose();
    releaseStat();
    url = await read;
    await disposal;
    await expect(fetch(url)).rejects.toThrow();
  } finally {
    releaseStat();
    await instance.dispose().catch(() => {});
    if (url) URL.revokeObjectURL(url);
  }
});

test("a notification may dispose reentrantly without losing an accepted mount owner", async () => {
  const rootDirectory = mkdtempSync(join(tmpdir(), "yore-vfs-instance-reentrant-"));
  const instance = createNativeVfs({ rootDirectory, catalog });
  let backendDisposals = 0;
  const backend: BackendFs = {
    name: "reentrantFixture",
    async list() {
      return [];
    },
    async stat() {
      return null;
    },
    dispose() {
      backendDisposals++;
    },
  };
  let reentrantDisposal: Promise<void> | null = null;
  try {
    await instance.init();
    instance.watch("/Fixture", () => {
      reentrantDisposal = instance.dispose();
    });
    instance.mount("/Fixture", backend);
    expect(reentrantDisposal).not.toBeNull();
    expect(instance.dispose()).toBe(reentrantDisposal);
    await reentrantDisposal;
    expect(backendDisposals).toBe(1);
  } finally {
    await instance.dispose().catch(() => {});
  }
});

test("special folders share a container icon and migrate only old defaults", async () => {
  const rootDirectory = mkdtempSync(join(tmpdir(), "yore-folder-icons-"));
  const vfs = createNativeVfs({ rootDirectory, catalog });
  try {
    await vfs.init();
    for (const path of [
      "/Home",
      "/Apps",
      "/System",
      "/Home/Music",
      "/Home/Movies",
      "/Home/Library",
      "/Apps/Games",
      "/System/Toys",
      "/System/Savers",
    ]) {
      const entry = await vfs.stat(path);
      expect(entry?.icon?.base).toBe("px-folder");
      expect(entry?.icon?.inside).toBeTruthy();
    }
    expect((await vfs.stat("/Home/Trash"))?.icon).toBe("px-trash");
    await vfs.patch("/Home/Library", { icon: "px-library" });
    await vfs.patch("/Home/Music", { icon: null });
    await vfs.patch("/Home/Movies", { icon: { base: "px-heart" } });
    await vfs.init();
    expect((await vfs.stat("/Home/Library"))?.icon).toEqual({
      base: "px-folder",
      inside: "px-library",
    });
    expect((await vfs.stat("/Home/Music"))?.icon).toEqual({
      base: "px-folder",
      inside: "px-music",
    });
    expect((await vfs.stat("/Home/Movies"))?.icon).toEqual({ base: "px-heart" });
  } finally {
    vfs.dispose();
  }
});
