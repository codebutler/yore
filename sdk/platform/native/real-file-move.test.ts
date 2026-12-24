import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import {
  chmod,
  chown,
  link,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  symlinkSync,
  writeFileSync,
  writeSync,
  type Stats,
} from "node:fs";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { basename, dirname, join, resolve } from "node:path";
import { bindCopyRangeHost } from "../copy-range.ts";
import { copySteps } from "../copy-steps.ts";
import {
  isExchanged,
  mayBeOf,
  nameToUser,
  type RealFileAttributes,
  type RealFileOperations,
  type RealMoveOptions,
} from "../real-files.ts";
import {
  copyOpenFile,
  copyRealItem,
  makeLink,
  modeOfCopy,
  modeOfMoved,
  moveRealItem,
  openAsSeen,
  replaceMeant,
  rewriteInPlace,
  type RewriteOptions,
  temporaryFor,
  type Exchange,
  type MoveTools,
  type RenameNew,
} from "./real-file-move.ts";
import { kindOfType, volumeKind, type VolumeKind } from "./volume-kind.ts";
import { bunExchange, bunRenameNew } from "./real-file-rename.ts";
import { bunRealFileOperations } from "./real-files.ts";

const PREFIX = "yore-real-move-";
let root = "";
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), PREFIX)));
});
afterEach(async () => {
  // Only ever the folder made above.
  if (dirname(root) !== (await realpath(tmpdir())) || !basename(root).startsWith(PREFIX))
    throw new Error(`${root} is not the test's own folder`);
  await rm(root, { recursive: true, force: true });
});

const operations = (renameNew: RenameNew | null, attributes: RealFileAttributes | null = null) =>
  bunRealFileOperations(() => Promise.resolve(null), { renameNew, attributes });
const at = (...names: string[]) => join(root, ...names);

test("a disk that has no links says so, and another failure stays what it is", async () => {
  const refused = (code: string) =>
    makeLink(at("link"), at("a"), () =>
      Promise.reject(Object.assign(new Error(`${code}: symlink`), { code })),
    ).then(
      () => null,
      (error: unknown) => (error as Error).message,
    );
  expect(await refused("EPERM")).toBe("This disk can’t hold links.");
  expect(await refused("EOPNOTSUPP")).toBe("This disk can’t hold links.");
  expect(await refused("EACCES")).toBe("EACCES: symlink");
  await makeLink(at("link"), at("a"));
  expect(await readlink(at("link"))).toBe(at("a"));
});
const text = (path: string) => readFile(path, "utf8");
const code = (call: Promise<unknown>) =>
  call.then(
    () => "done",
    (error: unknown) => (error as { code?: unknown }).code,
  );
const names = async (path = root) => (await readdir(path)).sort();

/** Whether the test's volume tells capitals apart. */
async function tellsCase(): Promise<boolean> {
  await writeFile(at("probe"), "");
  const found = await lstat(at("PROBE")).catch(() => null);
  await rm(at("probe"));
  return found === null;
}

// The kernel's one-step rename, and what a volume without one gets.
for (const [name, renameNew] of [
  ["one step", bunRenameNew()],
  ["a claimed name", null],
  ["a volume that cannot", () => "EINVAL"],
] as const)
  describe(`move (${name})`, () => {
    let ops: RealFileOperations;
    beforeEach(() => {
      ops = operations(renameNew);
    });

    test("gives an item a new name, a folder with what is in it", async () => {
      await writeFile(at("a"), "a");
      await mkdir(at("folder"));
      await writeFile(at("folder", "in"), "in");
      await symlink("nowhere", at("link"));
      await ops.move(at("a"), at("b"));
      await ops.move(at("folder"), at("moved"));
      await ops.move(at("link"), at("moved", "link"));
      expect(await names()).toEqual(["b", "moved"]);
      expect(await text(at("b"))).toBe("a");
      expect(await text(at("moved", "in"))).toBe("in");
      expect(await readlink(at("moved", "link"))).toBe("nowhere");
    });

    test("never replaces another item, whatever the two are", async () => {
      await writeFile(at("file"), "file");
      await writeFile(at("other"), "other");
      await mkdir(at("folder"));
      await mkdir(at("empty"));
      await symlink("nowhere", at("link"));
      for (const from of ["file", "folder", "link"])
        for (const to of ["other", "empty", "link"])
          if (from !== to) expect(await code(ops.move(at(from), at(to)))).toBe("EEXIST");
      expect(await names()).toEqual(["empty", "file", "folder", "link", "other"]);
      expect(await text(at("other"))).toBe("other");
      expect(await readlink(at("link"))).toBe("nowhere");
    });

    test("replaces a file when it is told to", async () => {
      await writeFile(at("a"), "a");
      await writeFile(at("b"), "b");
      await ops.move(at("a"), at("b"), { overwrite: true });
      expect(await names()).toEqual(["b"]);
      expect(await text(at("b"))).toBe("a");
    });

    test("spells an item's own name another way", async () => {
      await writeFile(at("notes"), "n");
      await mkdir(at("folder"));
      await ops.move(at("notes"), at("Notes"));
      await ops.move(at("folder"), at("Folder"));
      expect(await names()).toEqual(["Folder", "Notes"]);
      if (await tellsCase()) return;
      // And another item's, never.
      await writeFile(at("letter"), "l");
      expect(await code(ops.move(at("letter"), at("NOTES")))).toBe("EEXIST");
    });

    test("two names of one file are two items", async () => {
      await writeFile(at("a"), "a");
      await link(at("a"), at("b"));
      expect(await code(ops.move(at("a"), at("b")))).toBe("EEXIST");
      expect(await names()).toEqual(["a", "b"]);
    });

    test("a name that is taken says so in a folder that nobody may list", async () => {
      // (The system's own user may list every folder.)
      if (process.getuid?.() === 0) return;
      await mkdir(at("shut"));
      await writeFile(at("shut", "a"), "a");
      await writeFile(at("shut", "b"), "b");
      await chmod(at("shut"), 0o300);
      try {
        expect(await code(ops.move(at("shut", "a"), at("shut", "b")))).toBe("EEXIST");
      } finally {
        await chmod(at("shut"), 0o700);
      }
      expect(await names(at("shut"))).toEqual(["a", "b"]);
    });

    test("says what is not there", async () => {
      expect(await code(ops.move(at("gone"), at("b")))).toBe("ENOENT");
      await writeFile(at("a"), "a");
      expect(await code(ops.move(at("a"), at("no", "folder")))).toBe("ENOENT");
      expect(await names()).toEqual(["a"]);
    });
  });

