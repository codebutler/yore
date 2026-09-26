import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";

import { followById } from "../follow-by-id.ts";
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
  const firstRoot = mkdtempSync("/private/tmp/yore-vfs-instance-a-");
  const secondRoot = mkdtempSync("/private/tmp/yore-vfs-instance-b-");
  const first = createNativeVfs({ rootDirectory: firstRoot, catalog });
  const second = createNativeVfs({ rootDirectory: secondRoot, catalog });
  const firstEvents: unknown[] = [];
  const secondEvents: unknown[] = [];
  try {
    await Promise.all([first.init(), second.init()]);
    expect(first.listMounts().map(({ path }) => path)).toEqual(["/Home", "/Apps", "/System"]);
    expect(second.listMounts().map(({ path }) => path)).toEqual(["/Home", "/Apps", "/System"]);
    expect((await first.list("/Apps")).map(({ name }) => name)).toContain("Fixture.app");

    first.subscribe("/Home", (event) => firstEvents.push(event));
    second.subscribe("/Home", (event) => secondEvents.push(event));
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

test("browser compatibility exports remain bound to the permanent browser instance", async () => {
  const browser = await import("./index.ts");
  expect(browser.list).toBe(browser.vfs.list);
  expect(browser.writeById).toBe(browser.vfs.writeById);
  expect({
    frozen: Object.isFrozen(browser.appVfs),
    hasInit: "init" in browser.appVfs,
    hasDispose: "dispose" in browser.appVfs,
    statIdentity: browser.appVfs.stat === browser.vfs.stat,
  }).toEqual({ frozen: true, hasInit: false, hasDispose: false, statIdentity: true });
  expect(browser.listMounts()).toEqual([
    { path: "/Home", backend: "userFS", writable: "yes" },
    { path: "/Apps", backend: "staticFs", writable: "no" },
    { path: "/System", backend: "staticFs", writable: "no" },
    { path: "/Neighbors", backend: "netFS", writable: "partial" },
  ]);
  const events: unknown[] = [];
  const unsubscribe = browser.subscribe("/Home", (event) => events.push(event));
  browser.invalidate("/Home/Desktop", { kind: "browser-regression" });
  unsubscribe();
  expect(events).toEqual([{ path: "/Home/Desktop", kind: "browser-regression" }]);
});

test("dispose drains an admitted readURL before revoking its late object URL", async () => {
  const rootDirectory = mkdtempSync("/private/tmp/yore-vfs-instance-late-url-");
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
  const rootDirectory = mkdtempSync("/private/tmp/yore-vfs-instance-reentrant-");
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
    instance.subscribe("/Fixture", () => {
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
