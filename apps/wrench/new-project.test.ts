import { expect, test } from "bun:test";
import { ICON_ASSETS } from "../../sdk/platform/renderer/icon-assets.ts";
import { SAMPLE_CATEGORIES, SAMPLES, TEMPLATES } from "./sample-catalog.ts";
import { existingStartFolder, existingTiles, parentFolder, recentRows } from "./new-project.ts";

test("recentRows keeps paths once, newest first, and splits name from folder", () => {
  expect(
    recentRows([
      "/Home/Documents/Bills.wrench",
      "/Home/Documents/Bills.wrench",
      42,
      "relative.wrench",
      "/Top.wrench",
    ]),
  ).toEqual([
    { path: "/Home/Documents/Bills.wrench", name: "Bills", folder: "/Home/Documents" },
    { path: "/Top.wrench", name: "Top", folder: "/" },
  ]);
  expect(recentRows(null)).toEqual([]);
  expect(recentRows("nope")).toEqual([]);
});

test("Existing starts beside the newest recent, else in Documents", () => {
  expect(existingStartFolder([])).toBe("/Home/Documents");
  expect(existingStartFolder(recentRows(["/Home/Projects/A.wrench"]))).toBe("/Home/Projects");
});

test("parentFolder climbs to the root and stops", () => {
  expect(parentFolder("/Home/Documents")).toBe("/Home");
  expect(parentFolder("/Home")).toBe("/");
  expect(parentFolder("/")).toBeNull();
});

test("every New Project tile has its own real icon and a one-line description", () => {
  const entries = [...TEMPLATES, ...SAMPLES];
  const icons = entries.map((e) => e.icon);
  expect(new Set(icons).size).toBe(icons.length);
  for (const entry of entries) {
    expect(Object.keys(ICON_ASSETS)).toContain(entry.icon);
    expect(entry.description).not.toContain("\n");
    expect(entry.description.length).toBeLessThanOrEqual(80);
  }
});

test("existingTiles puts folders first, picks projects and dims other files", () => {
  const tiles = existingTiles([
    { path: "/H/notes.txt", name: "notes.txt", type: "file" },
    { path: "/H/Bills.wrench", name: "Bills.wrench", type: "wrench" },
    { path: "/H/Projects", name: "Projects", type: "folder" },
    { path: "/H/Bills alias", name: "Bills alias", type: "alias" },
    { path: "/H/Apps", name: "apps", label: "Applications", type: "folder" },
  ]);
  expect(tiles.map((t) => [t.title, t.selectable, t.dimmed])).toEqual([
    ["Applications", false, false],
    ["Projects", false, false],
    ["Bills alias", false, true],
    ["Bills.wrench", true, false],
    ["notes.txt", false, true],
  ]);
});

test("examples group apps, games and reusable libraries", () => {
  expect(SAMPLE_CATEGORIES.map((category) => category.label)).toEqual([
    "Apps",
    "Games",
    "Libraries",
  ]);
  expect(
    SAMPLES.filter((s) => s.category === "libraries")
      .map((s) => s.title)
      .sort(),
  ).toEqual(["Card Table Library", "Contacts Library", "Review Controls"]);
  expect(SAMPLES.filter((s) => s.category === "apps")).toHaveLength(30);
  expect(SAMPLES.filter((s) => s.category === "apps").map((s) => s.title)).toEqual(
    expect.arrayContaining(["Hello (Terminal)", "Tasks (Code)"]),
  );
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
    "Minesweeper",
    "Pinball",
    "Reaction Test",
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