describe("onto what is there", () => {
  const onServer = {
    renameNew: bunRenameNew(),
    volumeKind: () => Promise.resolve("server" as const),
  };

  test("an item is never renamed onto what may be itself", async () => {
    await mkdir(at("Plans"));
    await writeFile(at("Plans", "a"), "a");
    // (The link stands for another spelling of the folder.)
    await symlink("Plans", at("plans-too"));
    const [from, to] = [at("plans-too", "a"), at("Plans", "a")];
    // On a disk of this computer too: there it would be offered as its own
    // replacement.
    const onDisk = { ...onServer, volumeKind: () => Promise.resolve("disk" as const) };
    for (const tools of [onServer, onDisk])
      for (const how of [{}, { overwrite: true }])
        expect(await code(moveRealItem(from, to, how, tools))).toBe("ENOTSUP");
    expect(await names(at("Plans"))).toEqual(["a"]);
    expect(await text(at("Plans", "a"))).toBe("a");
  });

  test("another name of it in another folder is another item", async () => {
    await mkdir(at("Plans"));
    await writeFile(at("a"), "a");
    await link(at("a"), at("Plans", "a"));
    expect(await code(moveRealItem(at("a"), at("Plans", "a"), {}, onServer))).toBe("EEXIST");
  });

  test("another item is replaced when it is told to, and only then", async () => {
    await writeFile(at("Strasse"), "new");
    await writeFile(at("Straße"), "old");
    if ((await names()).length < 2) return; // (a Mac's disk takes them for one)
    expect(await code(moveRealItem(at("Strasse"), at("Straße"), {}, onServer))).toBe("EEXIST");
    await moveRealItem(at("Strasse"), at("Straße"), { overwrite: true }, onServer);
    expect(await names()).toEqual(["Straße"]);
    expect(await text(at("Straße"))).toBe("new");
  });
});

describe("move to another volume", () => {
  const across: RealMoveOptions = { acrossVolumes: true };
  let ops: RealFileOperations;
  let between: RenameNew;
  beforeEach(async () => {
    await mkdir(at("here"));
    await mkdir(at("there"));
    // The folders `here` and `there` stand for two volumes. (An item may be
    // reached through its open folder, whose way does not say where it is.)
    const real = bunRenameNew();
    const volume = (path: string) =>
      join(realpathSync(dirname(path)), basename(path))
        .slice(root.length + 1)
        .split("/")[0];
    between = (from, to) => {
      if (volume(from) !== volume(to)) return "EXDEV";
      return real ? real(from, to) : "ENOSYS";
    };
    ops = operations(between);
  });

  test("is refused unless it is asked for", async () => {
    await writeFile(at("here", "a"), "a");
    expect(await code(ops.move(at("here", "a"), at("there", "a")))).toBe("EXDEV");
    expect(await names(at("there"))).toEqual([]);
  });

  test("takes a file with its permissions and dates", async () => {
    await writeFile(at("here", "a"), "a");
    await chmod(at("here", "a"), 0o440);
    await utimes(at("here", "a"), 1000, 2000);
    await ops.move(at("here", "a"), at("there", "b"), across);
    expect(await names(at("here"))).toEqual([]);
    expect(await names(at("there"))).toEqual(["b"]);
    expect(await text(at("there", "b"))).toBe("a");
    const now = await stat(at("there", "b"));
    expect(now.mode & 0o777).toBe(0o440);
    expect(now.mtimeMs).toBe(2_000_000);
  });

  test("takes a folder with all that is in it, links as links", async () => {
    await writeFile(at("precious"), "precious");
    await mkdir(at("here", "f", "sub"), { recursive: true });
    await writeFile(at("here", "f", "sub", "file"), "file");
    await symlink("sub/file", at("here", "f", "inside"));
    await symlink("nowhere", at("here", "f", "dangling"));
    await symlink("../../precious", at("here", "f", "outside"));
    await symlink(at("precious"), at("here", "f", "absolute"));
    await chmod(at("here", "f"), 0o750);
    await ops.move(at("here", "f"), at("there", "f"), across);
    expect(await names(at("here"))).toEqual([]);
    expect(await names(at("there"))).toEqual(["f"]);
    const f = at("there", "f");
    expect((await stat(f)).mode & 0o777).toBe(0o750);
    expect(await text(join(f, "sub", "file"))).toBe("file");
    expect(await readlink(join(f, "inside"))).toBe("sub/file");
    expect(await readlink(join(f, "dangling"))).toBe("nowhere");
    expect(await text(join(f, "outside"))).toBe("precious");
    expect(await text(join(f, "absolute"))).toBe("precious");
    expect(await text(at("precious"))).toBe("precious");
  });

  test("removes only from the folders it copied", async () => {
    await mkdir(at("here", "f", "sub"), { recursive: true });
    await writeFile(at("here", "f", "sub", "file"), "file");
    await mkdir(at("other"));
    await writeFile(at("other", "file"), "precious");
    // Another program puts a link in a folder's place, once all is copied.
    const moving = operations((from, to) => {
      if (basename(to) === "f" && dirname(to) === at("there") && !from.startsWith(at("here"))) {
        renameSync(at("here", "f", "sub"), at("away"));
        symlinkSync(at("other"), at("here", "f", "sub"));
      }
      return between(from, to);
    });
    expect(await code(moving.move(at("here", "f"), at("there", "f"), across))).toBe("EBUSY");
    expect(await text(at("other", "file"))).toBe("precious");
    expect(await text(at("away", "file"))).toBe("file");
  });

  test("never replaces another item there", async () => {
    await writeFile(at("here", "a"), "a");
    await writeFile(at("there", "a"), "other");
    expect(await code(ops.move(at("here", "a"), at("there", "a"), across))).toBe("EEXIST");
    expect(await text(at("here", "a"))).toBe("a");
    expect(await text(at("there", "a"))).toBe("other");
    expect(await names(at("there"))).toEqual(["a"]);
  });

  test("leaves everything as it was when the original cannot be removed", async () => {
    await writeFile(at("here", "a"), "a");
    await chmod(at("here"), 0o500);
    try {
      expect(await code(ops.move(at("here", "a"), at("there", "a"), across))).toBe("EACCES");
    } finally {
      await chmod(at("here"), 0o700);
    }
    expect(await text(at("here", "a"))).toBe("a");
    expect(await names(at("there"))).toEqual([]);
  });

  test("leaves the original when not all of it arrived, and nobody said so", async () => {
    // A web server that is full: the file is there, and empty. (The attributes
    // are given to a copy once it is closed.)
    const attributes: RealFileAttributes = {
      support: () => Promise.resolve("supported"),
      list: () => Promise.resolve(["x"]),
      get: () => Promise.resolve(new Uint8Array([1])),
      set: (path) => writeFile(path, ""),
      remove: () => Promise.resolve(),
    };
    await writeFile(at("here", "a"), "precious");
    const full = operations(between, attributes);
    expect(await code(full.move(at("here", "a"), at("there", "a"), across))).toBe("EIO");
    expect(await text(at("here", "a"))).toBe("precious");
    expect(await names(at("there"))).toEqual([]);
  });

  // Its length is said to be 4096.
  const seqnum = "/sys/kernel/uevent_seqnum";
  test.skipIf(!existsSync(seqnum))("leaves what has less than it says", async () => {
    expect(await code(ops.move(seqnum, at("there", "a"), across))).toBe("EIO");
    expect(await names(at("there"))).toEqual([]);
  });

  test("leaves a folder with a pipe in it where it is", async () => {
    await mkdir(at("here", "f"));
    await writeFile(at("here", "f", "a"), "a");
    execFileSync("mkfifo", [at("here", "f", "pipe")]);
    expect(await code(ops.move(at("here", "f"), at("there", "f"), across))).toBe("ENOTSUP");
    expect(await names(at("here", "f"))).toEqual(["a", "pipe"]);
    expect(await names(at("there"))).toEqual([]);
  });
});

