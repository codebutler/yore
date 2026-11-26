import { afterEach, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bunRealFileOperations } from "../../../sdk/platform/native/real-files.ts";
import { bunSqliteFileHost } from "../../../sdk/system/files/internal/backends/bun-sqlite-host.ts";
import { createRealFileSystem } from "../../../sdk/system/files/internal/real-file-system.ts";
import { createNativeStorage } from "../../../scripts/native/storage.ts";
import { openPackagedStorage } from "./run.ts";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function entries(path: string) {
  try {
    return await readdir(path);
  } catch {
    return [];
  }
}

test("the launcher's own files stay out of the app's data folder", async () => {
  const appDataRoot = await mkdtemp(join(tmpdir(), "yore-packaged-storage-"));
  roots.push(appDataRoot);
  const opened = openPackagedStorage(appDataRoot, "stickies", {
    storage: createNativeStorage,
    sqlite: bunSqliteFileHost,
  });
  try {
    opened.storage.local.set("yore.window-geoms", "{}");
    opened.storage.local.set("yore.accent", "green");
  } finally {
    opened.dispose();
  }
  const files = createRealFileSystem({
    ops: bunRealFileOperations(() => Promise.resolve(null)),
    appDataRoot,
  });
  expect(await entries(files.appDataFolder("stickies"))).toEqual([]);
  expect(await entries(join(appDataRoot, "Profiles", "stickies"))).toContain(
    "yore-preferences.sqlite3",
  );
});
