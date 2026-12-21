import { expect, test } from "bun:test";
import { ACCENT_IDS, themePalette, themeSurfaces } from "./theme-palette.ts";

test("semantic light and dark palettes retain the shipped default colors", () => {
  expect(themePalette("light")).toMatchObject({
    accent: { rgb: [40, 70, 140], opacity: 1 },
    foreground: { rgb: [40, 60, 120], opacity: 1 },
    window: { rgb: [242, 246, 250], opacity: 1 },
    button: { rgb: [228, 236, 245], opacity: 1 },
  });
  expect(themePalette("dark")).toMatchObject({
    accent: { rgb: [120, 180, 255], opacity: 1 },
    foreground: { rgb: [180, 215, 255], opacity: 1 },
    window: { rgb: [21, 30, 44], opacity: 1 },
    button: { rgb: [7, 14, 26], opacity: 1 },
  });
});

test("accents retint surfaces while leaving status colors alone", () => {
  for (const mode of ["light", "dark"] as const) {
    const blue = themePalette(mode);
    for (const accent of ACCENT_IDS) {
      const value = themePalette(mode, accent);
      const surfaces = themeSurfaces(mode, accent);
      if (accent !== "blue") {
        expect(value.accent).not.toEqual(blue.accent);
        expect(value.window).not.toEqual(blue.window);
        expect(value.button).not.toEqual(blue.button);
        expect(value.background).not.toEqual(blue.background);
        expect(surfaces.scrollTrack).not.toEqual(themeSurfaces(mode, "blue").scrollTrack);
        expect(surfaces.desktop).not.toEqual(themeSurfaces(mode, "blue").desktop);
        expect(surfaces.start).not.toEqual(themeSurfaces(mode, "blue").start);
      } else {
        expect(value.window).toEqual(blue.window);
        expect(surfaces.scrollTrack).toEqual(themeSurfaces(mode, "blue").scrollTrack);
        expect(surfaces.desktop).toEqual(surfaces.button);
      }
      for (const key of ["warning", "success", "danger", "share"] as const)
        expect(value[key]).toEqual(blue[key]);
      expect(value.desktop.rgb).toEqual([...surfaces.desktop]);
      expect(value.window.rgb).toEqual([...surfaces.window]);
      expect(value).not.toBe(themePalette(mode, accent));
      expect(value.accent.rgb).not.toBe(themePalette(mode, accent).accent.rgb);
    }
  }
});

test("retinted window paper keeps the designed lightness and picks up the accent hue", () => {
  const blue = themePalette("light");
  const green = themePalette("light", "green");
  const gray = themePalette("light", "gray");
  expect(green.window.rgb[1]).toBeGreaterThan(green.window.rgb[0]);
  expect(green.window.rgb[1]).toBeGreaterThan(green.window.rgb[2]);
  expect(Math.abs(luminance(green.window.rgb) - luminance(blue.window.rgb))).toBeLessThan(0.02);
  expect(chroma(gray.window.rgb)).toBeLessThan(chroma(blue.window.rgb));
  expect(themePalette("light", "green").input.rgb).toEqual([255, 255, 255]);
  const blueStart = themeSurfaces("light").start;
  const greenStart = themeSurfaces("light", "green").start;
  expect(greenStart[1]).toBeGreaterThan(greenStart[0]);
  expect(greenStart).not.toEqual(blueStart);
  expect(themeSurfaces("light").desktop).toEqual(themeSurfaces("light").button);
});

function luminance([r, g, b]: readonly number[]): number {
  const lin = (c: number) => {
    const x = c / 255;
    return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function chroma([r, g, b]: readonly number[]): number {
  return Math.hypot(r - g, g - b, b - r);
}
