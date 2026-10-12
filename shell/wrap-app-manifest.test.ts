import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { installedWrapRows } from "./wrap-app-manifest.ts";
import { APP_TABLE } from "./app-table.ts";
import { SAMPLES } from "../apps/wrench/sample-catalog.ts";
import { parseProject, serializeProject } from "../sdk/wren/runtime/project-model.ts";

test("the native catalog and editable Wrap provider own distinct apps", async () => {
  expect(APP_TABLE.calc).toBeUndefined();
  expect(APP_TABLE.clock).toBeUndefined();
  expect(APP_TABLE.serpent).toBeUndefined();
  for (const id of ["classicube", "doom", "scummvm", "tic80", "tuxracer", "wasm4"])
    expect(APP_TABLE[id]?.category).toBe("legacy");

  const icons: Record<string, string> = {
    "serpent-app": "px-spiral",
    "arkanoid-app": "px-gamepad",
    "chomp-app": "px-ghost",
    "invaders-app": "px-alien",
    "mines-app": "px-bomb",
    "walls-app": "px-volleyball",
    "asteroids-app": "px-asteroid",
    pinball: "px-zap",
    reversi: "px-target",
    tetris: "px-blocks",
    "solitaire-example": "px-spade",
    "hearts-example": "px-heart",
    "tic-tac-toe": "px-grid-2x2",
    "app-20q": "px-wrench-question",
  };
  for (const sample of SAMPLES.filter((entry) => entry.category === "games")) {
    const source = await readFile(
      new URL(`../apps/wrench/samples/${sample.file}`, import.meta.url),
      "utf8",
    );
    const project = parseProject(source);
    const rows = installedWrapRows(`/Apps/Games/${sample.title}.wrap`, project);
    const game = rows.map(([, row]) => row).find((row) => row.category === "game");
    expect(game?.label).toBe(sample.title);
    expect(game?.icon).toBe(icons[rows.find(([, row]) => row === game)?.[0] ?? ""]);
    expect(game?.help).toBe(`wrap:/Apps/Games/${sample.title}.wrap`);
    expect(project.resources?.some((resource) => resource.name === "Help.md")).toBe(true);
  }
  for (const name of ["Calc", "Clock"]) {
    const source = await readFile(
      new URL(`../apps/${name.toLowerCase()}/${name.toLowerCase()}.wrap`, import.meta.url),
      "utf8",
    );
    const rows = installedWrapRows(`/Apps/Accessories/${name}.wrap`, parseProject(source));
    expect(rows[0]?.[1].label).toBe(name);
  }
});

test("a Wrap entry carries its Start menu choice in YAML", async () => {
  const source = await readFile(new URL("../apps/calc/calc.wrap", import.meta.url), "utf8");
  const project = parseProject(
    source.replace("category: accessories", "category: accessories\n        startMenu: false"),
  );
  expect(installedWrapRows("/Apps/Accessories/Calc.wrap", project)[0]?.[1].startMenu).toBe(false);
  expect(serializeProject(project)).toContain("startMenu: false");
});
