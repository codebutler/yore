import { afterAll, expect, test } from "bun:test";
import { closeSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { lstat, readdir, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { documentFolders, homeInSandbox, inGiven, withShared } from "./home.ts";

const at = realpathSync(mkdtempSync(join(tmpdir(), "yore-home-")));
afterAll(() => {
  rmSync(at, { recursive: true });
});
let homes = 0;
function newHome(...folders: string[]): string {
  const home = join(at, `home${String(homes++)}`);
  for (const it of ["", ...folders]) mkdirSync(join(home, it), { recursive: true });
  return home;
}

test("only folders that are really in the home folder are given", async () => {
  const home = newHome("Documents/Letters", "Media/Music", ".secret");
  const elsewhere = newHome("Pictures");
  await symlink(join(elsewhere, "Pictures"), join(home, "Pictures"));
  await symlink(".secret", join(home, "Videos"));
  await writeFile(join(home, "Public"), "a file");
  const named = [
    // Names that point at the home folder itself, spelled three ways.
    home,
    `${home}/`,
    join(home, "Documents/.."),
    join(home, "Documents"),
    join(home, "Documents/Letters"),
    join(home, "Media/Music"),
    join(home, "Pictures"),
    join(home, "Videos"),
    join(home, "Public"),
    join(home, "Downloads"),
    "/",
  ];
  expect(await documentFolders(home, named, [join(home, ".secret")])).toEqual([
    { path: join(home, "Documents"), empty: [] },
    { path: join(home, "Media/Music"), empty: [] },
  ]);
});

test("settings that are kept among the documents stay out of sight", async () => {
  const home = newHome("Documents/dotfiles/ssh", "Music");
  await writeFile(join(home, "Documents/dotfiles/zshrc"), "");
  await writeFile(join(home, "Music/bashrc"), "");
  const hidden = ["Documents/dotfiles/ssh", "Documents/dotfiles/zshrc", "Music/bashrc"].map((it) =>
    join(home, it),
  );
  const named = [join(home, "Documents"), join(home, "Music")];
  const given = await documentFolders(home, named, hidden);
  expect(given).toEqual([
    { path: join(home, "Documents"), empty: [join(home, "Documents/dotfiles")] },
  ]);
  expect(inGiven(join(home, "Documents/a.txt"), home, given)).toBe("Documents/a.txt");
  expect(inGiven(join(home, "Documents/dotfiles/new"), home, given)).toBeNull();
  expect(inGiven(join(home, "Music/bashrc"), home, given)).toBeNull();
  expect(inGiven(join(home, ".notes.txt"), home, given)).toBeNull();
  expect(inGiven(join(home, "notes.txt"), home, given)).toBeNull();
});

test("the folder the neighbors see is given by no name", async () => {
  const home = newHome("Documents/Public/Letters");
  const [documents, shared] = [join(home, "Documents"), join(home, "Documents/Public")];
  await symlink(shared, join(home, "Public"));
  await symlink(shared, join(home, "Music"));
  const named = [documents, join(home, "Public"), join(home, "Music"), join(shared, "Letters")];
  const hidden = await withShared(home, join(home, "Public"), []);
  expect(await documentFolders(home, named, hidden)).toEqual([
    { path: documents, empty: [shared] },
  ]);
  // None is set, or it is not there.
  expect(await withShared(home, `${home}/`, ["/x"])).toEqual(["/x"]);
  expect(await withShared(home, join(home, "None"), ["/x"])).toEqual(["/x"]);
});

// An open folder is asked where it is through /proc.
test.if(process.platform === "linux")(
  "what a program makes at the top of its home folder is in one of its own",
  async () => {
    const [home, own] = [newHome("Documents/dotfiles", "Media/Music"), join(at, "own")];
    // What it left of an earlier run: a link where a folder of the user's goes.
    mkdirSync(own);
    await writeFile(join(own, ".bash_profile"), "echo mine");
    await symlink(home, join(own, "Media"));
    const given = [
      { path: join(home, "Documents"), empty: [join(home, "Documents/dotfiles")] },
      { path: join(home, "Media/Music"), empty: [] },
    ];
    const { folders, covers } = await homeInSandbox(own, "/home", home, given);
    for (const { from } of folders) if (typeof from === "number") closeSync(from);
    expect(folders.map(({ to }) => to)).toEqual(["/home", "/home/Documents", "/home/Media/Music"]);
    // The one folder that is given by its path is Yore's.
    expect(folders[0]?.from).toBe(own);
    expect(folders.slice(1).every(({ from }) => typeof from === "number")).toBe(true);
    expect(covers).toEqual([{ at: "/home/Documents/dotfiles", isFolder: true }]);
    expect((await lstat(join(own, "Media/Music"))).isDirectory()).toBe(true);
    expect((await readdir(home)).sort()).toEqual(["Documents", "Media"]);
    expect(await readdir(join(home, "Media"))).toEqual(["Music"]);
  },
);
