import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isNear, mountsOf } from "./near-files.ts";

let root: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "near-")));
});
afterEach(() => {
  rmSync(root, { recursive: true });
});

test("a mount is far by what it is, and the later one of two at a folder counts", () => {
  const { far } = mountsOf(
    [
      "22 1 254:2 / / rw,relatime shared:1 - ext4 /dev/vda2 rw",
      "30 22 0:44 / /home/ada/My\\040Server rw shared:3 - fuse.sshfs ada@there:/ rw",
      "31 22 0:45 / /mnt/office rw - cifs //office/all rw",
      "32 22 8:17 / /run/media/ada/STICK rw - fuseblk /dev/sdb1 rw",
      "33 22 0:46 / /net rw - autofs systemd-1 rw",
      "34 33 254:3 / /net rw - btrfs /dev/vda3 rw",
      "",
    ].join("\n"),
    "/home/ada",
  );
  expect(Object.fromEntries(far)).toEqual({
    "/": false,
    "/home/ada/My Server": true,
    "/mnt/office": true,
    "/run/media/ada/STICK": false,
    "/net": false,
  });
});

test("a file is far wherever it leads through a far folder, which is not asked", () => {
  const mounts = {
    far: new Map([
      ["/", false],
      // There is nothing at it: whoever asked would find that out.
      [join(root, "server"), true],
      [join(root, "disk"), false],
    ]),
    home: "/home/ada",
  };
  mkdirSync(join(root, "disk/icons"), { recursive: true });
  mkdirSync(join(root, "icons"));
  writeFileSync(join(root, "icons/a.png"), "");
  symlinkSync("../server/a.png", join(root, "icons/b.png"));
  symlinkSync(join(root, "icons"), join(root, "disk/theirs"));
  symlinkSync("round", join(root, "round"));
  const near = (path: string) => isNear(`${root}/${path}`, mounts);
  expect(near("icons/a.png")).toBe(true);
  expect(near("icons/not-there.png")).toBe(true);
  expect(near("disk/theirs/a.png")).toBe(true);
  expect(near("server")).toBe(false);
  expect(near("server/a.png")).toBe(false);
  expect(near("icons/../server/a.png")).toBe(false);
  expect(near("icons/b.png")).toBe(false);
  expect(near("disk/theirs/b.png")).toBe(false);
  expect(near("round")).toBe(true);
  expect(isNear("icons/a.png", mounts)).toBe(false);
  // The kernel goes up from where a link has led.
  symlinkSync("../server/deep", join(root, "icons/deep"));
  symlinkSync("disk/theirs", join(root, "theirs"));
  symlinkSync("deep/../a.png", join(root, "icons/c.png"));
  expect(near("icons/deep/../a.png")).toBe(false);
  expect(near("icons/c.png")).toBe(false);
  expect(near("theirs/../server/a.png")).toBe(false);
  expect(near("theirs/../icons/a.png")).toBe(true);
});

test("the user's home is near wherever it is, and nobody else's", () => {
  const lines = [
    "22 1 254:2 / / rw - ext4 /dev/vda2 rw",
    "23 22 0:5 / /proc rw - proc proc rw",
    "33 22 0:46 / /home rw - autofs systemd-1 rw",
  ];
  const at = (path: string, ...more: string[]) =>
    isNear(path, mountsOf([...lines, ...more].join("\n"), "/home/ada"));
  const nfs = "34 33 0:47 / /home/ada rw - nfs4 there:/ada rw";
  expect(at("/home/ada/Desktop/a.desktop", nfs)).toBe(true);
  expect(at("/home/bob/a.png", nfs)).toBe(false);
  expect(at("/home/ada/there/a.png", nfs, "35 34 0:48 / /home/ada/there rw - cifs x rw")).toBe(
    false,
  );
  // One locked with a password, on a server that has them all.
  const all = "34 33 0:47 / /home rw - nfs4 there:/ rw";
  expect(at("/home/ada/a.png", all)).toBe(true);
  const locked = "36 34 0:49 / /home/ada rw - fuse.gocryptfs /home/.ada rw";
  expect(at("/home/ada/a.png", all, locked)).toBe(true);
  expect(at("/home/bob/a.png", all, locked)).toBe(false);
  // Another process's own mounts are not known here.
  expect(at("/proc/12/root/a.png")).toBe(false);
});