describe("a server that does not take a file", () => {
  /** Runs `use` with whatever is asked to be on the disk answered by `answer`. */
  async function synced(answer: () => Promise<void>, use: () => Promise<void>): Promise<number> {
    await writeFile(at("a"), "precious");
    const handle = await open(at("a"));
    const sync = spyOn(Object.getPrototypeOf(handle) as typeof handle, "sync");
    await handle.close();
    sync.mockImplementation(answer);
    try {
      await use();
      return sync.mock.calls.length;
    } finally {
      sync.mockRestore();
    }
  }
  const full = () => Promise.reject(Object.assign(new Error("full"), { code: "EDQUOT" }));
  const copyTo = (kind: VolumeKind) =>
    copyRealItem(at("a"), at("copy"), { volumeKind: () => Promise.resolve(kind) });

  test.each(["server", "program"] as const)("is heard (%s), and no part stays", async (kind) => {
    await synced(full, async () => {
      expect(await code(copyTo(kind))).toBe("EDQUOT");
    });
    expect(await names()).toEqual(["a"]);
  });

  test("a disk of this computer is not waited for", async () => {
    expect(await synced(full, () => copyTo("disk"))).toBe(0);
    expect(await text(at("copy"))).toBe("precious");
  });

  test("a folder that does not say what is behind it is taken for a program's", async () => {
    expect(await volumeKind(root)).toBe("disk");
    expect(await volumeKind(at("gone"))).toBe("program");
  });

  test("Linux says what is behind a folder", () => {
    expect(
      [0xef53, 0x9123683e, 0x6969, 0xfe534d42, 0xfe534d42 | 0, 0x65735546].map(kindOfType),
    ).toEqual(["disk", "disk", "server", "server", "server", "program"]);
  });
});

