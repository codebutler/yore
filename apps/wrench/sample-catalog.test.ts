import { expect, test } from "bun:test";
import { ICON_ASSETS } from "../../sdk/platform/renderer/icon-assets.ts";
import { SAMPLE_CATEGORIES, SAMPLES, TEMPLATES } from "./sample-catalog.ts";

test("every New Project template and sample has its own real icon and a one-line description", () => {
  const entries = [...TEMPLATES, ...SAMPLES];
  const icons = entries.map((e) => e.icon);
  expect(new Set(icons).size).toBe(icons.length);
  for (const entry of entries) {
    expect(Object.keys(ICON_ASSETS)).toContain(entry.icon);
    expect(entry.description).not.toContain("\n");
    expect(entry.description.length).toBeLessThanOrEqual(80);
  }
});

test("shipped projects contain games and their reusable library", () => {
  expect(SAMPLE_CATEGORIES.map((category) => category.label)).toEqual(["Games", "Libraries"]);
  expect(
    SAMPLES.filter((s) => s.category === "libraries")
      .map((s) => s.title)
      .sort(),
  ).toEqual(["Card Table Library"]);
  expect(
    SAMPLES.filter((s) => s.category === "games")
      .map((s) => s.title)
      .sort(),
  ).toEqual([
    "20Q",
    "Arkanoid",
    "Asteroids",
    "Chomp",
    "Hearts",
    "Invaders",
    "Mines",
    "Pinball",
    "Reversi",
    "Serpent",
    "Solitaire",
    "Tetris",
    "Tic-Tac-Toe",
    "Walls",
  ]);
  for (const entry of SAMPLES)
    for (const file of Object.values(entry.libraries ?? {}))
      expect(SAMPLES.find((s) => s.file === file)?.category).toBe("libraries");
});
