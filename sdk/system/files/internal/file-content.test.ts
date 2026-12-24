import { rejects } from "node:assert/strict";
import { fixturePromise } from "../../../std/testing/promise.ts";
import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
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
    await rejects(
      vfs.readURL("/Home/Documents/plain"),
      /unavailable: filesystem file content host/,
    );
    await vfs.write("/Home/Documents/data", { type: "file", body: "data:text/plain,hello" });
    expect(await vfs.readURL("/Home/Documents/data")).toBe("data:text/plain,hello");
    vfs.mount("/Static", {
      stat() {
        return fixturePromise(() => {
          return { id: "static-file", path: "/file.bin", type: "file", file: "assets/file.bin" };
        });
      },
      list() {
        return fixturePromise(() => {
          return [];
        });
      },
    });
    // Whether that is a file of the site, only the host can say.
    await rejects(vfs.readURL("/Static/file.bin"), /unavailable: filesystem file content host/);
    await rejects(vfs.readBlob("/Static/file.bin"), /unavailable: filesystem file content host/);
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
    readSiteFile(path) {
      return actual.readSiteFile.call(this, path);
    },
    siteFileUrl: (path) => actual.siteFileUrl(path),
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
  const bothEntered = Promise.withResolvers<undefined>();
  const finish = Promise.withResolvers<undefined>();
  const backend: BackendFs = {
    list() {
      return fixturePromise(() => {
        return [];
      });
    },
    stat() {
      return fixturePromise(() => {
        return { id: "device-content", type: "file" };
      });
    },
    async readBlob() {
      if (++entered === 2) bothEntered.resolve(undefined);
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
    finish.resolve(undefined);
    const [a, b] = await Promise.all([first, second]);
    expect(a).toBe(b);
    expect(created).toBe(1);
    await disposal;
    expect(released).toBe(1);
    await rejects(fetch(a));
  } finally {
    finish.resolve(undefined);
    await vfs.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});

test("a page written while its address is made is not kept at its old text", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vfs-content-page-"));
  const vfs = createVfsInstance({
    userFs: createNativeSqliteUserFs({ rootDirectory: directory }),
    fileContent: createFetchFileContentHost(site),
  });
  const path = "/Home/Documents/page.html";
  const page = (text: string) => ({
    type: "file" as const,
    blob: new Blob([text], { type: "text/html" }),
  });
  // Hold the first conversion while the file is written.
  // oxlint-disable-next-line typescript/unbound-method -- put back on the prototype it came from
  const { arrayBuffer } = Blob.prototype;
  const started = Promise.withResolvers<undefined>();
  const go = Promise.withResolvers<undefined>();
  try {
    await vfs.init();
    await vfs.write(path, page("old"));
    Blob.prototype.arrayBuffer = async function () {
      Blob.prototype.arrayBuffer = arrayBuffer;
      started.resolve(undefined);
      await go.promise;
      return arrayBuffer.call(this);
    };
    const first = vfs.readURL(path);
    await started.promise;
    await vfs.write(path, page("new"));
    go.resolve(undefined);
    expect(await (await fetch(await first)).text()).toBe("old");
    expect(await (await fetch(await vfs.readURL(path))).text()).toBe("new");
  } finally {
    Blob.prototype.arrayBuffer = arrayBuffer;
    go.resolve(undefined);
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
      readSiteFile(path) {
        return actual.readSiteFile.call(this, path);
      },
      siteFileUrl: (path) => actual.siteFileUrl(path),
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
    await rejects(vfs.dispose(), /VFS instance disposal failed/);
    expect(releases).toEqual([a, b]);
    expect(backendDisposed).toBe(true);
    await rejects(fetch(a));
    await rejects(fetch(b));
    await rejects(vfs.dispose(), /VFS instance disposal failed/);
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
      list() {
        return fixturePromise(() => {
          return [];
        });
      },
      stat() {
        return fixturePromise(() => {
          return {
            id: "static-package",
            path: "/package.json",
            type: "file",
            file: "package.json",
          };
        });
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
    await vfs.writeById(
      requiredFixtureValue(file.id, "Expected fixture value in file-content.test.ts"),
      {
        type: "file",
        blob: new Blob(["second"], { type: "text/plain" }),
      },
    );
    await rejects(fetch(first));
    const second = await vfs.readURL(path);
    expect(second).not.toBe(first);
    expect(await (await fetch(second)).text()).toBe("second");
    // A page's address is not one of the desktop's origin, typed or not.
    for (const type of ["text/html", ""]) {
      await vfs.write("/Home/Documents/page.html", {
        type: "file",
        blob: new Blob(["<p>page</p>"], { type }),
      });
      const page = await vfs.readURL("/Home/Documents/page.html");
      expect(page).toMatch(/^data:text\/html(;charset=utf-8)?;base64,/);
      expect(await (await fetch(page)).text()).toBe("<p>page</p>");
      await vfs.remove("/Home/Documents/page.html");
    }
    await vfs.dispose();
    await rejects(fetch(second));
  } finally {
    await vfs.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});
