// Built-in made apps (gap B1 of the game-rewrite readiness plan): an app
// that ships as a Wrench project in its folder registers under exactly the
// id, kind, category, scheme and help its manifest declares, and those
// agree with the project's own app block.

import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { builtInApp, builtInAppProblems, type BuiltInAppManifest } from "./built-in-apps.ts";
import { APP_TABLE } from "./app-table.ts";
import { SAMPLES } from "../apps/wrench/sample-catalog.ts";
import { builtInProgram } from "../sdk/wren/runtime/made-app.ts";
import { fetchAppHelp } from "../apps/help/store.ts";

const GREETER: BuiltInAppManifest = {
  label: "Greeter",
  kind: "app",
  category: "accessories",
  icon: "px-mood-happy",
  description: "Says hello.",
  keywords: ["hello"],
  help: "test-fixtures/built-in-app/help.md",
  scheme: "greeter",
  wrench: new URL("../test-fixtures/built-in-app/greeter.wrench", import.meta.url).href,
};

describe("builtInApp", () => {
  test("registers what the manifest declares, and runs the project", () => {
    const row = builtInApp("greeter", GREETER);
    expect(row).toMatchObject({
      label: "Greeter",
      kind: "app",
      category: "accessories",
      icon: "px-mood-happy",
      scheme: "greeter",
      help: "test-fixtures/built-in-app/help.md",
      wrench: GREETER.wrench,
    });
    expect(typeof row.module).toBe("function");
    expect(row.contextItems?.().map((i) => i.label)).toEqual(["Open in Wrench"]);
  });

  test("a manifest that agrees with its project has no problems", async () => {
    expect(await builtInAppProblems("greeter", GREETER)).toEqual([]);
  });

  test("a manifest that disagrees with its project says where", async () => {
    expect(await builtInAppProblems("greeter", { ...GREETER, kind: "wallpaper" })).toEqual([
      'greeter: the manifest\'s kind is "wallpaper", the project\'s is "app"',
    ]);
    expect(await builtInAppProblems("greeter", { ...GREETER, scheme: "hello" })).toEqual([
      'greeter: the manifest\'s scheme is "hello", the project\'s is "greeter"',
    ]);
    const { help: _help, ...noHelp } = GREETER;
    expect(await builtInAppProblems("greeter", noHelp)).toEqual(["greeter: no help page"]);
  });
});

describe("a project with two entries (B2)", () => {
  const TWINS = new URL("../test-fixtures/built-in-app/twins.wrench", import.meta.url).href;
  const desk: BuiltInAppManifest = {
    label: "Twin",
    kind: "wallpaper",
    category: "wallpaper",
    icon: "px-spiral",
    help: "test-fixtures/built-in-app/help.md",
    wrench: TWINS,
  };
  const win: BuiltInAppManifest = { ...desk, kind: "app", category: "game-beta" };
  const table = {
    twin: builtInApp("twin", desk),
    "twin-app": builtInApp("twin-app", win),
  };

  test("each entry's row agrees with its entry", async () => {
    expect(await builtInAppProblems("twin", desk, table)).toEqual([]);
    expect(await builtInAppProblems("twin-app", win, table)).toEqual([]);
  });

  test("a row that is not one of the project's entries, or disagrees with its own", async () => {
    expect(await builtInAppProblems("twins", desk, table)).toEqual([
      'twins: the project has no entry "twins" (it has twin, twin-app)',
    ]);
    expect(await builtInAppProblems("twin", { ...desk, category: "game" }, table)).toEqual([
      'twin: the manifest\'s category is "game", its entry\'s is "wallpaper"',
    ]);
  });

  test("an entry starts at a form of the project", async () => {
    const bad = `data:text/plain,${encodeURIComponent(
      (await (await fetch(TWINS)).text()).replace("startup: f_desk", "startup: f_gone"),
    )}`;
    expect(await builtInAppProblems("twin", { ...desk, wrench: bad })).toEqual([
      'twin: its entry starts at "f_gone", which is not a form',
    ]);
  });

  test("every entry has its row in the table", async () => {
    const { "twin-app": _gone, ...one } = table;
    expect(await builtInAppProblems("twin", desk, one)).toEqual([
      'twin: the project\'s entry "twin-app" has no row in the app table',
    ]);
  });
});

test("every built-in made app in the app table agrees with its project", async () => {
  for (const [id, row] of Object.entries(APP_TABLE)) {
    if (!("wrench" in row)) continue;
    const manifest = row as unknown as BuiltInAppManifest;
    expect(await builtInAppProblems(id, manifest, APP_TABLE)).toEqual([]);
    if (row.help?.endsWith(".wrench"))
      expect((await fetchAppHelp(row.help)).startsWith(`# ${manifest.label}`)).toBe(true);
    else expect(existsSync(fileURLToPath(new URL(`../${row.help}`, import.meta.url)))).toBe(true);
  }
});

test("Serpent keeps its desktop toy and has a windowed Games entry", () => {
  expect(APP_TABLE.serpent?.kind).toBe("wallpaper");
  expect(APP_TABLE.serpent?.category).toBe("wallpaper");
  expect(APP_TABLE["serpent-app"]?.category).toBe("game");
});

test("Wrench games appear in Games with their original icons; older engines live in Legacy", () => {
  const icons = {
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
  for (const [id, icon] of Object.entries(icons)) {
    expect(APP_TABLE[id]?.category).toBe("game");
    expect(APP_TABLE[id]?.icon).toBe(icon);
    expect(APP_TABLE[id]?.startMenu).not.toBe(false);
    expect(APP_TABLE[id]?.wrench).toBeTruthy();
  }
  for (const id of ["classicube", "doom", "scummvm", "tic80", "tuxracer", "wasm4"])
    expect(APP_TABLE[id]?.category).toBe("legacy");
});

test("every Wrench game example has a Games shortcut to its committed project", () => {
  for (const sample of SAMPLES.filter((entry) => entry.category === "games")) {
    const row = Object.values(APP_TABLE).find(
      (app) => app.category === "game" && app.wrench?.endsWith(`/${sample.file}`),
    );
    expect(row?.label).toBe(sample.title);
    expect(row?.category).toBe("game");
    expect(row?.startMenu).not.toBe(false);
    expect((row as BuiltInAppManifest | undefined)?.libraries ?? {}).toEqual(
      sample.libraries ?? {},
    );
  }
});

test("a built-in game carries its bundled library into the Wrench run", async () => {
  const manifest = APP_TABLE["solitaire-example"] as BuiltInAppManifest;
  const program = await builtInProgram(
    manifest.wrench,
    manifest.label,
    "/Apps/Games",
    "solitaire-example",
    manifest.libraries,
  )();
  expect(program.libraries?.["/Home/Library/Wrench/Libraries/Card Table.wrench"]).toContain(
    "class PlayingCards",
  );
});
