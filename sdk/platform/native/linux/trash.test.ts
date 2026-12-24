import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { RealMoving } from "../../real-files.ts";
import { createXdgTrash, type XdgTrash } from "./trash.ts";

let root = "";
let home = "";
let trash: XdgTrash;
const uid = process.getuid?.() ?? 0;
/** Any place will do. */
const moving: RealMoving = (from, to, run) => run(from, to);

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "yore-trash-")));
  home = join(root, "share/Trash");
  await mkdir(join(root, "docs"));
  await mkdir(join(root, "usb/photos"), { recursive: true });
  trash = createXdgTrash({
    home,
    uid,
    now: () => new Date(2026, 11, 21, 9, 5, 7),
    // The `usb` folder stands for another volume.
    device: (path) =>
      Promise.resolve(path === join(root, "usb") || path.startsWith(join(root, "usb/")) ? 2 : 1),
  });
});
afterEach(async () => {
  // Only ever the folder made above.
  if (dirname(root) !== (await realpath(tmpdir())) || !basename(root).startsWith("yore-trash-"))
    throw new Error(`${root} is not the test's own folder`);
  await rm(root, { recursive: true, force: true });
});

async function failure(call: () => Promise<unknown>): Promise<string | null> {
  try {
    await call();
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

test("an item in the Trash says where it was, when its record does", async () => {
  const path = join(root, "docs/50% off é.txt");
  await writeFile(path, "x");
  const trashed = await trash.trash(path);
  expect(await trash.cameFrom(trashed)).toBe(path);
  // It is asked of an item, not of what is in one.
  expect(await trash.cameFrom(join(trashed, "inside"))).toBeNull();
  const info = join(home, "info", `${basename(trashed)}.trashinfo`);
  for (const text of ["[Trash Info]\n", "Path=docs/a\n", "Path=/docs/%zz\n"]) {
    await writeFile(info, text);
    expect(await trash.cameFrom(trashed)).toBeNull();
  }
  await rm(info);
  expect(await trash.cameFrom(trashed)).toBeNull();
});

test("a trashed file is in files/, with where it was and when in info/", async () => {
  const path = join(root, "docs/50% off é.txt");
  await writeFile(path, "x");
  expect(await trash.trash(path)).toBe(join(home, "files/50% off é.txt"));
  expect(await readFile(join(home, "info/50% off é.txt.trashinfo"), "utf8")).toBe(
    `[Trash Info]\nPath=${root.split("/").map(encodeURIComponent).join("/")}/docs/50%25%20off%20%C3%A9.txt\nDeletionDate=2026-12-21T09:05:07\n`,
  );
  expect(await readdir(join(root, "docs"))).toEqual([]);
});

test("two items of one name are both kept, and each goes back to its own place", async () => {
  await mkdir(join(root, "docs/b"));
  await writeFile(join(root, "docs/a.txt"), "first");
  await writeFile(join(root, "docs/b/a.txt"), "second");
  const first = await trash.trash(join(root, "docs/a.txt"));
  const second = await trash.trash(join(root, "docs/b/a.txt"));
  expect(second).toBe(join(home, "files/a 2.txt"));
  expect(await trash.restore(second, moving)).toBe(join(root, "docs/b/a.txt"));
  expect(await trash.restore(first, moving)).toBe(join(root, "docs/a.txt"));
  expect(await readFile(join(root, "docs/a.txt"), "utf8")).toBe("first");
  expect(await readFile(join(root, "docs/b/a.txt"), "utf8")).toBe("second");
  expect(await readdir(join(home, "info"))).toEqual([]);
});

test("restoring never replaces what took the item's place", async () => {
  const path = join(root, "docs/a.txt");
  await writeFile(path, "old");
  const trashed = await trash.trash(path);
  await writeFile(path, "new");
  expect(await failure(() => trash.restore(trashed, moving))).toContain("already exists");
  expect(await readFile(path, "utf8")).toBe("new");
  expect(await readFile(trashed, "utf8")).toBe("old");
});

test("an item goes back only where it may", async () => {
  const path = join(root, "docs/new/a.txt");
  await mkdir(dirname(path));
  await writeFile(path, "mine");
  const trashed = await trash.trash(path);
  await rm(dirname(path), { recursive: true });
  const asked: string[][] = [];
  const no: RealMoving = (from, to) => {
    asked.push([from, to]);
    return Promise.reject(new Error("not there"));
  };
  expect(await failure(() => trash.restore(trashed, no))).toContain("not there");
  expect(asked).toEqual([[trashed, path]]);
  // Nothing was made for it, and it can still go back.
  expect(await readdir(join(root, "docs"))).toEqual([]);
  expect(await trash.restore(trashed, moving)).toBe(path);
});

test("a record that changes while the user is asked puts the item nowhere", async () => {
  const path = join(root, "docs/a.txt");
  await writeFile(path, "mine");
  const trashed = await trash.trash(path);
  const info = join(home, "info/a.txt.trashinfo");
  const other = join(root, "docs/other.txt");
  const changing: RealMoving = async (from, to, run) => {
    await writeFile(info, `[Trash Info]\nPath=${other}\n`);
    return run(from, to);
  };
  expect(await failure(() => trash.restore(trashed, changing))).toContain("EBUSY");
  expect(await readFile(trashed, "utf8")).toBe("mine");
  expect(await readdir(join(root, "docs"))).toEqual([]);
  // Asked again, it goes where the record says by now.
  expect(await trash.restore(trashed, moving)).toBe(other);
});

test("a link is trashed itself, not what it leads to", async () => {
  await writeFile(join(root, "docs/real.txt"), "kept");
  await symlink(join(root, "docs/real.txt"), join(root, "docs/link"));
  expect(await readlink(await trash.trash(join(root, "docs/link")))).toBe(
    join(root, "docs/real.txt"),
  );
  expect(await readFile(join(root, "docs/real.txt"), "utf8")).toBe("kept");
});

test("what is in the Trash stays as it is there, whatever leads to it", async () => {
  const path = join(root, "docs/a.txt");
  await writeFile(path, "x");
  const trashed = await trash.trash(path);
  await symlink(dirname(trashed), join(root, "bin"));
  const again = join(root, "bin/a.txt");
  expect(await trash.trash(again)).toBe(trashed);
  expect(await readdir(join(home, "files"))).toEqual(["a.txt"]);
  expect(await readdir(join(home, "info"))).toEqual(["a.txt.trashinfo"]);
  expect(await trash.cameFrom(again)).toBe(path);

  const photo = join(root, "usb/photos/b.png");
  await writeFile(photo, "x");
  const there = await trash.trash(photo);
  await symlink(dirname(there), join(root, "usb/bin"));
  expect(await trash.trash(join(root, "usb/bin/b.png"))).toBe(there);
});

test("an item on another volume goes to that volume's trash, with a path inside it", async () => {
  await writeFile(join(root, "usb/photos/p.png"), "x");
  const own = join(root, `usb/.Trash-${String(uid)}`);
  const trashed = await trash.trash(join(root, "usb/photos/p.png"));
  expect(trashed).toBe(join(own, "files/p.png"));
  expect(await readFile(join(own, "info/p.png.trashinfo"), "utf8")).toContain(
    "Path=photos/p.png\n",
  );
  expect(await trash.restore(trashed, moving)).toBe(join(root, "usb/photos/p.png"));
});

test("a volume's record cannot put an item outside the volume", async () => {
  await writeFile(join(root, "usb/photos/p.png"), "x");
  const trashed = await trash.trash(join(root, "usb/photos/p.png"));
  const info = join(root, `usb/.Trash-${String(uid)}/info/p.png.trashinfo`);
  // Up and out, an absolute place (only the home Trash writes those), and a
  // link on the volume that leads off it.
  await symlink(join(root, "docs"), join(root, "usb/link"));
  for (const path of ["../docs/p.png", join(root, "docs/p.png"), "link/p.png", "link/new/p.png"]) {
    await writeFile(info, `[Trash Info]\nPath=${path}\n`);
    expect(await failure(() => trash.restore(trashed, moving))).toContain("outside its volume");
  }
  expect(await readdir(join(root, "docs"))).toEqual([]);
  expect(await readFile(trashed, "utf8")).toBe("x");
});

test("emptying deletes the items and their records, folders included", async () => {
  await mkdir(join(root, "docs/folder"));
  await writeFile(join(root, "docs/folder/in.txt"), "x");
  await writeFile(join(root, "usb/photos/p.png"), "x");
  await trash.trash(join(root, "docs/folder"));
  await trash.trash(join(root, "usb/photos/p.png"));
  await trash.empty();
  expect(await readdir(join(home, "files"))).toEqual([]);
  expect(await readdir(join(home, "info"))).toEqual([]);
  expect(await readdir(join(root, `usb/.Trash-${String(uid)}/files`))).toEqual([]);
});

test("a trash folder whose parts lead elsewhere is refused, and nothing there is deleted", async () => {
  const precious = join(root, "docs/precious");
  await mkdir(precious);
  await writeFile(join(precious, "keep.txt"), "keep");
  const own = join(root, `usb/.Trash-${String(uid)}`);
  await writeFile(join(root, "usb/photos/p.png"), "x");
  for (const part of ["files", "info"]) {
    await rm(own, { recursive: true, force: true });
    await mkdir(own);
    await symlink(precious, join(own, part));
    expect(await failure(() => trash.trash(join(root, "usb/photos/p.png")))).toContain(
      "is not this user's trash folder",
    );
    await trash.empty();
    expect(await readdir(precious)).toEqual(["keep.txt"]);
    expect(await readdir(join(root, "usb/photos"))).toEqual(["p.png"]);
  }
  // One that was good when it was used, and is another by the time it is emptied.
  await rm(own, { recursive: true, force: true });
  await trash.trash(join(root, "usb/photos/p.png"));
  await rm(join(own, "files"), { recursive: true });
  await symlink(precious, join(own, "files"));
  expect(await failure(() => trash.empty())).toContain("is not this user's trash folder");
  expect(await readdir(precious)).toEqual(["keep.txt"]);
  // So with the home Trash.
  await rm(home, { recursive: true, force: true });
  await mkdir(home, { recursive: true });
  await symlink(precious, join(home, "files"));
  await writeFile(join(root, "docs/a.txt"), "a");
  expect(await failure(() => trash.trash(join(root, "docs/a.txt")))).toContain(
    "is not this user's trash folder",
  );
});

test("another user's trash folder is refused", async () => {
  const own = join(root, `usb/.Trash-${String(uid + 1)}`);
  await mkdir(join(own, "files"), { recursive: true });
  await mkdir(join(own, "info"));
  await writeFile(join(root, "usb/photos/p.png"), "x");
  // The folders are this user's; the trash is asked for by the next one.
  const theirs = createXdgTrash({
    home: join(root, "usb/home/Trash"),
    uid: uid + 1,
    device: () => Promise.resolve(1),
  });
  expect(await failure(() => theirs.trash(join(root, "usb/photos/p.png")))).toContain(
    "is not this user's trash folder",
  );
  expect(await readdir(join(root, "usb/photos"))).toEqual(["p.png"]);
});

test("emptying deletes the links in a trashed folder, not what they lead to", async () => {
  await writeFile(join(root, "docs/keep.txt"), "keep");
  await mkdir(join(root, "photos"));
  await symlink(join(root, "docs"), join(root, "photos/link"));
  await symlink(join(root, "docs"), join(root, "link"));
  await trash.trash(join(root, "photos"));
  await trash.trash(join(root, "link"));
  await trash.empty();
  expect(await readdir(join(home, "files"))).toEqual([]);
  expect(await readdir(join(root, "docs"))).toEqual(["keep.txt"]);
});

test("what is trashed on another volume is found, by a program that did not trash it", async () => {
  await writeFile(join(root, "usb/photos/p.png"), "x");
  await writeFile(join(root, "usb/photos/q.png"), "x");
  await writeFile(join(root, "docs/a.txt"), "a");
  await trash.trash(join(root, "usb/photos/p.png"));
  await trash.trash(join(root, "usb/photos/q.png"));
  await trash.trash(join(root, "docs/a.txt"));
  const next = createXdgTrash({
    home,
    uid,
    volumes: () => Promise.resolve([root, join(root, "usb"), join(root, "gone")]),
  });
  const own = join(root, `usb/.Trash-${String(uid)}`);
  expect((await next.elsewhere()).sort()).toEqual([
    join(own, "files/p.png"),
    join(own, "files/q.png"),
  ]);
  expect(await next.restore(join(own, "files/p.png"), moving)).toBe(join(root, "usb/photos/p.png"));
  // One that is there keeps its record; one that is deleted takes it with it.
  await next.forget(join(own, "files/q.png"));
  expect(await readdir(join(own, "info"))).toEqual(["q.png.trashinfo"]);
  await rm(join(own, "files/q.png"));
  await next.forget(join(own, "files/q.png"));
  expect(await readdir(join(own, "info"))).toEqual([]);
  await trash.trash(join(root, "usb/photos/p.png"));
  await next.empty();
  expect(await next.elsewhere()).toEqual([]);
  expect(await readdir(join(own, "info"))).toEqual([]);
  expect(await readdir(join(home, "info"))).toEqual([]);
});

test("the trash of each volume has its place, also before there is one", async () => {
  const next = createXdgTrash({
    home,
    uid,
    volumes: () => Promise.resolve([join(root, "usb"), join(root, "docs")]),
  });
  expect((await next.places()).sort()).toEqual(
    ["docs", "usb"].map((volume) => join(root, volume, `.Trash-${String(uid)}/files`)),
  );
  expect(await next.elsewhere()).toEqual([]);
});

test("a volume's trash that leads elsewhere is not listed, and nothing there is deleted", async () => {
  const own = join(root, `usb/.Trash-${String(uid)}`);
  await mkdir(join(own, "info"), { recursive: true });
  await writeFile(join(root, "docs/keep.txt"), "keep");
  await symlink(join(root, "docs"), join(own, "files"));
  const next = createXdgTrash({
    home,
    uid,
    volumes: () => Promise.resolve([join(root, "usb")]),
  });
  expect(await next.elsewhere()).toEqual([]);
  await next.empty();
  expect(await readdir(join(root, "docs"))).toEqual(["keep.txt"]);
});

test("a volume this user may not enter is passed over without a word", async () => {
  await mkdir(join(root, "secret"));
  await chmod(join(root, "secret"), 0);
  const warned = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const next = createXdgTrash({
      home,
      uid,
      volumes: () => Promise.resolve([join(root, "secret")]),
    });
    expect(await next.elsewhere()).toEqual([]);
    expect(warned).not.toHaveBeenCalled();
  } finally {
    warned.mockRestore();
    await chmod(join(root, "secret"), 0o700);
  }
});
