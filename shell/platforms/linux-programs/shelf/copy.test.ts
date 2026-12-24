import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyFolder, copyInto } from "./copy.ts";

// An open folder is reached through /proc.
const linux = test.if(process.platform === "linux");

async function places(work: (it: { share: string; ours: string }) => Promise<void>) {
  const top = realpathSync(mkdtempSync(join(tmpdir(), "yore-copy-")));
  const [share, ours] = [join(top, "share"), join(top, "ours")];
  await mkdir(join(share, "Game/DATA"), { recursive: true });
  await mkdir(ours);
  await writeFile(join(share, "Game/PLAY.EXE"), "MZ");
  await writeFile(join(share, "Game/DATA/ONE.MAP"), "one");
  await writeFile(join(ours, "secret"), "secret");
  try {
    await work({ share, ours });
  } finally {
    await rm(top, { recursive: true });
  }
}

test("only names of files are copied by name", () =>
  places(async ({ share, ours }) => {
    await mkdir(join(ours, "to"));
    expect(copyInto(join(share, "Game"), join(ours, "to"), ["../../ours/secret"])).rejects.toThrow(
      "not the name of a file",
    );
    expect(await readdir(join(ours, "to"))).toEqual([]);
  }));

linux("a copy of what may only be read can be written to and removed", () =>
  places(async ({ share, ours }) => {
    const game = join(share, "Game");
    await chmod(join(game, "PLAY.EXE"), 0o444);
    await chmod(join(game, "DATA/ONE.MAP"), 0o777);
    await chmod(join(game, "DATA"), 0o555);
    await chmod(game, 0o555);
    try {
      const copy = await copyFolder(game, join(ours, "games"));
      expect(copy).toBe(join(ours, "games/Game"));
      const modeOf = async (path: string) => (await stat(join(copy, path))).mode & 0o722;
      expect(await modeOf("PLAY.EXE")).toBe(0o600);
      expect(await modeOf("DATA")).toBe(0o700);
      // Nobody else may write to it.
      expect(await modeOf("DATA/ONE.MAP")).toBe(0o700);
      await writeFile(join(copy, "DATA/SAVE"), "saved");
      expect(await readFile(join(copy, "DATA/ONE.MAP"), "utf8")).toBe("one");
      await rm(copy, { recursive: true });
    } finally {
      for (const path of [game, join(game, "DATA")]) await chmod(path, 0o755);
    }
  }),
);

linux("a file of more than one piece arrives whole", () =>
  places(async ({ share, ours }) => {
    const bytes = new Uint8Array((1 << 21) + 7).map((_, at) => (at * 31) % 251);
    await writeFile(join(share, "Game/BIG.DAT"), bytes);
    const copy = await copyFolder(join(share, "Game"), ours);
    expect(Buffer.compare(await readFile(join(copy, "BIG.DAT")), bytes)).toBe(0);
  }),
);

linux("links out of the folder and pipes stay out, asked for by name or not", () =>
  places(async ({ share, ours }) => {
    const game = join(share, "Game");
    await symlink(ours, join(game, "OUT"));
    await symlink(join(ours, "secret"), join(game, "DATA/SECRET"));
    execFileSync("mkfifo", [join(game, "PIPE")]);
    const copy = await copyFolder(game, ours);
    expect((await readdir(copy)).sort()).toEqual(["DATA", "PLAY.EXE"]);
    expect(await readdir(join(copy, "DATA"))).toEqual(["ONE.MAP"]);
    const some = join(ours, "some");
    await mkdir(some);
    await copyInto(game, some, ["PLAY.EXE", "OUT", "DATA", "PIPE"]);
    expect(await readdir(some)).toEqual(["PLAY.EXE"]);
  }),
);

linux("a link to a file in the folder is that file, and the others are told", () =>
  places(async ({ share, ours }) => {
    const game = join(share, "Game");
    await symlink("../PLAY.EXE", join(game, "DATA/START.EXE"));
    await symlink(join(ours, "secret"), join(game, "DATA/SECRET"));
    await symlink("DATA", join(game, "MAPS"));
    await symlink("gone", join(game, "GONE"));
    const copy = join(ours, "copy");
    await mkdir(copy);
    const left = await copyInto(game, copy);
    expect(left.sort((a, b) => a.path.localeCompare(b.path))).toEqual([
      { path: "DATA/SECRET", to: join(ours, "secret") },
      { path: "GONE", to: "gone" },
      { path: "MAPS", to: "DATA" },
    ]);
    expect(await readFile(join(copy, "DATA/START.EXE"), "utf8")).toBe("MZ");
    expect((await lstat(join(copy, "DATA/START.EXE"))).isFile()).toBe(true);
    expect((await readdir(copy)).sort()).toEqual(["DATA", "PLAY.EXE"]);
  }),
);

linux("a folder that became a link is not copied, and leaves nothing", () =>
  places(async ({ share, ours }) => {
    await mkdir(join(ours, "Game"));
    await writeFile(join(ours, "Game/letter"), "dear");
    const games = join(ours, "games");
    await rename(share, `${share}.old`);
    await symlink(ours, share);
    expect(copyFolder(join(share, "Game"), games)).rejects.toThrow("link");
    expect(await readdir(games)).toEqual([]);
  }),
);

linux("a folder is not copied into itself", () =>
  places(async ({ share }) => {
    const game = join(share, "Game");
    expect(copyFolder(game, join(game, "DATA"))).rejects.toThrow("into itself");
    expect(await readdir(join(game, "DATA"))).toEqual(["ONE.MAP"]);
  }),
);
