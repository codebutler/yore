import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { list } from "../../sdk/system/files.ts";
import { createNativeVfs } from "../../sdk/system/apps/internal/native-app-vfs.ts";
import { bindFileSystem } from "../../sdk/system/files/internal/files-binding.ts";
import { applicationVfs } from "../../sdk/system/files/internal/vfs-instance.ts";
import { createStickyFile, listStickies, nextStickyName, stickiesDir } from "./store.ts";

// First launch: nothing of Stickies' exists yet, not even its data folder.
test("on an empty filesystem Stickies lists no notes and makes its first under its data folder", async () => {
  const instance = createNativeVfs({
    rootDirectory: await mkdtemp(join(tmpdir(), "yore-stickies-")),
    catalog: {},
  });
  await instance.init();
  const release = bindFileSystem({ ...applicationVfs(instance), invalidate: instance.invalidate });
  try {
    expect(stickiesDir()).toBe("/Home/Library/stickies");
    expect(await listStickies()).toEqual([]);
    expect(await nextStickyName()).toBe("Sticky 1");
    const path = await createStickyFile({ x: 80, y: 80 }, { base: "px-sticker" });
    expect(path).toBe("/Home/Library/stickies/Sticky 1");
    expect((await list(stickiesDir())).map((entry) => entry.name)).toEqual(["Sticky 1"]);
    expect(await nextStickyName()).toBe("Sticky 2");
  } finally {
    release();
    await instance.dispose();
  }
});
