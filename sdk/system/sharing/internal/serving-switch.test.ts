import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  bindStorageHost,
  storageHost,
  type StorageChange,
} from "../../../platform/storage-host.ts";
import { servingSwitch } from "./serving-switch.ts";

const KEY = "yore.test.serving";

let release: () => void;
beforeEach(() => {
  const data = new Map<string, string>();
  const heard = new Set<(change: StorageChange) => void>();
  const changed = (key: string | null) => {
    for (const listener of heard) listener({ key, origin: "external" });
  };
  const local = {
    get: (key: string) => data.get(key) ?? null,
    set(key: string, value: string) {
      data.set(key, value);
      changed(key);
    },
    delete(key: string) {
      data.delete(key);
      changed(key);
    },
    clear() {
      data.clear();
      changed(null);
    },
    entries: (prefix = "") => [...data].filter(([key]) => key.startsWith(prefix)),
  };
  release = bindStorageHost({
    local,
    session: local,
    onLocalChange(listener) {
      heard.add(listener);
      return () => void heard.delete(listener);
    },
  });
});
afterEach(() => {
  release();
});

test("it stands as it is at first until it is set, and hears another process", () => {
  const { local } = storageHost();
  local.delete(KEY);
  const serving = servingSwitch(KEY, "yore.test.serving.enabled", () => true);
  expect(serving.state.get()).toBe(true);
  serving.set(false);
  expect(local.get(KEY)).toBe("0");
  const stop = serving.follow();
  expect(serving.state.get()).toBe(false);
  local.set(KEY, "1");
  expect(serving.state.get()).toBe(true);
  stop();
  local.set(KEY, "0");
  expect(serving.state.get()).toBe(true);
  local.delete(KEY);
});
