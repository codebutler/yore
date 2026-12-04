import { expect, test } from "bun:test";
import { linuxModeLabel, loadLinuxMode, normalizeLinuxMode, saveLinuxMode } from "./mode.ts";
import { bindStorageHost, type KeyValueStorage } from "../../../platform/storage-host.ts";

test("Linux mode defaults unknown and missing values to Debian", () => {
  expect(normalizeLinuxMode(undefined)).toBe("debian");
  expect(normalizeLinuxMode("garbage")).toBe("debian");
  expect(normalizeLinuxMode("mmu")).toBe("mmu");
  expect(normalizeLinuxMode("nommu")).toBe("nommu");
});

test("Linux mode persists through the injected storage seam", () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  };
  expect(loadLinuxMode(storage)).toBe("debian");
  saveLinuxMode("nommu", storage);
  expect(loadLinuxMode(storage)).toBe("nommu");
  saveLinuxMode("debian", storage);
  expect(values.get("yore.linux.mode")).toBe("debian");
  expect(loadLinuxMode(storage)).toBe("debian");
  expect(linuxModeLabel("nommu")).toBe("NOMMU");
  expect(linuxModeLabel("mmu")).toBe("MMU");
});

test("Linux mode persists through the desktop storage host", () => {
  const values = new Map<string, string>();
  const local: KeyValueStorage = {
    get: (key) => values.get(key) ?? null,
    set: (key, value) => {
      values.set(key, value);
    },
    delete: (key) => {
      values.delete(key);
    },
    clear: () => {
      values.clear();
    },
    entries: () => [...values],
  };
  const release = bindStorageHost({ local, session: local, onLocalChange: () => () => {} });
  try {
    expect(loadLinuxMode()).toBe("debian");
    saveLinuxMode("mmu");
    expect(values.get("yore.linux.mode")).toBe("mmu");
    expect(loadLinuxMode()).toBe("mmu");
  } finally {
    release();
  }
});

test("Linux mode storage failures fall back safely", () => {
  const storage = {
    getItem: () => {
      throw new Error("blocked");
    },
    setItem: () => {
      throw new Error("blocked");
    },
  };
  expect(loadLinuxMode(storage)).toBe("debian");
  expect(() => {
    saveLinuxMode("nommu", storage);
  }).not.toThrow();
});
