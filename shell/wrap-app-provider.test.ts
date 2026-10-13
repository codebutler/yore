import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bindStorageHost, type KeyValueStorage } from "../sdk/platform/storage-host.ts";
import { bindFileSystem } from "../sdk/system/files/internal/files-binding.ts";
import { createNativeVfs } from "../sdk/system/files/internal/native-vfs.ts";
import { migrateLegacyWrapFiles, SHIPPED_WRAP_PROJECTS } from "./wrap-app-provider.ts";

test("installed Wrap files move to Wap without losing edits, identity or shortcuts", async () => {
  const values = new Map<string, string>();
  const store = (): KeyValueStorage => ({
    get length() {
      return values.size;
    },
    key: (index) => [...values.keys()][index] ?? null,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
    removeItem: (key) => {
      values.delete(key);
    },
    clear: () => values.clear(),
  });
  const releaseStorage = bindStorageHost({
    local: store(),
    session: store(),
    onLocalChange: () => () => {},
    resetDatabases: async () => {},
  });
  const rootDirectory = await mkdtemp(join(tmpdir(), "yore-wap-migrate-"));
  const vfs = createNativeVfs({ rootDirectory, catalog: {} });
  await vfs.init();
  const unbind = bindFileSystem(vfs);
  try {
    const oldPath = "/Apps/Accessories/Calc.wrap";
    const path = "/Apps/Accessories/Calc.wap";
    const source = SHIPPED_WRAP_PROJECTS.find((project) => project.path === path)!.url;
    const old = await vfs.write(oldPath, {
      type: "wrap",
      body: "edited YAML",
      shippedSource: source.replace(/\.wap$/, ".wrap"),
      shippedHash: "original hash",
    });
    await vfs.mkAlias("/Home/Desktop/My Calc", oldPath);
    await vfs.mkAlias("/Home/Library/Launcher/Calc", oldPath, { ordinal: 350 });
    values.set("yore.document.recents:Wrench", JSON.stringify([oldPath]));
    const installed = new Set([oldPath]);

    await migrateLegacyWrapFiles(installed);

    const moved = await vfs.stat(path);
    expect(await vfs.stat(oldPath)).toBeNull();
    expect(moved?.id).toBe(old.id);
    expect(moved?.body).toBe("edited YAML");
    expect(moved?.type).toBe("wap");
    expect(moved?.shippedSource).toBe(source);
    expect(installed.has(path)).toBe(true);
    expect(installed.has(oldPath)).toBe(false);
    expect((await vfs.stat("/Home/Desktop/My Calc"))?.target).toBe(path);
    expect((await vfs.stat("/Home/Library/Launcher/Calc"))?.target).toBe(path);
    expect((await vfs.stat("/Home/Library/Launcher/Calc"))?.ordinal).toBe(350);
    expect(JSON.parse(values.get("yore.document.recents:Wrench")!)).toEqual([path]);
  } finally {
    releaseStorage();
    unbind();
    await vfs.dispose();
    await rm(rootDirectory, { recursive: true, force: true });
  }
});
