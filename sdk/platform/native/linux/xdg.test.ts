import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeUserFolders, parseUserDirs, xdgFolders } from "./xdg.ts";

let home = "";
beforeEach(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), "yore-xdg-")));
});
afterEach(() => rm(home, { recursive: true, force: true }));

test("with nothing set, the folders are the usual ones in the home folder", () => {
  const folders = xdgFolders({}, home);
  expect(folders.config).toBe(join(home, ".config"));
  expect(folders.data).toBe(join(home, ".local/share"));
  expect(folders.dataDirs).toEqual(["/usr/local/share", "/usr/share"]);
  expect(folders.runtime).toBeNull();
  expect(folders.user.desktop).toBe(join(home, "Desktop"));
  expect(folders.user.movies).toBe(join(home, "Videos"));
});

test("user-dirs.dirs names the user's folders", async () => {
  await mkdir(join(home, ".config"));
  await writeFile(
    join(home, ".config/user-dirs.dirs"),
    '# written by xdg-user-dirs-update\nXDG_DESKTOP_DIR="$HOME/Schreibtisch"\nXDG_MUSIC_DIR="/srv/music"\n',
  );
  const folders = xdgFolders({}, home);
  expect(folders.user.desktop).toBe(join(home, "Schreibtisch"));
  expect(folders.user.music).toBe("/srv/music");
  expect(folders.user.documents).toBe(join(home, "Documents"));
});

test("a relative path is ignored, in the environment and in the file", () => {
  const folders = xdgFolders({ XDG_CONFIG_HOME: "conf", XDG_DATA_DIRS: "share:/opt/share" }, home);
  expect(folders.config).toBe(join(home, ".config"));
  expect(folders.dataDirs).toEqual(["/opt/share"]);
  expect(parseUserDirs('XDG_MUSIC_DIR="Music"\nXDG_VIDEOS_DIR="$HOME/"', "/home/a")).toEqual({
    VIDEOS: "/home/a",
  });
});

test("an escaped quote in a folder's name is part of the name", () => {
  expect(parseUserDirs('XDG_MUSIC_DIR="$HOME/My \\"Music\\""', "/home/a")).toEqual({
    MUSIC: '/home/a/My "Music"',
  });
});

test("a new account gets its folders, and what is in one stays", async () => {
  const folders = xdgFolders({}, home);
  makeUserFolders(folders);
  await writeFile(join(home, "Desktop/kept"), "");
  await writeFile(join(home, "file"), "");
  // One that cannot be made keeps no other from being made.
  await rm(join(home, "Public"), { recursive: true });
  makeUserFolders({ ...folders, user: { ...folders.user, music: join(home, "file/music") } });
  expect(await readdir(home)).toContain("Public");
  expect(await readdir(join(home, "Desktop"))).toEqual(["kept"]);
  const trash = join(folders.data, "Trash");
  expect((await readdir(trash)).sort()).toEqual(["files", "info"]);
  expect((await stat(trash)).mode & 0o777).toBe(0o700);
});
