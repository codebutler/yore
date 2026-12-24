import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { required } from "../../../../sdk/std/testing/required.ts";
import type { FileEntry } from "../../../../sdk/system/files.ts";
import { bindVfsFolders } from "../../../../sdk/system/testing/internal/folders.ts";
import { diskOf, dosPath, isAsItWas, programsIn } from "./games.ts";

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

// A folder is copied through /proc.
const linux = test.if(process.platform === "linux");

linux("a program among documents gets a folder of its own, whatever links lead there", async () => {
  const top = realpathSync(mkdtempSync(join(tmpdir(), "yore-dos-")));
  const [home, disk] = [join(top, "home"), join(top, "disk")];
  for (const path of ["Papers/Keen", "Play"]) mkdirSync(join(disk, path), { recursive: true });
  mkdirSync(home);
  symlinkSync(join(disk, "Papers"), join(home, "documents"));
  symlinkSync(join(disk, "Play"), join(home, "games"));
  for (const path of ["Papers/GAME.EXE", "Papers/letter.txt", "Papers/Keen/KEEN.EXE"])
    writeFileSync(join(disk, path), path);
  // What another computer shares.
  const nas = join(top, "nas");
  mkdirSync(join(nas, "Duke/DATA"), { recursive: true });
  for (const path of ["Duke/DUKE.EXE", "Duke/DATA/ONE.MAP"]) writeFileSync(join(nas, path), path);
  symlinkSync(join(disk, "Papers"), join(nas, "Duke/papers"));
  const release = bindVfsFolders({
    isShared: (path) => path.startsWith(`${nas}/`),
    folder: (name) => (name === "home" ? home : join(home, name)),
    appDataFolder: (id) => join(home, "Library", id),
    realPath: (path) => realpath(path).catch(() => null),
    list: (path) => Promise.resolve(readdirSync(path).map((name) => ({ name }) as FileEntry)),
  });
  try {
    const asked: string[] = [];
    const agrees = (folder: string) => {
      asked.push(folder);
      return Promise.resolve(true);
    };
    const own = await diskOf(join(disk, "Papers/GAME.EXE"), join(home, "games"), agrees);
    expect(own).toEqual({
      folder: join(disk, "Play/GAME"),
      program: "GAME.EXE",
      from: join(disk, "Papers/GAME.EXE"),
      was: expect.any(String) as string,
    });
    // Another one that is called so is not the one that was copied.
    const { from = "", was } = required(own, "the copied game");
    expect(await isAsItWas(from, was)).toBe(true);
    writeFileSync(from, "another");
    expect(await isAsItWas(from, was)).toBe(false);
    expect(await isAsItWas(from, undefined)).toBe(true);
    // One that can't be copied leaves no folder.
    const games = readdirSync(join(disk, "Play"));
    await expect(
      diskOf(join(disk, "Papers/GONE.EXE"), join(home, "games"), agrees),
    ).rejects.toThrow();
    expect(readdirSync(join(disk, "Play"))).toEqual(games);
    expect(readdirSync(join(disk, "Play/GAME"))).toEqual(["GAME.EXE"]);
    expect(asked).toEqual([]);

    const keen = join(disk, "Papers/Keen");
    expect(await diskOf(join(keen, "KEEN.EXE"), join(home, "games"), agrees)).toEqual({
      folder: keen,
      program: "KEEN.EXE",
    });
    expect(asked).toEqual([keen]);

    const duke = await diskOf(join(nas, "Duke/DUKE.EXE"), join(home, "games"), agrees);
    expect(duke).toEqual({
      folder: join(disk, "Play/Duke"),
      program: "DUKE.EXE",
      from: join(nas, "Duke/DUKE.EXE"),
    });
    expect(readdirSync(join(disk, "Play/Duke")).sort()).toEqual(["DATA", "DUKE.EXE"]);
    expect(readdirSync(join(disk, "Play/Duke/DATA"))).toEqual(["ONE.MAP"]);
    expect(asked).toEqual([keen]);
  } finally {
    release();
    rmSync(top, { recursive: true });
  }
});