describe("copy", () => {
  // Its length is said to be 4096.
  const seqnum = "/sys/kernel/uevent_seqnum";
  test.skipIf(!existsSync(seqnum))("copies a file that has less than it says", async () => {
    await operations(bunRenameNew()).copy(seqnum, at("seqnum"));
    expect(await text(at("seqnum"))).toMatch(/^\d+\n$/);
  });

  test("copies a folder's links as links, which lead where they led in the copy", async () => {
    const ops = operations(bunRenameNew());
    await writeFile(at("outside"), "outside");
    await mkdir(at("f", "sub"), { recursive: true });
    await writeFile(at("f", "sub", "file"), "original");
    await symlink("sub/file", at("f", "inside"));
    await symlink("../../f/sub", at("f", "sub", "round"));
    await symlink("sub/later", at("f", "dangling"));
    await symlink("../outside", at("f", "out"));
    await symlink(at("f", "sub"), at("f", "absolute"));
    await mkdir(at("deep"));
    await ops.copy(at("f"), at("deep", "copy"));
    const copy = at("deep", "copy");
    expect(await names(copy)).toEqual(["absolute", "dangling", "inside", "out", "sub"]);
    expect(await readlink(join(copy, "inside"))).toBe("sub/file");
    expect(await readlink(join(copy, "dangling"))).toBe("sub/later");
    expect(await readlink(join(copy, "absolute"))).toBe(at("f", "sub"));
    expect(await text(join(copy, "out"))).toBe("outside");
    expect(await realpath(join(copy, "sub", "round"))).toBe(join(copy, "sub"));
    // What the copy's own link leads to is the copy's.
    await writeFile(join(copy, "inside"), "changed");
    expect(await text(at("f", "sub", "file"))).toBe("original");
  });

  test("copies a link in its own words where they lead there from the copy too", async () => {
    const ops = operations(bunRenameNew());
    await writeFile(at("plan"), "plan");
    for (const folder of ["one", "two", "two/deep"]) await mkdir(at(folder));
    const leads = { beside: "../plan", gone: "../nothing", absolute: at("plan") };
    for (const [name, to] of Object.entries(leads)) {
      await symlink(to, at("one", name));
      await ops.copy(at("one", name), at("one", `${name} copy`));
      expect(await readlink(at("one", `${name} copy`))).toBe(to);
      // From another folder at the same depth, and from a deeper one.
      await ops.copy(at("one", name), at("two", name));
      expect(await readlink(at("two", name))).toBe(to);
      await ops.copy(at("one", name), at("two", "deep", name));
      expect(await readlink(at("two", "deep", name))).toBe(resolve(at("one"), to));
    }
  });

  test("is all of it or nothing, and never over another item", async () => {
    const ops = operations(bunRenameNew());
    await mkdir(at("f"));
    await writeFile(at("f", "a"), "a");
    execFileSync("mkfifo", [at("f", "pipe")]);
    expect(await code(ops.copy(at("f"), at("copy")))).toBe("ENOTSUP");
    expect(await names()).toEqual(["f"]);
    await writeFile(at("other"), "other");
    expect(await code(ops.copy(at("f", "a"), at("other")))).toBe("EEXIST");
    expect(await text(at("other"))).toBe("other");
    expect(await code(ops.copy(at("f"), at("f", "in")))).toBe("EINVAL");
  });
});

test("what is not whole yet says at its end which file it is", async () => {
  const says = (path: string) => nameToUser(basename(temporaryFor(path)));
  expect(says("/a/Letter – 1.txt")).toBe("Letter – 1.txt");
  expect(says("/a/.hidden")).toBe(".hidden");
  // One with no room for all of it has its end, in whole letters.
  const long = `${"é".repeat(120)}.txt`;
  expect(Buffer.byteLength(basename(temporaryFor(`/a/${long}`)))).toBeLessThanOrEqual(143);
  expect(says(`/a/${long}`)).toMatch(/^é+\.txt$/);
  expect(nameToUser("Letter.txt")).toBe("Letter.txt");
  // Whose it can be: of a long name only the end is there.
  const mayBe = (path: string, own: string) => mayBeOf(basename(temporaryFor(path)), own);
  expect(mayBe("/a/Letter.txt", "Letter.txt")).toBe(true);
  expect(mayBe("/a/Letter.txt", "My Letter.txt")).toBe(false);
  expect(mayBe(`/a/${long}`, long)).toBe(true);
  expect(mayBe(`/a/${long}`, `${long}x`)).toBe(false);
  expect(mayBeOf("Letter.txt", "My Letter.txt")).toBe(false);
  // A copy has its own name in a folder of ours.
  await writeFile(at("a"), "a");
  let under = "";
  await operations((from, to) => {
    under = basename(from);
    renameSync(from, to);
    return null;
  }).copy(at("a"), at("Letter.txt"));
  expect(under).toBe("Letter.txt");
  expect(await names()).toEqual(["Letter.txt", "a"]);
});

const done = () => Promise.resolve();

