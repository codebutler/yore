import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync } from "node:fs";
import { link, mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  copyInto,
  folderName,
  freshFolder,
  isIn,
  isName,
  onlyFiles,
  unpack,
  wayOut,
} from "./folders.ts";

async function inFolder(work: (top: string, game: string) => Promise<void>) {
  const top = realpathSync(mkdtempSync(join(tmpdir(), "yore-shelf-")));
  try {
    const game = join(top, "GAME");
    await mkdir(join(game, "DATA"), { recursive: true });
    await writeFile(join(game, "PLAY.EXE"), "MZ");
    await writeFile(join(top, "secret"), "secret");
    await work(top, game);
  } finally {
    await rm(top, { recursive: true });
  }
}

test("no name somebody else chose leads out of a folder", () =>
  inFolder(async (top, game) => {
    for (const name of ["", ".", "..", " ..", "...", "/", "../..", ". . /x", ".hidden"]) {
      const safe = folderName(name);
      expect([name, isName(safe), safe.startsWith(".")]).toEqual([name, true, false]);
      expect(dirname(await freshFolder(join(top, "new"), name))).toBe(join(top, "new"));
    }
    expect(["", ".", "..", "a/b"].filter(isName)).toEqual([]);
    await mkdir(join(top, "to"));
    await copyInto(game, join(top, "to"), ["../secret"]).then(
      () => expect.unreachable(),
      (error: unknown) => {
        expect(String(error)).toContain("../secret");
      },
    );
    expect(await readdir(join(top, "to"))).toEqual([]);
  }));

test("a link that leads out of a folder that was there is told, and one inside is not", () =>
  inFolder(async (_, game) => {
    await symlink("..", join(game, "DATA/BACK"));
    expect(await wayOut(game)).toBeNull();
    for (const [name, to] of Object.entries({
      UP: "../..",
      ROOT: "/",
      LATER: "../../new",
    })) {
      await symlink(to, join(game, "DATA", name));
      expect(await wayOut(game)).toBe(`DATA/${name}`);
      await rm(join(game, "DATA", name));
    }
  }));

test("what came out of an archive has no links, and no file from elsewhere", () =>
  inFolder(async (top, game) => {
    await symlink("../..", join(game, "DATA/UP"));
    await symlink("PLAY.EXE", join(game, "GO.EXE"));
    // Two names in the folder for one file lead nowhere else.
    await link(join(game, "PLAY.EXE"), join(game, "DATA/PLAY.EXE"));
    await onlyFiles(game);
    expect((await readdir(game)).sort()).toEqual(["DATA", "PLAY.EXE"]);
    expect(await readdir(join(game, "DATA"))).toEqual(["PLAY.EXE"]);
    await link(join(top, "secret"), join(game, "DATA/SAVE"));
    await onlyFiles(game).then(
      () => expect.unreachable(),
      (error: unknown) => {
        expect(String(error)).toContain("DATA/SAVE");
      },
    );
  }));

test.if(Bun.which("bsdtar") !== null)("an archive with a link is unpacked without it", () =>
  inFolder(async (top, game) => {
    await symlink("../..", join(game, "UP"));
    const file = join(top, "Game.tar");
    execFileSync("bsdtar", ["-c", "-f", file, "-C", top, "GAME"]);
    const folder = await unpack(file, join(top, "games"));
    expect((await readdir(folder)).sort()).toEqual(["DATA", "PLAY.EXE"]);
    expect(await readFile(join(folder, "PLAY.EXE"), "utf8")).toBe("MZ");
  }),
);

test("everything is in the root folder, and a longer name is not in a shorter one", () => {
  expect(isIn("/", "/home/ann")).toBe(true);
  expect(isIn("/", "/")).toBe(true);
  expect(isIn("/home/ann", "/home/ann/Games")).toBe(true);
  expect(isIn("/home/ann", "/home/anna")).toBe(false);
  expect(isIn("/home/ann", "/")).toBe(false);
});
