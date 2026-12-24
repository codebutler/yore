import { afterAll, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { bring } from "./brought.ts";

const at = mkdtempSync(join(tmpdir(), "yore-brought-"));
afterAll(() => {
  rmSync(at, { recursive: true });
});
const share = join(at, "share");
const top = join(at, "top");
const put = (path: string, text: string) => {
  mkdirSync(dirname(join(share, path)), { recursive: true });
  writeFileSync(join(share, path), text);
};

test("a program with a folder of its own comes with all of it, once", async () => {
  put("Game/game.exe", "MZ one");
  put("Game/data/level", "one");
  symlinkSync(at, join(share, "Game/out"));
  const folder = join(share, "Game");
  const path = await bring(join(folder, "game.exe"), { folder }, top);
  expect(path).toEndWith("/Game/game.exe");
  expect(readdirSync(dirname(path)).sort()).toEqual(["data", "game.exe"]);

  // Another program there is another one here, and the first stays as it was.
  put("Game/game.exe", "MZ two");
  const other = await bring(join(folder, "game.exe"), { folder }, top);
  expect(other).not.toBe(path);
  expect(readFileSync(path, "utf8")).toBe("MZ one");
  expect(await bring(join(folder, "game.exe"), { folder }, top)).toBe(other);
  expect(readdirSync(top)).toHaveLength(2);
});

test("one among other files comes with the libraries beside it", async () => {
  put("tool.exe", "MZ tool");
  put("lib.dll", "MZ lib");
  put("other.exe", "MZ other");
  put("letter.txt", "dear");
  const path = await bring(join(share, "tool.exe"), { folder: null }, top);
  expect(path).toEndWith("/tool/tool.exe");
  expect(readdirSync(dirname(path)).sort()).toEqual(["lib.dll", "tool.exe"]);
  expect(await bring(join(share, "tool.exe"), { folder: null }, top)).toBe(path);
});