describe("whoever else can change the folder", () => {
  test("a copy of another's program does not run as whoever copied it", async () => {
    const was = { mode: 0o106755, uid: 1, gid: 2 };
    expect(modeOfCopy(was, { uid: 1, gid: 2 })).toBe(0o6755);
    expect(modeOfCopy(was, { uid: 3, gid: 2 })).toBe(0o755);
    expect(modeOfCopy(was, { uid: 1, gid: 3 })).toBe(0o755);
    expect(modeOfCopy({ ...was, mode: 0o41777 }, { uid: 3, gid: 3 })).toBe(0o1777);
    // A plain copy has the group of its folder, whatever the original's is.
    const own = (await stat(root)).gid;
    const group = (process.getgroups?.() ?? []).find((id) => id !== own);
    if (group === undefined) return;
    const ops = operations(bunRenameNew());
    await writeFile(at("program"), "p");
    await mkdir(at("f"));
    await writeFile(at("f", "program"), "p");
    for (const path of [at("program"), at("f", "program"), at("f")]) {
      await chown(path, (await stat(root)).uid, group);
      await chmod(path, 0o6755);
    }
    await ops.copy(at("program"), at("copy"));
    await ops.copy(at("f"), at("folder"));
    for (const path of [at("copy"), at("folder"), at("folder", "program")]) {
      const now = await stat(path);
      if (now.gid !== group) expect(now.mode & 0o7777).toBe(0o755);
    }
  });

  test("what a group may do with a moved item is not another group's to do", async () => {
    const was = { mode: 0o100640, uid: 1, gid: 2 };
    expect(modeOfMoved(was, { uid: 1, gid: 2 })).toBe(0o640);
    expect(modeOfMoved(was, { uid: 3, gid: 2 })).toBe(0o640);
    expect(modeOfMoved(was, { uid: 1, gid: 3 })).toBe(0o600);
    expect(modeOfMoved({ ...was, mode: 0o775 }, { uid: 3, gid: 3 })).toBe(0o755);
    expect(modeOfMoved({ ...was, mode: 0o705 }, { uid: 3, gid: 3 })).toBe(0o705);
    // One of the user's own groups is carried.
    const own = (await stat(root)).gid;
    const group = (process.getgroups?.() ?? []).find((id) => id !== own);
    if (group === undefined) return;
    const real = bunRenameNew();
    const ops = operations((from, to) =>
      from === at("shared") ? "EXDEV" : real ? real(from, to) : "ENOSYS",
    );
    await writeFile(at("shared"), "s");
    await chown(at("shared"), (await stat(root)).uid, group);
    await chmod(at("shared"), 0o640);
    await ops.move(at("shared"), at("moved"), { acrossVolumes: true });
    const now = await stat(at("moved"));
    expect([now.gid, now.mode & 0o777]).toEqual([group, 0o640]);
  });

  test("a folder's permissions and dates are given to the copy, not to what took its name", async () => {
    await mkdir(at("here", "f"), { recursive: true });
    await mkdir(at("there"));
    await mkdir(at("victim"));
    await chmod(at("here", "f"), 0o755);
    await chmod(at("victim"), 0o700);
    const before = await stat(at("victim"));
    const real = bunRenameNew();
    const ops = operations((from, to) => {
      if (from === at("here", "f")) return "EXDEV";
      const said = real ? real(from, to) : "ENOSYS";
      // Someone puts a link where the copy has just come.
      execFileSync("mv", [to, `${to}-aside`]);
      execFileSync("ln", ["-s", at("victim"), to]);
      return said;
    });
    if (!real) return;
    for (const [name, call] of [
      ["copy", () => ops.copy(at("here", "f"), at("there", "copy"))],
      ["moved", () => ops.move(at("here", "f"), at("there", "moved"), { acrossVolumes: true })],
    ] as const) {
      const original = await stat(at("here", "f"));
      await call();
      const after = await stat(at("victim"));
      expect([after.mode, after.mtimeMs]).toEqual([before.mode, before.mtimeMs]);
      const copy = await stat(at("there", `${name}-aside`));
      expect(copy.mode & 0o777).toBe(0o755);
      if (name === "moved") expect(copy.mtimeMs).toBe(Math.trunc(original.mtimeMs));
    }
  });

  test("only the file that was looked at is read or written", async () => {
    await writeFile(at("secret"), "secret");
    await writeFile(at("a"), "a");
    const was = await lstat(at("a"));
    await rename(at("a"), at("aside"));
    await symlink(at("secret"), at("a"));
    expect(await code(openAsSeen(at("a"), was))).toBe("EBUSY");
    expect(await code(rewriteInPlace(at("a"), was, new Uint8Array([1]), done))).toBe("EBUSY");
    expect(await text(at("secret"))).toBe("secret");
    await rm(at("a"));
    execFileSync("mkfifo", [at("a")]);
    expect(await code(openAsSeen(at("a"), was))).toBe("EBUSY");
    await rm(at("a"));
    await writeFile(at("a"), "another");
    expect(await code(openAsSeen(at("a"), was))).toBe("EBUSY");
    expect(await names()).toEqual(["a", "aside", "secret"]);
  });

  test("what cannot be put back is whole beside the file, under its name", async () => {
    await writeFile(at("a"), "what it held", { mode: 0o640 });
    const was = await lstat(at("a"));
    const handle = await open(at("a"));
    const handles = Object.getPrototypeOf(handle) as typeof handle;
    await handle.close();
    const cut = spyOn(handles, "truncate").mockRejectedValue(new Error("the disk is gone"));
    try {
      const saved = rewriteInPlace(at("a"), was, new TextEncoder().encode("new"), done, {
        owner: "mine-",
      });
      expect(await saved.then(() => "saved", String)).toContain("what it held is in");
    } finally {
      cut.mockRestore();
    }
    const [kept = ""] = (await names()).filter((name) => name.startsWith(".yore-write-mine-"));
    expect(await readdir(at(kept))).toEqual(["a"]);
    expect(await text(at(kept, "a"))).toBe("what it held");
    expect((await stat(at(kept, "a"))).mode & 0o777).toBe(0o640);
    // One that goes well leaves nothing.
    await rm(at(kept), { recursive: true });
    await rewriteInPlace(at("a"), was, new TextEncoder().encode("new"), done, { owner: "mine-" });
    expect(await names()).toEqual(["a"]);
    expect(await text(at("a"))).toBe("new");
  });

  test("who reads the file gets what it held before a byte is written", async () => {
    await writeFile(at("a"), "old");
    const was = await lstat(at("a"));
    const write = (keepOld: RewriteOptions["keepOld"]) =>
      rewriteInPlace(at("a"), was, new TextEncoder().encode("new"), done, { keepOld });
    const refused = write(() => Promise.reject(new Error("no room")));
    expect(await refused.then(() => "saved", String)).toContain("no room");
    expect(await names()).toEqual(["a"]);
    const heard: string[] = [];
    await write(async (file, old, copy) => {
      expect(file.ino).toBe(was.ino);
      heard.push(await text(at("a")), new TextDecoder().decode(old), await text(copy ?? ""));
    });
    expect(heard).toEqual(["old", "old", "old"]);
    expect(await text(at("a"))).toBe("new");
    expect(await names()).toEqual(["a"]);
  });

  test("a save while it is asked what the file holds is not written over", async () => {
    await writeFile(at("a"), "old");
    const was = await lstat(at("a"));
    const heard: string[] = [];
    const write = (isOld: RewriteOptions["isOld"], keepOld?: RewriteOptions["keepOld"]) =>
      code(
        rewriteInPlace(at("a"), was, new TextEncoder().encode("new"), done, {
          isMeant: ({ size }) => size === was.size,
          isOld: async (content) => {
            heard.push(await content.text());
            return (await isOld?.(content)) ?? true;
          },
          keepOld,
        }),
      );
    // One that shows in the file itself, and one of the same size, before it is asked.
    const longer = async () => writeFile(at("a"), "longer").then(() => true);
    expect(await write(longer)).toBe("EBUSY");
    expect(await text(at("a"))).toBe("longer");
    await writeFile(at("a"), "old");
    const isOld = async (content: Blob) => (await content.text()) === "old";
    expect(await write(isOld, () => writeFile(at("a"), "own"))).toBe("EBUSY");
    expect(await text(at("a"))).toBe("own");
    expect(heard).toEqual(["old", "own"]);
    expect(await names()).toEqual(["a"]);
  });

  test("a copy is made in the folder of its own, whatever gets that one's name", async () => {
    await mkdir(at("elsewhere"));
    await writeFile(at("a"), "a");
    await mkdir(at("trip"));
    await writeFile(at("trip", "plan"), "plan");
    const warned = spyOn(console, "warn").mockImplementation(() => {});
    try {
      for (const name of ["a", "trip"]) {
        let own = "";
        const tools: MoveTools = {
          renameNew: bunRenameNew(),
          volumeKind: async () => {
            [own = ""] = (await names()).filter((each) => each.startsWith(".yore-write-"));
            await rename(at(own), at("aside"));
            await symlink(at("elsewhere"), at(own));
            return "disk";
          },
        };
        await copyRealItem(at(name), at("copy"), tools);
        expect(await names(at("elsewhere"))).toEqual([]);
        expect(await text(name === "a" ? at("copy") : at("copy", "plan"))).toBe(
          name === "a" ? "a" : "plan",
        );
        for (const each of [own, "aside", "copy"]) await rm(at(each), { recursive: true });
      }
    } finally {
      warned.mockRestore();
    }
  });

  test("what a file held is deleted when it was written, and nothing in its place", async () => {
    await writeFile(at("a"), "old");
    const warned = spyOn(console, "warn").mockImplementation(() => {});
    let own = "";
    try {
      await rewriteInPlace(at("a"), await lstat(at("a")), new TextEncoder().encode("new"), done, {
        isMeant: () => {
          own = readdirSync(root).find((each) => each.startsWith(".yore-write-")) ?? "";
          renameSync(at(own), at("aside"));
          mkdirSync(at(own));
          writeFileSync(at(own, "a"), "another's");
          return true;
        },
      });
    } finally {
      warned.mockRestore();
    }
    expect(await text(at("a"))).toBe("new");
    expect(await text(at(own, "a"))).toBe("another's");
  });

  test("an open file is copied whole, by the system or byte by byte", async () => {
    const bytes = new Uint8Array(2_500_000).map((_, i) => i % 251);
    await writeFile(at("big"), bytes);
    const file = await open(at("big"), "r");
    try {
      await copyOpenFile(file, at("system"), at("big"));
      await copyOpenFile(file, at("bytes"), null);
      await copyOpenFile(file, at("refused"), at("nowhere"));
    } finally {
      await file.close();
    }
    for (const name of ["system", "bytes", "refused"])
      expect(Buffer.compare(await readFile(at(name)), bytes)).toBe(0);
  });
});

