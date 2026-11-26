import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as files from "../../files.ts";
import { createNativeVfs } from "../../apps/internal/native-app-vfs.ts";
import { bindFileSystem, type FileSystemHost } from "./files-binding.ts";
import { applicationVfs } from "./vfs-instance.ts";
import { vfsAppDataFolder, vfsFolder } from "./vfs-folders.ts";

test("every named folder has its VFS path", () => {
  expect(vfsFolder("home")).toBe("/Home");
  expect(vfsFolder("documents")).toBe("/Home/Documents");
  expect(vfsFolder("trash")).toBe("/Home/Trash");
  expect(vfsFolder("games")).toBe("/Home/Games");
});

test("an app's data folder is its id under the Library", () => {
  expect(vfsAppDataFolder("stickies")).toBe("/Home/Library/stickies");
});

test("an id that is not one path segment is refused", () => {
  for (const id of ["", ".", "..", "a/b", "../x"])
    expect(() => vfsAppDataFolder(id)).toThrow(/EINVAL/);
});

test("the public API asks the bound filesystem", async () => {
  const instance = createNativeVfs({
    rootDirectory: await mkdtemp(join(tmpdir(), "yore-folders-")),
    catalog: {},
  });
  await instance.init();
  const release = bindFileSystem({ ...applicationVfs(instance), invalidate: instance.invalidate });
  try {
    expect(files.folder("music")).toBe("/Home/Music");
    expect(files.appDataFolder("mail")).toBe("/Home/Library/mail");
  } finally {
    release();
    await instance.dispose();
  }
});

test("a filesystem with no named folders refuses the question", () => {
  const host = { invalidate() {} } as unknown as FileSystemHost;
  const release = bindFileSystem(host);
  try {
    expect(() => files.folder("home")).toThrow(/ENOTSUP|does not support/);
  } finally {
    release();
  }
});

test("mkdir makes the folders above it, so a nested app-data folder needs no setup", async () => {
  const instance = createNativeVfs({
    rootDirectory: await mkdtemp(join(tmpdir(), "yore-mkdir-p-")),
    catalog: {},
  });
  await instance.init();
  try {
    await instance.mkdir("/Home/Library/apps/Installed Apps");
    expect((await instance.stat("/Home/Library/apps"))?.type).toBe("folder");
    expect((await instance.stat("/Home/Library/apps/Installed Apps"))?.type).toBe("folder");
    await instance.mkdir("/Home/Library/apps/Installed Apps");
  } finally {
    await instance.dispose();
  }
});
