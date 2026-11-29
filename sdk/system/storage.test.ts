import { expect, test } from "bun:test";
import {
  bindStoragePersistence,
  nativeStoragePersistence,
  persisted,
  requestPersistence,
} from "./storage.ts";

test("reading storage status leaves the permission request to the caller", async () => {
  let requests = 0;
  const release = bindStoragePersistence({
    persisted: () => Promise.resolve(false),
    persist: () => {
      requests++;
      return Promise.resolve(false);
    },
  });
  try {
    expect(await persisted()).toBe(false);
    expect(requests).toBe(0);
    expect(await requestPersistence()).toBe(false);
    expect(requests).toBe(1);
  } finally {
    release();
  }
});

test("a rejected storage API reports unavailable and native storage reports protected", async () => {
  const reject = () => Promise.reject(new Error("Storage access restricted"));
  const release = bindStoragePersistence({ persisted: reject, persist: reject });
  try {
    expect(await persisted()).toBeNull();
    expect(await requestPersistence()).toBeNull();
  } finally {
    release();
  }

  const releaseNative = bindStoragePersistence(nativeStoragePersistence);
  try {
    expect(await persisted()).toBe(true);
    expect(await requestPersistence()).toBe(true);
  } finally {
    releaseNative();
  }
});
