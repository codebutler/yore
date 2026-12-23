import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { farFolders, isNear } from "./near-files.ts";

let root: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "near-")));
});
afterEach(() => {
  rmSync(root, { recursive: true });
});

test("a mount is far by what it is, and the later one of two at a folder counts", () => {
  const folders = farFolders(
    [
      "22 1 254:2 / / rw,relatime shared:1 - ext4 /dev/vda2 rw",
      "30 22 0:44 / /home/ada/My\\040Server rw shared:3 - fuse.sshfs ada@there:/ rw",
      "31 22 0:45 / /mnt/office rw - cifs //office/all rw",
      "32 22 8:17 / /run/media/ada/STICK rw - fuseblk /dev/sdb1 rw",
      "33 22 0:46 / /net rw - autofs systemd-1 rw",
      "34 33 254:3 / /net rw - btrfs /dev/vda3 rw",
      "",
    ].join("\n"),
  );
  expect(Object.fromEntries(folders)).toEqual({
    "/": false,
    "/home/ada/My Server": true,
    "/mnt/office": true,
    "/run/media/ada/STICK": false,
    "/net": false,
  });
});

test("a file is far wherever it leads through a far folder, which is not asked", () => {
  const folders = new Map([
    ["/", false],
    // There is nothing at it: whoever asked would find that out.
    [join(root, "server"), true],
    [join(root, "disk"), false],
  ]);
  mkdirSync(join(root, "disk/icons"), { recursive: true });
  mkdirSync(join(root, "icons"));
  writeFileSync(join(root, "icons/a.png"), "");
  symlinkSync("../server/a.png", join(root, "icons/b.png"));
  symlinkSync(join(root, "icons"), join(root, "disk/theirs"));
  symlinkSync("round", join(root, "round"));
  const near = (path: string) => isNear(join(root, path), folders);
  expect(near("icons/a.png")).toBe(true);
  expect(near("icons/not-there.png")).toBe(true);
  expect(near("disk/theirs/a.png")).toBe(true);
  expect(near("server")).toBe(false);
  expect(near("server/a.png")).toBe(false);
  expect(near("icons/../server/a.png")).toBe(false);
  expect(near("icons/b.png")).toBe(false);
  expect(near("disk/theirs/b.png")).toBe(false);
  expect(near("round")).toBe(true);
  expect(isNear("icons/a.png", folders)).toBe(false);
});
