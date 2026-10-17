import { expect, test } from "bun:test";
import { pkgStatus } from "./status.ts";
import { NO_FILE_STORE, bindPackageFileStore, requirePackageFileStore } from "./file-store.ts";
import type { Pkg } from "./status.ts";

// A "files" package on a host with no package file store (the native desktop)
// is unavailable, with the reason, instead of reaching for a missing global.
test("a files package is unavailable where the host binds no file store", async () => {
  const pkg = {
    pkgId: "model",
    title: "Model",
    kind: "files",
    version: 1,
    manifest: async () => {
      throw new Error("the manifest is not read when there is nowhere to keep the files");
    },
  } as unknown as Pkg;
  expect(await pkgStatus(pkg)).toEqual({ state: "unavailable", rec: null, reason: NO_FILE_STORE });
  expect(() => requirePackageFileStore()).toThrow(NO_FILE_STORE);
});

test("a bound store is the one status and install use, until it is unbound", () => {
  const store = {
    has: async () => false,
    put: async () => {},
    read: async () => null,
    delete: async () => false,
  };
  const unbind = bindPackageFileStore(store);
  expect(requirePackageFileStore()).toBe(store);
  unbind();
  expect(() => requirePackageFileStore()).toThrow(NO_FILE_STORE);
});