describe("a copy that is watched", () => {
  const MiB = 1024 * 1024;
  // (Nothing copies for a program: each file comes a piece at a time.)
  const tools: MoveTools = { volumeKind: () => Promise.resolve("program" as const) };
  /** Stops the copy as soon as `when` says so of its progress. */
  function stopping(when: (name: string, done: number) => boolean) {
    const stop = new AbortController();
    const onProgress = ({ name, done }: { name: string; done: number }) => {
      if (when(name, done)) stop.abort();
    };
    return { signal: stop.signal, onProgress };
  }
  const reason = (call: Promise<unknown>) =>
    call.then(
      () => "done",
      (error: unknown) => (error as Error).name,
    );
  beforeEach(async () => {
    await mkdir(at("films", "old"), { recursive: true });
    await writeFile(at("films", "a"), new Uint8Array(3 * MiB).fill(1));
    await writeFile(at("films", "old", "b"), new Uint8Array(MiB / 2).fill(2));
  });

  test.each(["program", "disk"] as const)(
    "says how far it is, up to all of it (%s)",
    async (kind) => {
      const said: { name: string; done: number }[] = [];
      await copyRealItem(
        at("films"),
        at("copy"),
        { volumeKind: () => Promise.resolve(kind) },
        { onProgress: (progress) => said.push({ ...progress }) },
      );
      expect(said.at(-1)?.done).toBe(3.5 * MiB);
      expect(said.map(({ done }) => done)).toEqual(
        said.map(({ done }) => done).sort((a, b) => a - b),
      );
      expect(new Set(said.map(({ name }) => name))).toEqual(new Set(["films", "a", "old", "b"]));
      expect(await names(at("copy"))).toEqual(["a", "old"]);
      // A long file is said piece by piece.
      if (kind === "program") expect(said.filter(({ name }) => name === "a").length).toBe(4);
    },
  );

  test("stopped in the middle of a file, nothing of it is left", async () => {
    const watch = stopping((name, done) => name === "a" && done >= MiB);
    expect(await reason(copyRealItem(at("films", "a"), at("copy"), tools, watch))).toBe(
      "AbortError",
    );
    expect(await names()).toEqual(["films"]);
    expect((await stat(at("films", "a"))).size).toBe(3 * MiB);
  });

  test("stopped in a folder, or with all of it copied, nothing of it is left", async () => {
    for (const when of [
      (name: string) => name === "b",
      (_: string, done: number) => done >= 3.5 * MiB,
    ]) {
      const copying = copyRealItem(at("films"), at("copy"), tools, stopping(when));
      expect(await reason(copying)).toBe("AbortError");
      expect(await names()).toEqual(["films"]);
      expect(await names(at("films"))).toEqual(["a", "old"]);
    }
  });

  test("stopped before it begins, it does not begin", async () => {
    const signal = AbortSignal.abort();
    expect(await reason(copyRealItem(at("films"), at("copy"), tools, { signal }))).toBe(
      "AbortError",
    );
    expect(await reason(moveRealItem(at("films"), at("moved"), { signal }, tools))).toBe(
      "AbortError",
    );
    expect(await names()).toEqual(["films"]);
  });

  test("a move to another disk that is stopped leaves the original, whole", async () => {
    const other: MoveTools = { ...tools, renameNew: () => "EXDEV" };
    const move = (when: Parameters<typeof stopping>[0]) =>
      moveRealItem(at("films"), at("moved"), { acrossVolumes: true, ...stopping(when) }, other);
    for (const when of [
      (name: string) => name === "b",
      (_: string, done: number) => done >= 3.5 * MiB,
    ]) {
      expect(await reason(move(when))).toBe("AbortError");
      expect(await names()).toEqual(["films"]);
      expect((await stat(at("films", "a"))).size).toBe(3 * MiB);
      expect((await stat(at("films", "old", "b"))).size).toBe(MiB / 2);
    }
  });

  test("says what there is of it, and nothing once it is taken back", async () => {
    const other: MoveTools = { ...tools, renameNew: () => "EXDEV" };
    const made: string[] = [];
    const watch = (end = "b") => ({
      ...stopping((name) => name === end),
      onMade: (what: string) => void made.push(what),
    });
    await reason(copyRealItem(at("films"), at("copy"), tools, watch()));
    expect(made.splice(0)).toEqual(["part", "nothing"]);
    // (Nobody lets go of a rename: it is done, or it is not.)
    const how = { acrossVolumes: true, ...watch() };
    await reason(moveRealItem(at("films"), at("moved"), how, other));
    expect(made.splice(0)).toEqual(["all", "nothing", "part", "nothing"]);
    await copyRealItem(at("films"), at("copy"), tools, watch("no such file"));
    expect(made).toEqual(["part", "all"]);
  });
});

