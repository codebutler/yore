import { expect, test } from "bun:test";
import { linuxModeLabel, loadLinuxMode, normalizeLinuxMode, saveLinuxMode } from "./mode.ts";

test("Linux mode defaults unknown and missing values to NOMMU", () => {
  expect(normalizeLinuxMode(undefined)).toBe("nommu");
  expect(normalizeLinuxMode("future-mode")).toBe("nommu");
  expect(normalizeLinuxMode("mmu")).toBe("mmu");
  expect(normalizeLinuxMode("nommu")).toBe("nommu");
});

test("Linux mode persists through the injected storage seam", () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  };
  expect(loadLinuxMode(storage)).toBe("nommu");
  saveLinuxMode("nommu", storage);
  expect(loadLinuxMode(storage)).toBe("nommu");
  expect(linuxModeLabel(loadLinuxMode(storage))).toBe("NOMMU");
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
  expect(loadLinuxMode(storage)).toBe("nommu");
  expect(() => saveLinuxMode("nommu", storage)).not.toThrow();
});
