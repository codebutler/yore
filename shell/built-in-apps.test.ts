// Built-in made apps (gap B1 of the game-rewrite readiness plan): an app
// that ships as a Wrench project in its folder registers under exactly the
// id, kind, category, scheme and help its manifest declares, and those
// agree with the project's own app block.

import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { builtInApp, builtInAppProblems, type BuiltInAppManifest } from "./built-in-apps.ts";
import { APP_TABLE } from "./app-table.ts";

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
      startMenu: false,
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
    expect(existsSync(fileURLToPath(new URL(`../${manifest.help}`, import.meta.url)))).toBe(true);
  }
});

test("Serpent remains a desktop toy without a Start menu listing", () => {
  expect(APP_TABLE.serpent?.kind).toBe("wallpaper");
  expect(APP_TABLE.serpent?.category).toBe("wallpaper");
  expect(APP_TABLE["serpent-app"]?.category).toBe("hidden");
});
