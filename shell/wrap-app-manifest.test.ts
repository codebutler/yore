import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { installedWrapRows } from "./wrap-app-manifest.ts";
import { APP_TABLE } from "./app-table.ts";
import { SAMPLES } from "../apps/wrench/sample-catalog.ts";
import {
  parseProject,
  serializeProject,
  setProjectInfo,
} from "../sdk/wren/runtime/project-model.ts";
import { CREDITS } from "../sdk/system/apps/credits.ts";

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
    const rows = installedWrapRows(`/Apps/Games/${sample.title}.wap`, project);
    const game = rows.map(([, row]) => row).find((row) => row.category === "game");
    expect(game?.label).toBe(sample.title);
    expect(game?.icon).toBe(icons[rows.find(([, row]) => row === game)?.[0] ?? ""]);
    expect(game?.help).toBe(`wap:/Apps/Games/${sample.title}.wap`);
    expect(project.resources?.some((resource) => resource.name === "Help.md")).toBe(true);
  }
  for (const name of ["Calc", "Clock"]) {
    const source = await readFile(
      new URL(`../apps/${name.toLowerCase()}/${name.toLowerCase()}.wap`, import.meta.url),
      "utf8",
    );
    const rows = installedWrapRows(`/Apps/Accessories/${name}.wap`, parseProject(source));
    expect(rows[0]?.[1].label).toBe(name);
  }
});

test("a Wrap entry carries its Start menu choice in YAML", async () => {
  const source = await readFile(new URL("../apps/calc/calc.wap", import.meta.url), "utf8");
  const project = parseProject(
    source.replace("category: accessories", "category: accessories\n        startMenu: false"),
  );
  expect(installedWrapRows("/Apps/Accessories/Calc.wap", project)[0]?.[1].startMenu).toBe(false);
  expect(serializeProject(project)).toContain("startMenu: false");
});

test("a Wrap's credits are its row's, as a native manifest's are", async () => {
  const source = await readFile(new URL("../apps/calc/calc.wap", import.meta.url), "utf8");
  const project = parseProject(source);
  const credited = setProjectInfo(project, {
    app: { ...project.project.app, credits: ["libarchive"], openWithExts: ["iso"] },
  });
  const row = installedWrapRows("/Apps/Accessories/Calc.wap", credited)[0]?.[1];
  expect(row?.credits).toEqual([CREDITS.libarchive]);
  expect(row?.secondaryOpens).toEqual([{ type: "file", ext: ["iso"] }]);
});

test("a Wrap's scheme belongs to its window app alone", async () => {
  for (const sample of SAMPLES.filter((entry) => entry.category === "games")) {
    const source = await readFile(
      new URL(`../apps/wrench/samples/${sample.file}`, import.meta.url),
      "utf8",
    );
    const project = parseProject(source);
    const rows = installedWrapRows(`/Apps/Games/${sample.title}.wap`, project);
    const claimants = rows.filter(([, row]) => row.scheme).map(([id]) => id);
    if (!project.project.app.scheme) expect(claimants).toEqual([]);
    else expect(claimants).toEqual([`${project.project.app.scheme}-app`]);
  }
});
