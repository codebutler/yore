import { expect, test } from "bun:test";
import { mkdtempSync, realpathSync } from "node:fs";
import { chmod, mkdir, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { filledFolder, singleFolder } from "./folders.ts";
import { madeWhole, unfinishedName } from "./unfinished.ts";

/** No process has a number as high. */
const NOBODY = 2 ** 30;

async function inFolder(work: (top: string) => Promise<void>) {
  const top = realpathSync(mkdtempSync(join(tmpdir(), "yore-unfinished-")));
  try {
    await work(top);
  } finally {
    await rm(top, { recursive: true });
  }
}

async function left(top: string, name: string, days: number): Promise<string> {
  await mkdir(join(top, name, "GAME"), { recursive: true });
  const when = Date.now() / 1000 - days * 24 * 60 * 60;
  await utimes(join(top, name), when, when);
  return name;
}

test("what a crash left goes once it is surely ours, and old", () =>
  inFolder(async (top) => {
    const gone = await left(top, unfinishedName(NOBODY), 2);
    const elsewhere = unfinishedName(NOBODY).replace(/new-[\da-f]{12}/, "new-0123456789ab");
    const stay = [
      await left(top, unfinishedName(NOBODY), 0),
      await left(top, unfinishedName(), 2),
      await left(top, elsewhere, 2),
      await left(top, ".yore-new-mine", 2),
      await left(top, `new-${String(NOBODY)}-${crypto.randomUUID()}`, 2),
    ];
    await madeWhole(top, () => Promise.resolve());
    const now = await readdir(top);
    expect(now).not.toContain(gone);
    expect(now.sort()).toEqual(stay.sort());
  }));

test("a folder has its name only once it is whole", () =>
  inFolder(async (top) => {
    const seen: string[][] = [];
    const make = () =>
      filledFolder(top, "GAME", async (folder) => {
        await writeFile(join(folder, "PLAY.EXE"), "MZ");
        seen.push((await readdir(top)).filter((name) => !name.startsWith(".")));
      });
    expect(await make()).toBe(join(top, "GAME"));
    expect(await make()).toBe(join(top, "GAME 2"));
    expect(seen).toEqual([[], ["GAME"]]);
    expect((await readdir(top)).sort()).toEqual(["GAME", "GAME 2"]);
    expect(await readFile(join(top, "GAME 2/PLAY.EXE"), "utf8")).toBe("MZ");
  }));

test("a folder that came read-only gets its name too", () =>
  inFolder(async (top) => {
    const folder = await filledFolder(top, "GAME", (made) => chmod(made, 0o555));
    await writeFile(join(folder, "SAVE"), "1");
    expect(await readdir(folder)).toEqual(["SAVE"]);
    // The same of one that holds a single one.
    await mkdir(join(top, "OTHER/INNER"), { recursive: true });
    await chmod(join(top, "OTHER/INNER"), 0o555);
    await singleFolder(join(top, "OTHER"));
    expect(await readdir(join(top, "OTHER"))).toEqual([]);
  }));

test("two that are made at once get a name each, and one that fails leaves nothing", () =>
  inFolder(async (top) => {
    const make = (text: string) =>
      filledFolder(top, "GAME", (folder) => writeFile(join(folder, "SAVE"), text));
    const made = await Promise.all([make("one"), make("two")]);
    expect([...made].sort()).toEqual([join(top, "GAME"), join(top, "GAME 2")]);
    expect(await Promise.all(made.map((path) => readFile(join(path, "SAVE"), "utf8")))).toEqual([
      "one",
      "two",
    ]);
    const failed = await filledFolder(top, "GAME", () =>
      Promise.reject(new Error("The other side is gone.")),
    ).catch(String);
    expect(failed).toContain("The other side is gone.");
    expect((await readdir(top)).sort()).toEqual(["GAME", "GAME 2"]);
  }));
