import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  decodeIconCommands,
  paintIconCommands,
} from "../../sdk/platform/renderer/icon-commands.mjs";

const directory = fileURLToPath(new URL("../../img/icons/pixelarticons-pro/", import.meta.url));

test("each Pro icon is individually licensed and decodes into drawable artwork", () => {
  const names = readdirSync(directory);
  expect(names.length).toBeGreaterThan(0);
  expect(names.every((name) => name.endsWith(".picon"))).toBe(true);
  for (const name of names) {
    const source = readFileSync(join(directory, name), "utf8");
    expect(source).toContain("Copyright (c) Halfmage / Gerrit Halfmann");
    expect(source).toContain("purchased Pixelarticons Pro license");
    const commands = decodeIconCommands(source);
    expect(commands.paths.length, name).toBeGreaterThan(0);
    const painted: string[] = [];
    const canvas = {
      save: () => {},
      restore: () => {},
      translate: () => {},
      scale: () => {},
    };
    paintIconCommands(commands, canvas, { left: 0, top: 0, width: 24, height: 24 }, (path) =>
      painted.push(path),
    );
    expect(painted).toEqual(commands.paths);
  }
});
