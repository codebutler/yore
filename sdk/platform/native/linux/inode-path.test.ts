import { expect, test } from "bun:test";
import { closeSync, openSync } from "node:fs";
import { mkdtemp, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { linuxInodePath } from "./inode-path.ts";

// `/proc/self/fd` is Linux's: CI runs this, a Mac skips it.
test.skipIf(process.platform !== "linux")(
  "a file held open is found where another program moved it, until it is deleted",
  async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "yore-inode-")));
    const path = join(root, "a.txt");
    await writeFile(path, "x");
    const { dev, ino } = await stat(path);
    expect(await linuxInodePath(dev, ino)).toBeNull();
    const fd = openSync(path, "r");
    try {
      expect(await linuxInodePath(dev, ino)).toBe(path);
      await rename(path, join(root, "b.txt"));
      expect(await linuxInodePath(dev, ino)).toBe(join(root, "b.txt"));
      await rm(join(root, "b.txt"));
      expect(await linuxInodePath(dev, ino)).toBeNull();
    } finally {
      closeSync(fd);
      await rm(root, { recursive: true, force: true });
    }
  },
);