describe("a long file whose copy is watched", () => {
  const MiB = 1024 * 1024;
  const size = 20 * MiB + 5;
  let pieces: [at: number, length: number][] = [];
  let release = () => {};
  /** A system that copies `count` pieces, at most `most` of each, and then none. */
  function system({ most = Infinity, count: these = Infinity } = {}) {
    pieces = [];
    release = bindCopyRangeHost({
      copy(from, to, at, length) {
        if (pieces.length >= these) return Promise.resolve(0);
        const part = new Uint8Array(Math.min(length, most));
        const count = readSync(from, part, 0, part.length, at);
        if (count) writeSync(to, part, 0, count, at);
        pieces.push([at, length]);
        return Promise.resolve(count);
      },
    });
  }
  /** Copies it (as nothing copies it whole); `stopAt`: how much is enough. */
  async function copyIt(source: string | null = at("nowhere"), stopAt = Infinity) {
    const said: number[] = [];
    const stop = new AbortController();
    const steps = copySteps({
      signal: stop.signal,
      onProgress({ done }) {
        said.push(done);
        if (done >= stopAt) stop.abort();
      },
    });
    const file = await open(at("long"), "r");
    try {
      await copyOpenFile(file, at("copy"), source, true, { steps, size, asked: false });
    } finally {
      await file.close();
    }
    return said;
  }
  const isWhole = async () =>
    Buffer.compare(await readFile(at("copy")), await readFile(at("long"))) === 0;
  beforeEach(() =>
    writeFile(
      at("long"),
      new Uint8Array(size).map((_, i) => i % 251),
    ),
  );
  afterEach(() => {
    release();
  });

  test("the system copies it a piece at a time, and it says how far it is", async () => {
    system();
    expect(await copyIt()).toEqual([8 * MiB, 16 * MiB, size]);
    expect(pieces.map(([at]) => at)).toEqual([0, 8 * MiB, 16 * MiB, size]);
    expect(await isWhole()).toBe(true);
  });

  test("a piece that comes short goes on where it ended", async () => {
    system({ most: 5 * MiB });
    expect((await copyIt()).slice(0, 2)).toEqual([5 * MiB, 10 * MiB]);
    expect(await isWhole()).toBe(true);
  });

  test("stopped between two pieces, nothing of it is left", async () => {
    system();
    const stopped = await copyIt(at("nowhere"), 8 * MiB).catch((error: unknown) => error);
    expect((stopped as Error).name).toBe("AbortError");
    expect(pieces).toHaveLength(1);
    expect(existsSync(at("copy"))).toBe(false);
    expect((await stat(at("long"))).size).toBe(size);
  });

  test.each([0, 1])("where the system copies %d pieces, the rest is written", async (count) => {
    system({ count });
    expect((await copyIt()).at(-1)).toBe(size);
    expect(pieces).toHaveLength(count);
    expect(await isWhole()).toBe(true);
  });

  test("what a program shows as files is read and written", async () => {
    system();
    await copyIt(null);
    expect(pieces).toEqual([]);
    expect(await isWhole()).toBe(true);
  });
});

