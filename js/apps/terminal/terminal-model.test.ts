import { test, expect } from "bun:test";
import {
  PROVIDER_META,
  providerById,
  isProvider,
  parseTabDefaults,
  tabGlyph,
  rendererLabel,
} from "./terminal-model.ts";

test("PROVIDER_META taxonomy", () => {
  expect(providerById("ash")?.label).toBe("Yore Shell");
  expect(providerById("ash")?.cwd).toBe(true);
  expect(providerById("linux")?.cwd).toBe(false);
  // menu:true providers are the "+" new-tab entries (ash + linux + remote, not js).
  expect(PROVIDER_META.filter((p) => p.menu).map((p) => p.id)).toEqual(["ash", "linux", "remote"]);
  expect(providerById("nope")).toBeUndefined();
});

test("isProvider", () => {
  expect(isProvider("ash")).toBe(true);
  expect(isProvider("linux")).toBe(true);
  expect(isProvider("bogus")).toBe(false);
  expect(isProvider(null)).toBe(false);
  expect(isProvider(undefined)).toBe(false);
});

test("parseTabDefaults clamps to known values", () => {
  expect(parseTabDefaults(null)).toEqual({ renderer: "ghostty", shell: "ash" });
  expect(parseTabDefaults("{}")).toEqual({ renderer: "ghostty", shell: "ash" });
  expect(parseTabDefaults('{"renderer":"xterm","shell":"linux"}')).toEqual({
    renderer: "xterm",
    shell: "linux",
  });
  // unknown values fall back
  expect(parseTabDefaults('{"renderer":"wat","shell":"wat"}')).toEqual({
    renderer: "ghostty",
    shell: "ash",
  });
  // malformed JSON → defaults
  expect(parseTabDefaults("not json")).toEqual({ renderer: "ghostty", shell: "ash" });
});

test("tabGlyph + rendererLabel", () => {
  expect(tabGlyph("linux")).toBe("linux");
  expect(tabGlyph("ash")).toBe("terminal");
  expect(tabGlyph("js")).toBe("terminal");
  expect(tabGlyph("remote")).toBe("chart-network");
  expect(rendererLabel("ghostty")).toBe("Ghostty");
  expect(rendererLabel("xterm")).toBe("xterm.js");
});
