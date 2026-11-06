import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { FileContentHost } from "../../../platform/file-content.ts";
import { createFetchFileContentHost } from "../../../platform/fetch-file-content.ts";
import { createNativeSqliteUserFs } from "./backends/native-sqlite-user-fs.ts";
import { createNativeVfs } from "../../apps/internal/native-app-vfs.ts";
import { createVfsInstance, type BackendFs } from "./vfs-instance.ts";

const site = new URL("../../../../", import.meta.url);

test("unbound file content refuses host operations while stored bytes and existing URLs remain usable", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vfs-content-unbound-"));
  const vfs = createVfsInstance({
    userFs: createNativeSqliteUserFs({ rootDirectory: directory }),
  });
  try {
    await vfs.init();
    await vfs.write("/Home/Documents/plain", { type: "file", body: "stored bytes" });
    expect(await (await vfs.readBlob("/Home/Documents/plain")).text()).toBe("stored bytes");
    await expect(vfs.readURL("/Home/Documents/plain")).rejects.toThrow(
      "unavailable: filesystem file content host",
    );
    await vfs.write("/Home/Documents/data", { type: "file", body: "data:text/plain,hello" });
    expect(await vfs.readURL("/Home/Documents/data")).toBe("data:text/plain,hello");
    vfs.mount("/Static", {
      async stat() {
        return { id: "static-file", path: "/file.bin", type: "file", file: "assets/file.bin" };
      },
      async list() {
        return [];
      },
    });
    expect(await vfs.readURL("/Static/file.bin")).toBe("assets/file.bin");
    await expect(vfs.readBlob("/Static/file.bin")).rejects.toThrow(
      "unavailable: filesystem file content host",
    );
  } finally {
    await vfs.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});

test("concurrent device reads share one URL owner and disposal waits for both reads", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vfs-content-concurrent-"));
  const actual = createFetchFileContentHost(site);
  let created = 0;
  let released = 0;
  const fileContent: FileContentHost = {
    readSiteFile: actual.readSiteFile,
    createReadUrl(blob) {
      created++;
      const lease = actual.createReadUrl(blob);
      return {
        url: lease.url,
        release() {
          released++;
          lease.release();
        },
      };
    },
  };
  let entered = 0;
  const bothEntered = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const backend: BackendFs = {
    async list() {
      return [];
    },
    async stat() {
      return { id: "device-content", type: "file" };
    },
    async readBlob() {
      if (++entered === 2) bothEntered.resolve();
      await finish.promise;
      return new Blob(["device content"]);
    },
  };
  const vfs = createVfsInstance({
    userFs: createNativeSqliteUserFs({ rootDirectory: directory }),
    fileContent,
    mountedVolumes: [{ path: "/Device", fs: backend }],
  });
  try {
    await vfs.init();
    const first = vfs.readURL("/Device/data");
    const second = vfs.readURL("/Device/data");
    await bothEntered.promise;
    const disposal = vfs.dispose();
    finish.resolve();
    const [a, b] = await Promise.all([first, second]);
    expect(a).toBe(b);
    expect(created).toBe(1);
    await disposal;
    expect(released).toBe(1);
    await expect(fetch(a)).rejects.toThrow();
  } finally {
    finish.resolve();
    await vfs.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});

test("disposal releases every URL and its backend even if one host release throws", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vfs-content-release-"));
  const actual = createFetchFileContentHost(site);
  const releases: string[] = [];
  let backendDisposed = false;
  const base = createNativeSqliteUserFs({ rootDirectory: directory });
  const vfs = createVfsInstance({
    userFs: {
      ...base,
      async dispose() {
        backendDisposed = true;
        await base.dispose();
      },
    },
    fileContent: {
      readSiteFile: actual.readSiteFile,
      createReadUrl(blob) {
        const lease = actual.createReadUrl(blob);
        return {
          url: lease.url,
          release() {
            releases.push(lease.url);
            lease.release();
            if (releases.length === 1) throw new Error("fixture release failure");
          },
        };
      },
    },
  });
  try {
    await vfs.init();
    await vfs.write("/Home/Documents/a", { type: "file", body: "a" });
    await vfs.write("/Home/Documents/b", { type: "file", body: "b" });
    const a = await vfs.readURL("/Home/Documents/a");
    const b = await vfs.readURL("/Home/Documents/b");
    expect(await vfs.readURL("/Home/Documents/a")).toBe(a);
    await expect(vfs.dispose()).rejects.toThrow("VFS instance disposal failed");
    expect(releases).toEqual([a, b]);
    expect(backendDisposed).toBe(true);
    await expect(fetch(a)).rejects.toThrow();
    await expect(fetch(b)).rejects.toThrow();
    await expect(vfs.dispose()).rejects.toThrow("VFS instance disposal failed");
    expect(releases).toEqual([a, b]);
  } finally {
    await vfs.dispose().catch(() => {});
    await rm(directory, { recursive: true, force: true });
  }
});

test("the native composition reads site records and retains a URL until overwrite or disposal", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vfs-content-native-"));
  const vfs = createNativeVfs({ rootDirectory: directory, catalog: {} });
  try {
    await vfs.init();
    vfs.mount("/Static", {
      async list() {
        return [];
      },
      async stat() {
        return { id: "static-package", path: "/package.json", type: "file", file: "package.json" };
      },
    });
    const expected = await Bun.file(new URL("package.json", site)).text();
    expect(await (await vfs.readBlob("/Static/package.json")).text()).toBe(expected);
    expect(await vfs.readURL("/Static/package.json")).toBe("package.json");
    const path = "/Home/Documents/content";
    const file = await vfs.write(path, {
      type: "file",
      blob: new Blob(["first"], { type: "text/plain" }),
    });
    const first = await vfs.readURL(path);
    expect(await vfs.readURL(path)).toBe(first);
    expect(await (await fetch(first)).text()).toBe("first");
    await vfs.writeById(file.id!, {
      type: "file",
      blob: new Blob(["second"], { type: "text/plain" }),
    });
    await expect(fetch(first)).rejects.toThrow();
    const second = await vfs.readURL(path);
    expect(second).not.toBe(first);
    expect(await (await fetch(second)).text()).toBe("second");
    await vfs.dispose();
    await expect(fetch(second)).rejects.toThrow();
  } finally {
    await vfs.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});
