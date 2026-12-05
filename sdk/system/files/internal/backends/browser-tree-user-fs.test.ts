import { describe, expect, test } from "bun:test";
import { TREE_OPFS_ROOT } from "../../../../platform/browser-home-paths.ts";
import { openBrowserHome } from "./browser-tree-user-fs.ts";

const markerName = "yorefs-seed-scope-v1";

function originFixture() {
  const files = new Set<string>();
  const directories = new Set<string>();
  const home = { kind: "directory", name: TREE_OPFS_ROOT } as FileSystemDirectoryHandle;
  const origin = {
    getDirectoryHandle(name: string, options?: FileSystemGetDirectoryOptions) {
      if (files.has(name)) return Promise.reject(new DOMException(name, "TypeMismatchError"));
      if (options?.create) directories.add(name);
      return directories.has(name)
        ? Promise.resolve(home)
        : Promise.reject(new DOMException(name, "NotFoundError"));
    },
    getFileHandle(name: string, options?: FileSystemGetFileOptions) {
      if (options?.create) files.add(name);
      return files.has(name)
        ? Promise.resolve({ name, kind: "file" })
        : Promise.reject(new DOMException(name, "NotFoundError"));
    },
  } as FileSystemDirectoryHandle;
  return { home, files, directories, storage: { getDirectory: () => Promise.resolve(origin) } };
}

describe("browser Home selection at startup", () => {
  test("uses the IndexedDB fallback when the browser has no private filesystem API", async () => {
    expect(await openBrowserHome(undefined)).toBeNull();
  });

  test("uses IndexedDB on refusal and retries OPFS on the next startup", async () => {
    const { storage, home, directories } = originFixture();
    directories.add(TREE_OPFS_ROOT);
    const refused = {
      getDirectory: () => Promise.reject(new DOMException("OPFS unavailable", "SecurityError")),
    };
    expect(await openBrowserHome(refused)).toBeNull();
    expect((await openBrowserHome(storage))?.root).toBe(home);
  });

  test("propagates an unexpected error while opening the origin", async () => {
    const error = new Error("storage service failed");
    const result = await openBrowserHome({ getDirectory: () => Promise.reject(error) }).catch(
      (failure: unknown) => failure,
    );
    expect(result).toBe(error);
  });

  test("propagates a damaged Home path after the origin is available", async () => {
    const { storage, files } = originFixture();
    files.add(TREE_OPFS_ROOT);
    const result = await openBrowserHome(storage).catch((error: unknown) => error);
    expect(result).toMatchObject({ name: "TypeMismatchError" });
    expect(files.has(markerName)).toBe(false);
  });

  test("keeps a previously opted-in tree and its historical seed scope", async () => {
    const { storage, directories, home, files } = originFixture();
    directories.add(TREE_OPFS_ROOT);
    expect(await openBrowserHome(storage)).toEqual({ root: home, scope: "existing-tree" });
    expect(files.has(markerName)).toBe(false);
  });

  test("remembers a new tree's seed scope even when boot stops before seeding", async () => {
    const { storage, home, files } = originFixture();
    expect(await openBrowserHome(storage)).toEqual({ root: home, scope: "new-tree" });
    expect(files.has(markerName)).toBe(true);
    expect(await openBrowserHome(storage)).toEqual({ root: home, scope: "new-tree" });
  });

  test("resumes first boot if only the seed scope marker was created", async () => {
    const { storage, files, home, directories } = originFixture();
    files.add(markerName);
    expect(await openBrowserHome(storage)).toEqual({ root: home, scope: "new-tree" });
    expect(directories.has(TREE_OPFS_ROOT)).toBe(true);
  });
});
