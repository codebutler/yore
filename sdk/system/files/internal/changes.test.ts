import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { invalidate } from "./changes.ts";
import { browserFileSystem } from "./browser-file-operations.ts";
const addChangeListener = (path: string, fn: (event: unknown) => void) => {
  const watch = browserFileSystem.watch(path, fn);
  return () => {
    watch.cancel();
  };
};
import { bindFileSystem } from "./files-binding.ts";
import { applicationVfs } from "./vfs-instance.ts";
import { createNativeVfs } from "../../apps/internal/native-app-vfs.ts";

test("importing VFS change policy creates no channel and exits naturally", () => {
  const result = spawnSync(
    process.execPath,
    [
      "--eval",
      `await import(${JSON.stringify(import.meta.resolve("./changes.ts"))}); console.log("LEAF_IMPORT_DONE");`,
    ],
    // CI shares its host with other jobs; a cold Bun process can take more
    // than three seconds to start under load even when the import exits cleanly.
    { encoding: "utf8", timeout: 15_000 },
  );
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(0);
  expect(result.stderr).toBe("");
  expect(result.stdout.trim()).toBe("LEAF_IMPORT_DONE");
});

test("backend invalidation reaches only the selected real VFS and old unbind cannot retire its replacement", async () => {
  const directory = await mkdtemp(join(tmpdir(), "yore-change-binding-"));
  await Promise.all([mkdir(join(directory, "first")), mkdir(join(directory, "second"))]);
  const first = createNativeVfs({ rootDirectory: join(directory, "first"), catalog: {} });
  const second = createNativeVfs({ rootDirectory: join(directory, "second"), catalog: {} });
  const firstEvents: unknown[] = [];
  const secondEvents: unknown[] = [];
  const oldBrowserEvents: unknown[] = [];
  const unlisten = addChangeListener("/Neighbors", (event) => oldBrowserEvents.push(event));
  let release = () => {};
  try {
    await Promise.all([first.init(), second.init()]);
    first.watch("/Neighbors", (event) => firstEvents.push(event));
    second.watch("/Neighbors", (event) => secondEvents.push(event));
    release = bindFileSystem({ ...applicationVfs(first), invalidate: first.invalidate });
    invalidate("/Neighbors", { kind: "roster" });
    expect(firstEvents).toEqual([{ path: "/Neighbors", kind: "roster" }]);
    expect(secondEvents).toEqual([]);
    expect(oldBrowserEvents).toEqual([]);
    const oldRelease = release;
    oldRelease();
    release = bindFileSystem({ ...applicationVfs(second), invalidate: second.invalidate });
    oldRelease();
    invalidate("/Neighbors/peer", { kind: "listing" });
    expect(firstEvents).toHaveLength(1);
    expect(secondEvents).toEqual([{ path: "/Neighbors/peer", kind: "listing" }]);
    release();
    expect(() => {
      invalidate("/Neighbors");
    }).toThrow("not bound");
  } finally {
    release();
    unlisten();
    await Promise.all([first.dispose(), second.dispose()]);
    await rm(directory, { recursive: true, force: true });
  }
});
