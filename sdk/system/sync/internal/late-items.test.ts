// Sync over real files of which some answer late, or cannot be looked at.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bunRealFileOperations } from "../../../platform/native/real-files.ts";
import { brokenLinks } from "../../../platform/native/broken-links.fixture.ts";
import { isWaiting, sleepingFiles } from "../../../platform/sleeping-files.fixture.ts";
import { bindFileSystem } from "../../files/internal/files-binding.ts";
import { createRealFileSystem } from "../../files/internal/real-file-system.ts";
import { listedPaths } from "./disk.ts";
import { walkLocalTree } from "./manifest.ts";

let root = "";
let share = "";
let files: ReturnType<typeof sleepingFiles>;
let release = () => {};
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "yore-late-sync-")));
  share = join(root, "Family");
  await mkdir(join(share, "sub"), { recursive: true });
  await writeFile(join(share, "a.txt"), "a");
  await writeFile(join(share, "sub/b.txt"), "b");
  await mkdir(join(root, "private"));
  await writeFile(join(root, "private/key"), "secret");
  await symlink(join(root, "private"), join(share, "far"));
  files = sleepingFiles({
    ...bunRealFileOperations(() => Promise.resolve(null)),
    homeDirectory: () => root,
  });
  release = bindFileSystem(
    createRealFileSystem({
      ops: files.ops,
      appDataRoot: join(root, "app-data"),
      closed: { yore: [] },
    }),
  );
});
afterEach(async () => {
  release();
  await rm(root, { recursive: true, force: true });
});
const walk = () => walkLocalTree(share, "me", () => 1);

test("a link that answers late is waited for, and what it leads to is not shared", async () => {
  files.sleep(join(share, "far"));
  const walked = walk();
  expect(await isWaiting(walked)).toBe(true);
  files.wake(join(share, "far"));
  const scan = await walked;
  expect([...scan.entries.keys()].sort()).toEqual(["a.txt", "sub", "sub/b.txt"]);
  expect([...scan.links]).toEqual(["far"]);
  expect([...scan.unavailable]).toEqual([]);
});

test("links that cannot be followed are links, and hold up nothing", async () => {
  files.cut(join(share, "far"));
  const links = await brokenLinks(share, root);
  try {
    const scan = await walk();
    expect(scan.rootAvailable).toBe(true);
    expect([...scan.entries.keys()].sort()).toEqual(["a.txt", "sub", "sub/b.txt"]);
    expect([...scan.links].sort()).toEqual(["far", ...links.names]);
    expect([...scan.unavailable]).toEqual([]);
    const at = listedPaths(share);
    // None is taken for deleted, or for the file that had its name.
    for (const name of ["far", "far/key", ...links.names]) expect(await at(name)).toBe("link");
    expect(await at("a.txt")).toBe("there");
    expect(await at("gone.txt")).toBe("gone");
  } finally {
    await links.open();
  }
});

test("a file saved twice in one step of its disk's time is read again", async () => {
  const path = join(share, "a.txt");
  const now = Math.floor(Date.now() / 1000);
  const save = async (text: string, seconds: number) => {
    await writeFile(path, text);
    await utimes(path, seconds, seconds);
  };
  const hashes = async (seconds: number) => {
    await save("one", seconds);
    const before = await walk();
    await save("two", seconds);
    const after = await walkLocalTree(share, "me", () => 1, Object.fromEntries(before.entries));
    return [before, after].map(({ entries }) => entries.get("a.txt")?.hash);
  };
  const [one, two] = await hashes(now);
  expect(two).not.toBe(one);
  // Long after a save its time says enough: all the files are not read each time.
  const [first, still] = await hashes(now - 3600);
  expect(still).toBe(first);
});

test("what cannot be looked at is not taken for deleted", async () => {
  files.break(join(share, "sub"));
  const scan = await walk();
  expect(scan.entries.has("a.txt")).toBe(true);
  expect([...scan.unavailable]).toEqual(["sub"]);
  expect(await listedPaths(share)("sub/b.txt")).toBeNull();
  expect(await listedPaths(share)("gone.txt")).toBe("gone");
  files.break(join(share, "a.txt"));
  expect((await walk()).rootAvailable).toBe(false);
  expect(await listedPaths(share)("a.txt")).toBeNull();
});
