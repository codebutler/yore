import { afterAll, expect, test } from "bun:test";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { unfinishedName } from "../shelf/unfinished.ts";
import { bring } from "./brought.ts";

// A folder is copied through /proc.
const linux = test.if(process.platform === "linux");

/** No process has a number as high. */
const NOBODY = 2 ** 30;

const at = realpathSync(mkdtempSync(join(tmpdir(), "yore-brought-")));
afterAll(() => {
  rmSync(at, { recursive: true });
});
const share = join(at, "share");
const top = join(at, "top");
const put = (path: string, text: string) => {
  mkdirSync(dirname(join(share, path)), { recursive: true });
  writeFileSync(join(share, path), text);
};

linux("a program with a folder of its own comes with all of it, once", async () => {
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

linux("one among other files comes with the libraries beside it", async () => {
  put("tool.exe", "MZ tool");
  put("lib.dll", "MZ lib");
  put("other.exe", "MZ other");
  put("letter.txt", "dear");
  const path = await bring(join(share, "tool.exe"), { folder: null }, top);
  expect(path).toEndWith("/tool/tool.exe");
  expect(readdirSync(dirname(path)).sort()).toEqual(["lib.dll", "tool.exe"]);
  expect(await bring(join(share, "tool.exe"), { folder: null }, top)).toBe(path);
});

linux("a library that is a link comes when it leads to a file beside the program", async () => {
  /** Whether a copy was made: only then what a crash left is removed. */
  const made = async (path: string, folder: string | null) => {
    const left = join(top, unfinishedName(NOBODY));
    mkdirSync(left, { recursive: true });
    utimesSync(left, 0, 0);
    const copy = await bring(path, { folder }, top);
    const is = !existsSync(left);
    rmSync(left, { recursive: true, force: true });
    return { copy, is };
  };
  writeFileSync(join(at, "far.dll"), "MZ far");
  for (const own of [true, false]) {
    const folder = join(share, own ? "Linked" : "Many");
    put(`${basename(folder)}/tool.exe`, `MZ ${folder}`);
    put(`${basename(folder)}/real.dll`, "MZ real");
    symlinkSync("real.dll", join(folder, "near.dll"));
    symlinkSync(join(at, "far.dll"), join(folder, "far.dll"));
    symlinkSync(at, join(folder, "out"));
    const start = () => made(join(folder, "tool.exe"), own ? folder : null);

    const first = await start();
    expect(first.is).toBe(true);
    const near = join(dirname(first.copy), "near.dll");
    expect(lstatSync(near).isFile()).toBe(true);
    expect(readFileSync(near, "utf8")).toBe("MZ real");
    expect(readdirSync(dirname(first.copy)).sort()).toEqual(["near.dll", "real.dll", "tool.exe"]);
    // The next start has that copy, though a library is missing in it.
    expect(await start()).toEqual({ copy: first.copy, is: false });

    // With the library there, it is another program.
    rmSync(join(folder, "far.dll"));
    put(`${basename(folder)}/far.dll`, "MZ far");
    const second = await start();
    expect(second.is).toBe(true);
    expect(readFileSync(join(dirname(second.copy), "far.dll"), "utf8")).toBe("MZ far");
    expect(await start()).toEqual({ copy: second.copy, is: false });
  }
});

linux(
  "the same program from folders of other names is copied for each, and what one saved stays",
  async () => {
    for (const at of ["Ann/Quake", "Bob/Quake 2"]) put(`${at}/q.exe`, "MZ quake");
    const from = (at: string) => bring(join(share, at, "q.exe"), { folder: join(share, at) }, top);
    const first = await from("Ann/Quake");
    writeFileSync(join(dirname(first), "saved.dat"), "level 7");
    const second = await from("Bob/Quake 2");
    expect(second).toEndWith("/Quake 2/q.exe");
    expect(second).not.toBe(first);
    expect(readFileSync(join(dirname(first), "saved.dat"), "utf8")).toBe("level 7");
    expect(await from("Ann/Quake")).toBe(first);
    // The same by another name.
    put("Ann/Quake/r.exe", "MZ quake");
    rmSync(join(share, "Ann/Quake/q.exe"));
    const renamed = await bring(
      join(share, "Ann/Quake/r.exe"),
      { folder: join(share, "Ann/Quake") },
      top,
    );
    expect(renamed).toEndWith("/Quake/r.exe");
    expect(readFileSync(join(dirname(first), "saved.dat"), "utf8")).toBe("level 7");
  },
);

linux("a copy the program is gone from is left alone", async () => {
  put("Gone/g.exe", "MZ gone");
  const from = () => bring(join(share, "Gone/g.exe"), { folder: join(share, "Gone") }, top);
  const first = await from();
  writeFileSync(join(dirname(first), "saved.dat"), "mine");
  rmSync(first);
  const second = await from();
  expect(second).not.toBe(first);
  expect(readFileSync(join(dirname(first), "saved.dat"), "utf8")).toBe("mine");
  expect(await from()).toBe(second);
});

linux("no name leads out of the copies", async () => {
  const before = readdirSync(top);
  for (const name of ["...exe", "..exe", ".exe", " ...exe"]) {
    put(name, `MZ ${name}`);
    const path = await bring(join(share, name), { folder: null }, top);
    expect(basename(path)).toBe(name);
    expect(dirname(dirname(dirname(path)))).toBe(top);
    expect(basename(dirname(path))).not.toStartWith(".");
  }
  put("game.exe", "MZ three");
  expect(bring(join(share, "game.exe"), { folder: `${share}/Game/..` }, top)).rejects.toThrow(
    "not where it says",
  );
  for (const name of before) expect(readdirSync(top)).toContain(name);
  expect(readdirSync(top).filter((name) => name.startsWith("."))).toEqual([]);
});

linux("a copy that a crash left is removed, and one that is still made is not", async () => {
  const [left, made, users] = [unfinishedName(NOBODY), unfinishedName(), "new-game"];
  for (const name of [left, made, users]) {
    mkdirSync(join(top, name), { recursive: true });
    writeFileSync(join(top, name, "level"), "one");
    utimesSync(join(top, name), 0, 0);
  }
  put("late.exe", "MZ late");
  await bring(join(share, "late.exe"), { folder: null }, top);
  const now = readdirSync(top);
  expect(now).not.toContain(left);
  for (const name of [made, users]) expect(now).toContain(name);
  for (const name of [made, users]) rmSync(join(top, name), { recursive: true });
});
