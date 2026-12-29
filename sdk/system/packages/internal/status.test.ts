import { fixturePromise } from "../../../std/testing/promise.ts";
import { beforeAll, afterAll, expect, test } from "bun:test";
import { isForStore, listedHere, pkgStatus, publishedOf } from "./status.ts";
import { NO_FILE_STORE, bindPackageFileStore, requirePackageFileStore } from "./file-store.ts";
import type { Pkg } from "./status.ts";
import { bindVfsFolders } from "../../testing/internal/folders.ts";

// Services here ask the bound filesystem for their folders.
let releaseFolders: () => void = () => {};
beforeAll(() => {
  releaseFolders = bindVfsFolders();
});
afterAll(() => {
  releaseFolders();
});

// A "files" package on a host with no package file store (the native desktop)
// is unavailable, with the reason, instead of reaching for a missing global.
test("a files package is unavailable where the host binds no file store", async () => {
  const pkg = {
    pkgId: "model",
    title: "Model",
    kind: "files",
    version: 1,
    manifest: () => {
      return fixturePromise(() => {
        throw new Error("the manifest is not read when there is nowhere to keep the files");
      });
    },
  } as unknown as Pkg;
  expect(await pkgStatus(pkg)).toEqual({ state: "unavailable", rec: null, reason: NO_FILE_STORE });
  expect(() => requirePackageFileStore()).toThrow(NO_FILE_STORE);
});

test("a bound store is the one status and install use, until it is unbound", () => {
  const store = {
    has: () => fixturePromise(() => false),
    put: async () => {},
    read: () => fixturePromise(() => null),
    delete: () => fixturePromise(() => false),
  };
  const unbind = bindPackageFileStore(store);
  expect(requirePackageFileStore()).toBe(store);
  unbind();
  expect(() => requirePackageFileStore()).toThrow(NO_FILE_STORE);
});

test("a files package is offered only where the store is of its kind", () => {
  const web = { kind: "files" };
  const file = { kind: "files", keptIn: "folder" } as const;
  const folder = { keeps: "folder" } as const;
  expect([isForStore(web, {}), isForStore(file, {})]).toEqual([true, false]);
  expect([isForStore(web, folder), isForStore(file, folder)]).toEqual([false, true]);
  // With no store at all the browser's are shown, as not available.
  expect([isForStore(web, null), isForStore(file, null)]).toEqual([true, false]);
  expect([isForStore({}, folder), isForStore({ kind: "remote-image" }, {})]).toEqual([true, true]);
});

test("published: known true or false only from the host; unknown is null", () => {
  expect(publishedOf("missing", {})).toBe(true);
  expect(publishedOf("missing", { unpublished: true })).toBe(false);
  expect(publishedOf("missing", { unreachable: true })).toBe(null);
  // Installed: published as far as this desktop is concerned.
  for (const state of ["current", "stale"] as const) {
    expect(publishedOf(state, { unpublished: true })).toBe(true);
    expect(publishedOf(state, { unreachable: true })).toBe(true);
  }
});

test("a package no app here uses is listed only while it is here, or useful alone", () => {
  expect(listedHere({ pkg: {}, state: "missing" }, true)).toBe(true);
  expect(listedHere({ pkg: {}, state: "missing" }, false)).toBe(false);
  expect(listedHere({ pkg: {}, state: "unavailable" }, false)).toBe(false);
  expect(listedHere({ pkg: {}, state: "stale" }, false)).toBe(true);
  expect(listedHere({ pkg: { alone: true }, state: "missing" }, false)).toBe(true);
});
