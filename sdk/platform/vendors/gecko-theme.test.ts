import { describe, expect, test } from "bun:test";
import { geckoTheme } from "./gecko-theme.ts";

const BASE = "resource://embed-theme/";
// The engine's rule for asset names (codebutler/firefox-wasm EmbedTheme.sys.mjs).
const ASSET_NAME = /^[a-z0-9][a-z0-9_-]*\.svg$/;

// Every url() but the @namespace declarations'.
const urls = (css: string) =>
  [...css.replace(/@namespace[^;]*;/g, "").matchAll(/url\("([^"]+)"\)/g)].map((match) => match[1]!);

describe("geckoTheme images", () => {
  test("with an asset base, every image is an asset the page's CSP cannot block", () => {
    const theme = geckoTheme("light", "blue", "", BASE);
    const images = urls(theme.contentCss).filter((url) => !url.startsWith("data:font/"));
    expect(images.length).toBeGreaterThan(0);
    expect(theme.contentCss).not.toContain("data:image");
    const names = images.map((url) => {
      expect(url.startsWith(BASE)).toBe(true);
      return url.slice(BASE.length);
    });
    // The four scrollbar chevrons, the select arrow and both checkbox marks.
    expect(Object.keys(theme.assets ?? {}).sort()).toEqual([...new Set(names)].sort());
    expect(Object.keys(theme.assets ?? {})).toHaveLength(7);
    for (const [name, svg] of Object.entries(theme.assets ?? {})) {
      expect(name).toMatch(ASSET_NAME);
      expect(svg.startsWith("<svg")).toBe(true);
    }
  });

  test("asset names change with their art, so the engine's image cache never shows stale art", () => {
    const light = Object.keys(geckoTheme("light", "blue", "", BASE).assets ?? {});
    const again = Object.keys(geckoTheme("light", "blue", "", BASE).assets ?? {});
    const dark = Object.keys(geckoTheme("dark", "green", "", BASE).assets ?? {});
    expect(again).toEqual(light);
    expect(dark.filter((name) => light.includes(name))).toEqual([]);
  });

  test("an engine without assets keeps inline images", () => {
    const theme = geckoTheme("light", "blue", "");
    expect(theme.assets).toBeUndefined();
    expect(theme.contentCss).not.toContain(BASE);
    // Four scrollbar custom properties, four scrollbar buttons, two select
    // arrows and two checkbox marks.
    expect(
      urls(theme.contentCss).filter((url) => url.startsWith("data:image/svg+xml")),
    ).toHaveLength(12);
  });
});
