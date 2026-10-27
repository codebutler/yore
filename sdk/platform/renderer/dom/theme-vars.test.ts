import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { themePalette, themeSurfaces } from "../../theme-palette.ts";

const code = readFileSync(new URL("./theme-vars.js", import.meta.url), "utf8");

test("the pre-TypeScript palette follows accent and OS colour scheme", () => {
  const properties = new Map<string, string>();
  let accent: string | null = null;
  let mono: string | null = null;
  let codeFont: string | null = null;
  let dark = false;
  let accentChanged = () => {};
  let schemeChanged = () => {};
  const root = {
    style: { setProperty: (name: string, value: string) => properties.set(name, value) },
    getAttribute: (name: string) =>
      name === "data-accent"
        ? accent
        : name === "data-mono-font"
          ? mono
          : name === "data-code-font"
            ? codeFont
            : null,
  };
  class FakeObserver {
    constructor(callback: () => void) {
      accentChanged = callback;
    }
    observe() {}
  }
  runInNewContext(code, {
    document: { documentElement: root },
    matchMedia: () => ({
      get matches() {
        return dark;
      },
      addEventListener: (_name: string, callback: () => void) => {
        schemeChanged = callback;
      },
    }),
    MutationObserver: FakeObserver,
  });

  const check = (mode: "light" | "dark", id: "blue" | "purple") => {
    const palette = themePalette(mode, id);
    const surfaces = themeSurfaces(mode, id);
    expect(properties.get("--c-accent")).toBe(palette.accent.rgb.join(" "));
    expect(properties.get("--c-fg")).toBe(palette.foreground.rgb.join(" "));
    expect(properties.get("--bg-window")).toBe(
      `#${surfaces.window.map((channel) => channel.toString(16).padStart(2, "0")).join("")}`,
    );
    expect(properties.get("--scrollbar-arrow-up")).toContain(
      palette.foreground.rgb.map((channel) => channel.toString(16).padStart(2, "0")).join(""),
    );
  };
  check("light", "blue");
  expect(properties.get("--blueprint-filter")).toBe('url("img/filters.svg#blueprint-light")');
  expect(properties.get("--z-desktop")).toBe("10");
  expect(properties.get("--z-curtain")).toBe("100000");
  expect(properties.get("--font-mono")).toContain("Spleen 8x16");
  expect(properties.get("--mono-faux-bold")).toBe("1");
  expect(properties.get("--font-code")).toContain("Departure Mono");
  accent = "purple";
  accentChanged();
  check("light", "purple");
  dark = true;
  schemeChanged();
  check("dark", "purple");
  expect(properties.get("--blueprint-filter")).toBe('url("img/filters.svg#blueprint-dark")');
  mono = "krypton";
  accentChanged();
  expect(properties.get("--font-mono")).toContain("Monaspace Krypton");
  expect(properties.get("--mono-faux-bold")).toBe("0");
  mono = "departure";
  accentChanged();
  expect(properties.get("--font-mono")).toContain("Departure Mono");
  expect(properties.get("--mono-faux-bold")).toBe("1");
  codeFont = "spleen";
  accentChanged();
  expect(properties.get("--font-code")).toContain("Spleen 8x16");
  expect(properties.get("--font-mono")).toContain("Departure Mono");
});
