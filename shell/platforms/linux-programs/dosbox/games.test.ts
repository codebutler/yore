import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dosPath, programsIn } from "./games.ts";

let root = "";
beforeEach(() => {
  root = join(mkdtempSync(join(tmpdir(), "yore-dos-")), "Commander Keen");
  mkdirSync(join(root, "Extra Files"), { recursive: true });
});
afterEach(() => {
  rmSync(join(root, ".."), { recursive: true, force: true });
});

test("the game is started, not what sets it up", async () => {
  for (const name of ["SETUP.EXE", "order.exe", "Comm4.exe", "Extra Files/a.com", "readme.txt"])
    writeFileSync(join(root, name), "");
  expect(await programsIn(root)).toEqual([
    "Comm4.exe",
    "order.exe",
    join("Extra Files", "a.com"),
    "SETUP.EXE",
  ]);
  expect(await dosPath(root, join("Extra Files", "a.com"))).toEqual(["EXTRAF~1", "A.COM"]);
});
