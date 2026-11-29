import { expect, test } from "bun:test";
import { bindTestStorage } from "../../platform/storage-test-fixture.ts";
import { storage } from "./app-state.ts";

test("reading an app-state key with storage unbound throws", () => {
  expect(() => storage.get("yore.probe")).toThrow("Desktop storage is not bound");
  expect(() => storage.getBool("yore.probe")).toThrow("Desktop storage is not bound");
  expect(() => storage.getNumber("yore.probe", 1)).toThrow("Desktop storage is not bound");
  expect(() => storage.getJson("yore.probe", [])).toThrow("Desktop storage is not bound");
});

test("bound storage still answers a missing key with its default", () => {
  const release = bindTestStorage(new Map([["yore.on", "1"]]));
  try {
    expect(storage.getBool("yore.on")).toBe(true);
    expect(storage.getNumber("yore.absent", 0.8)).toBe(0.8);
    expect(storage.get("yore.absent")).toBeNull();
  } finally {
    release();
  }
});
