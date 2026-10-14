import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { Z_LAYERS } from "./z-bands.ts";
import { Z_BANDS } from "../gui/internal/floating-layer.ts";

const kebab = (name: string) => name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

test("the bands stack in the documented order", () => {
  const order = [
    "background",
    "desktop",
    "sticky",
    "windowBase",
    "alwaysOnTop",
    "dockGuide",
    "modal",
    "taskbar",
    "vignette",
    "presentation",
    "curtain",
    "dialog",
    "saver",
    "lock",
    "menu",
    "tooltip",
    "crash",
  ] as const;
  expect(Object.keys(Z_LAYERS).sort()).toEqual([...order].sort());
  for (let i = 1; i < order.length; i++) {
    expect(Z_LAYERS[order[i]!]).toBeGreaterThan(Z_LAYERS[order[i - 1]!]);
  }
});

test("sdk/platform/renderer/dom/styles/tokens.css mirrors every band exactly", () => {
  const css = readFileSync(new URL("./renderer/dom/styles/tokens.css", import.meta.url), "utf8");
  const declared = new Map(
    [...css.matchAll(/--z-([a-z-]+):\s*(\d+)\s*;/g)].map((m) => [m[1]!, Number(m[2])]),
  );
  for (const [name, value] of Object.entries(Z_LAYERS)) {
    expect([kebab(name), declared.get(kebab(name))]).toEqual([kebab(name), value]);
  }
  expect(declared.size).toBe(Object.keys(Z_LAYERS).length);
});

test("the toolkit's floating bands are a view of the one table", () => {
  for (const [band, value] of Object.entries(Z_BANDS)) {
    expect(value).toBe(Z_LAYERS[band as keyof typeof Z_LAYERS]);
  }
});

test("no z-band number is re-declared outside the table", () => {
  // The three tables this replaced, and the portal/popup literals.
  const files = [
    "../gui/internal/floating-layer.ts",
    "../system/windows/internal/index.ts",
    "./renderer/dom/window-frame-renderer.ts",
    "./renderer/dom/dom-renderer.ts",
    "./vendors/gecko-popup-host.ts",
  ];
  for (const file of files) {
    const source = readFileSync(new URL(file, import.meta.url), "utf8");
    expect([file, /\b(?:100500|110000|100600|100700)\b/.test(source)]).toEqual([file, false]);
    expect([file, /(?:alwaysOnTop|windowBase|modal|sticky):\s*\d/.test(source)]).toEqual([
      file,
      false,
    ]);
  }
});
