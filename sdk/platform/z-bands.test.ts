import { required } from "../std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { PROGRAM_Z_MAX, Z_LAYERS } from "./z-bands.ts";
import { Z_BANDS } from "../gui/internal/floating-layer.ts";

test("the bands stack in the documented order", () => {
  const order = [
    "background",
    "desktop",
    "sticky",
    "windowBase",
    "alwaysOnTop",
    "dockGuide",
    "modal",
    "notification",
    "taskbar",
    "vignette",
    "presentation",
    "curtain",
    "question",
    "dialog",
    "inSight",
    "tooltip",
    "menu",
    "asked",
    "saver",
    "crash",
    "lock",
  ] as const;
  expect(Object.keys(Z_LAYERS).sort()).toEqual([...order].sort());
  for (let i = 1; i < order.length; i++) {
    expect(Z_LAYERS[required(order[i], "current layer fixture")]).toBeGreaterThan(
      Z_LAYERS[required(order[i - 1], "previous layer fixture")],
    );
  }
});

test("what a program may ask for reaches every menu and never the question that is asked", () => {
  expect(PROGRAM_Z_MAX).toBeGreaterThan(Z_LAYERS.menu);
  expect(PROGRAM_Z_MAX).toBeLessThan(Z_LAYERS.asked);
});

test("the pre-module palette writes the boot curtain's shared band", () => {
  const script = readFileSync(new URL("./renderer/dom/theme-vars.js", import.meta.url), "utf8");
  expect(script).toContain(`root.style.setProperty("--z-desktop", "${String(Z_LAYERS.desktop)}")`);
  expect(script).toContain(`root.style.setProperty("--z-curtain", "${String(Z_LAYERS.curtain)}")`);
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
    "../system/windows/internal/window-system-constants.ts",
    "./renderer/dom/window-frame-renderer.ts",
    "./renderer/dom/dom-renderer.ts",
  ];
  for (const file of files) {
    const source = readFileSync(new URL(file, import.meta.url), "utf8");
    expect([file, /\b(?:100500|100700|110000|112000|118000|130000)\b/.test(source)]).toEqual([
      file,
      false,
    ]);
    expect([file, /(?:alwaysOnTop|windowBase|modal|sticky):\s*\d/.test(source)]).toEqual([
      file,
      false,
    ]);
  }
});
