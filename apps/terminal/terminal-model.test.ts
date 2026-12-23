import { test, expect } from "bun:test";
import {
  PROVIDER_META,
  providerById,
  shellProviders,
  isProvider,
  parseTabDefaults,
  tabGlyph,
} from "./terminal-model.ts";

test("PROVIDER_META taxonomy", () => {
  expect(providerById("ash")?.label).toBe("Yore Shell");
  expect(providerById("ash")?.cwd).toBe(true);
  expect(providerById("linux")?.cwd).toBe(false);
  // menu:true providers are the "+" new-tab entries.
  expect(PROVIDER_META.filter((p) => p.menu).map((p) => p.id)).toEqual(["ash", "linux", "remote"]);
  expect(providerById("nope")).toBeUndefined();
});

test("where the computer has a shell of the user's, tabs run only that", () => {
  expect(shellProviders(true).map((p) => p.id)).toEqual(["system"]);
  expect(shellProviders(false)).toBe(PROVIDER_META);
  // It is no choice in a browser, whatever was saved.
  expect(isProvider("system")).toBe(false);
  expect(parseTabDefaults('{"shell":"system"}')).toEqual({ shell: "ash" });
});

test("isProvider", () => {
  expect(isProvider("ash")).toBe(true);
  expect(isProvider("linux")).toBe(true);
  expect(isProvider("bogus")).toBe(false);
  expect(isProvider(null)).toBe(false);
  expect(isProvider(undefined)).toBe(false);
});

test("parseTabDefaults clamps to known values", () => {
  expect(parseTabDefaults(null)).toEqual({ shell: "ash" });
  expect(parseTabDefaults("{}")).toEqual({ shell: "ash" });
  expect(parseTabDefaults('{"renderer":"xterm","shell":"linux"}')).toEqual({
    shell: "linux",
  });
  // unknown values fall back
  expect(parseTabDefaults('{"renderer":"wat","shell":"wat"}')).toEqual({
    shell: "ash",
  });
  // the retired JS shell, saved as a default before its removal, falls back
  expect(parseTabDefaults('{"shell":"js"}')).toEqual({ shell: "ash" });
  // malformed JSON → defaults
  expect(parseTabDefaults("not json")).toEqual({ shell: "ash" });
});

test("tabGlyph", () => {
  expect(tabGlyph("linux")).toBe("linux");
  expect(tabGlyph("ash")).toBe("terminal");
  expect(tabGlyph("remote")).toBe("modem");
});
