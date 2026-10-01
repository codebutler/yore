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
    expect(await builtInAppProblems("greeter", { ...GREETER, kind: "game" })).toEqual([
      'greeter: the manifest\'s kind is "game", the project\'s is "app"',
    ]);
    expect(await builtInAppProblems("greeter", { ...GREETER, scheme: "hello" })).toEqual([
      'greeter: the manifest\'s scheme is "hello", the project\'s is "greeter"',
    ]);
    const { help: _help, ...noHelp } = GREETER;
    expect(await builtInAppProblems("greeter", noHelp)).toEqual(["greeter: no help page"]);
  });
});

test("every built-in made app in the app table agrees with its project", async () => {
  for (const [id, row] of Object.entries(APP_TABLE)) {
    if (!("wrench" in row)) continue;
    const manifest = row as unknown as BuiltInAppManifest;
    expect(await builtInAppProblems(id, manifest)).toEqual([]);
    expect(existsSync(fileURLToPath(new URL(`../${manifest.help}`, import.meta.url)))).toBe(true);
  }
});