describe("a file takes the place of the one that was looked at", () => {
  const isLetter = (was: Stats) => (now: Stats | null) =>
    now?.ino === was.ino && now.size === was.size && now.mtimeMs === was.mtimeMs;
  const ways: [string, () => MoveTools][] = [
    ["by an exchange", () => ({ renameNew: bunRenameNew(), exchange: bunExchange() })],
    ["with the old one set aside", () => ({ renameNew: bunRenameNew() })],
    ["on a disk that cannot exchange", () => ({ exchange: () => "EINVAL" })],
    [
      "on another computer",
      () => ({ exchange: bunExchange(), volumeKind: () => Promise.resolve("server" as const) }),
    ],
  ];
  beforeEach(async () => {
    await writeFile(at("Letter.txt"), "as it was");
    await writeFile(at("came"), "from elsewhere");
  });
  for (const [name, tools] of ways) {
    test(name, async () => {
      const was = await lstat(at("Letter.txt"));
      await replaceMeant(at("came"), at("Letter.txt"), isLetter(was), tools());
      expect(await text(at("Letter.txt"))).toBe("from elsewhere");
      expect(await names()).toEqual(["Letter.txt"]);
    });

    test(`${name}, and not of one that was saved after the look`, async () => {
      const was = await lstat(at("Letter.txt"));
      let looks = 0;
      // Saved right after the first look: what is found the second time.
      const isMeant = (now: Stats | null) => {
        const known = isLetter(was)(now);
        if (++looks === 1) {
          writeFileSync(at("saving"), "saved meanwhile");
          renameSync(at("saving"), at("Letter.txt"));
        }
        return known;
      };
      const replaced = replaceMeant(at("came"), at("Letter.txt"), isMeant, tools());
      expect(await code(replaced)).toBe("EBUSY");
      expect(await text(at("Letter.txt"))).toBe("saved meanwhile");
      expect(await text(at("came"))).toBe("from elsewhere");
      expect(await names()).toEqual(["Letter.txt", "came"]);
    });
  }

  test("what it held is asked about before it is deleted, once it is not in the way", async () => {
    const hears = async (tools: MoveTools, answer: boolean) => {
      const was = await lstat(at("Letter.txt"));
      const heard: string[] = [];
      await writeFile(at("came"), "from elsewhere");
      const replaced = replaceMeant(
        at("came"),
        at("Letter.txt"),
        isLetter(was),
        tools,
        async (old) => {
          heard.push(await old.text());
          return answer;
        },
      );
      return { failed: await code(replaced), heard, left: await besides() };
    };
    const swaps = { renameNew: bunRenameNew(), exchange: bunExchange() };
    // It was saved in the moment between, with the size and the time it had: it
    // has its name again.
    expect(await hears(swaps, false)).toEqual({ failed: "EBUSY", heard: ["as it was"], left: [] });
    expect(await text(at("Letter.txt"))).toBe("as it was");
    expect(await hears(swaps, true)).toMatchObject({ heard: ["as it was"], left: [] });
    expect(await text(at("Letter.txt"))).toBe("from elsewhere");
    // Where two names cannot be exchanged it stays beside the new one.
    await writeFile(at("Letter.txt"), "saved");
    const { heard, left } = await hears({ renameNew: bunRenameNew() }, false);
    expect(heard).toEqual(["saved"]);
    expect(await text(at("Letter.txt"))).toBe("from elsewhere");
    expect(await Promise.all(left.map((name) => text(at(name))))).toEqual(["saved"]);
    expect((await hears({ renameNew: bunRenameNew() }, true)).left).toEqual(left);
  });

  /** The name that what was set aside has by now. */
  const besides = async () =>
    (await names()).filter((each) => /^Letter\.[0-9a-f]{8}\.txt$/.test(each));

  // What a program that adds to a file had written is in the other one.
  for (const [how, write, older, newer] of [
    ["written anew", writeFileSync, " one", " two"],
    ["added to", appendFileSync, "as it was one", "from elsewhere two"],
  ] as const)
    test(`a file ${how} after the look, and again in the new one's place, stays twice`, async () => {
      const was = await lstat(at("Letter.txt"));
      let looks = 0;
      const isMeant = (now: Stats | null) => {
        const known = isLetter(was)(now);
        looks++;
        if (looks === 1) write(at("Letter.txt"), " one");
        // The new file has the name now.
        if (looks === 2) write(at("Letter.txt"), " two");
        return known;
      };
      const tools = { renameNew: bunRenameNew(), exchange: bunExchange() };
      const replaced = replaceMeant(at("came"), at("Letter.txt"), isMeant, tools);
      expect(await code(replaced)).toBe("EBUSY");
      expect(await text(at("Letter.txt"))).toBe(newer);
      const [aside = ""] = await besides();
      expect(await text(at(aside))).toBe(older);
      expect(await names()).toEqual([aside, "Letter.txt"].sort());
    });

  test("a save that cannot get its name back is where the user finds it", async () => {
    const was = await lstat(at("Letter.txt"));
    const isMeant = (now: Stats | null) => {
      const known = isLetter(was)(now);
      if (known) writeFileSync(at("Letter.txt"), "saved meanwhile");
      return known;
    };
    let exchanges = 0;
    const exchange: Exchange = (one, other) =>
      ++exchanges === 1 ? (bunExchange()?.(one, other) ?? null) : "EIO";
    const replaced = replaceMeant(at("came"), at("Letter.txt"), isMeant, { exchange });
    expect(await code(replaced)).toBe("EIO");
    const [aside = ""] = await besides();
    expect(await text(at(aside))).toBe("saved meanwhile");
    expect(await names()).toEqual([aside, "Letter.txt"].sort());
  });

  test("what was exchanged says so by its name, until it is known what it is", async () => {
    const was = await lstat(at("Letter.txt"));
    const seen: string[][] = [];
    const isMeant = (now: Stats | null) => {
      const found = readdirSync(root).filter(isExchanged);
      seen.push(found.map((name) => `${nameToUser(name)}: ${readFileSync(at(name), "utf8")}`));
      return isLetter(was)(now);
    };
    await replaceMeant(at("came"), at("Letter.txt"), isMeant, { exchange: bunExchange() });
    expect(seen).toEqual([[], ["Letter.txt: as it was"]]);
    expect(await names()).toEqual(["Letter.txt"]);
  });

  test("nor one of a name that was free", async () => {
    const replaced = replaceMeant(at("came"), at("Letter.txt"), (now) => now === null, {});
    expect(await code(replaced)).toBe("EBUSY");
    expect(await text(at("Letter.txt"))).toBe("as it was");
    await replaceMeant(at("came"), at("New.txt"), (now) => now === null, {});
    expect(await names()).toEqual(["Letter.txt", "New.txt"]);
  });

  test("what cannot be put back is where the user finds it", async () => {
    const warned = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const was = await lstat(at("Letter.txt"));
      let looks = 0;
      const isMeant = (now: Stats | null) => {
        looks++;
        // While the old one is set aside: written to, and its name taken.
        if (looks === 2) writeFileSync(at("Letter.txt"), "a third");
        return looks === 1 && isLetter(was)(now);
      };
      const tools = { renameNew: bunRenameNew() };
      const replaced = replaceMeant(at("came"), at("Letter.txt"), isMeant, tools);
      expect(await code(replaced)).toBe("EBUSY");
      expect(await text(at("Letter.txt"))).toBe("a third");
      const [aside = ""] = await besides();
      expect(await text(at(aside))).toBe("as it was");
    } finally {
      warned.mockRestore();
    }
  });
});
