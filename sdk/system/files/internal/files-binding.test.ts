import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as files from "../../files.ts";
import { bindFileSystem } from "./files-binding.ts";
import { createNativeVfs } from "./native-vfs.ts";
import { applicationVfs } from "./vfs-instance.ts";

test("the existing public file policy reads and writes the bound real native VFS", async () => {
  const instance = createNativeVfs({
    rootDirectory: await mkdtemp(join(tmpdir(), "yore-public-vfs-")),
    catalog: {},
  });
  await instance.init();
  const host = { ...applicationVfs(instance), invalidate: instance.invalidate };
  const release = bindFileSystem(host);
  try {
    expect(() => bindFileSystem(host)).toThrow("already bound");
    const events: string[] = [];
    const watch = files.watch("/Home/Documents", (event) => {
      events.push(event.path);
    });
    await files.writeText("/Home/Documents/shared.txt", "same API");
    expect(await files.readText("/Home/Documents/shared.txt")).toBe("same API");
    expect(await instance.stat("/Home/Documents/shared.txt")).not.toBeNull();
    expect(events).toContain("/Home/Documents/shared.txt");
    watch.cancel();
    await expect(files.beginSession("/Home/Documents/shared.txt")).rejects.toThrow(
      "Filesystem does not support beginSession",
    );
    release();
    const second = bindFileSystem(host);
    release();
    try {
      expect(await files.exists("/Home/Documents/shared.txt")).toBe(true);
    } finally {
      second();
    }
    await expect(files.stat("/Home/Documents/shared.txt")).rejects.toThrow("not bound");
  } finally {
    release();
    await instance.dispose();
  }
});
