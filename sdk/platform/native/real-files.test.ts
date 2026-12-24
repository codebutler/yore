import { rejection } from "../../std/testing/promise.ts";
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { fstatSync, unlinkSync } from "node:fs";
import {
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
  type FileHandle,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brokenLinks } from "./broken-links.fixture.ts";
import { brokenBy, bunRealFileOperations, openHeld } from "./real-files.ts";
import { createFileBlobs } from "./real-file-blobs.ts";
import { bunOpenHeld } from "./real-file-holds.ts";
import { bunExchange } from "./real-file-rename.ts";
import { macInodePath } from "./macos/inode-path.ts";
import { bindRealFileOperations, realFileOperations } from "../real-files.ts";

let root = "";
beforeEach(async () => {
  // realpath: on macOS the temp folder is /var/…, a link to /private/var/….
  root = await realpath(await mkdtemp(join(tmpdir(), "yore-real-files-")));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const ops = () => bunRealFileOperations(macInodePath);
const bytes = (text: string) => new TextEncoder().encode(text);

test("bytes written are the bytes read", async () => {
  const path = join(root, "a.bin");
  const data = new Uint8Array([0, 1, 2, 250, 255]);
  await ops().write(path, data);
  expect(await ops().read(path)).toEqual(data);
});

test("part of a file is that part, and ends where the file does", async () => {
  const path = join(root, "a.txt");
  await ops().write(path, bytes("0123456789"));
  const part = async (offset: number, length: number) =>
    new TextDecoder().decode(await ops().readAt(path, offset, length));
  expect(await part(2, 3)).toBe("234");
  expect(await part(8, 100)).toBe("89");
  expect(await part(10, 5)).toBe("");
});

test("writing over a file leaves no temporary file beside it", async () => {
  const path = join(root, "a.txt");
  await ops().write(path, bytes("one"));
  await ops().write(path, bytes("two"));
  expect(await readdir(root)).toEqual(["a.txt"]);
  expect(new TextDecoder().decode(await ops().read(path))).toBe("two");
});

const linuxTest = test.skipIf(process.platform !== "linux");
linuxTest("two large files can take each other's content, whatever names they have", async () => {
  const blobs = createFileBlobs();
  const files = bunRealFileOperations(macInodePath, { blobs });
  const [a, b, again] = ["a", "b", "again"].map((name) => join(root, name)) as [
    string,
    string,
    string,
  ];
  const swap = async () => {
    const [ofA, ofB] = [await blobs.open(a, ""), await blobs.open(b, "")];
    await files.write(a, await ofB.bytes());
    await files.write(b, await ofA.bytes());
    // It can still be put back.
    expect(await ofA.text()).toBe(await readFile(b, "utf8"));
    expect(await ofB.text()).toBe(await readFile(a, "utf8"));
  };
  await writeFile(a, "of a");
  await writeFile(b, "what b holds");
  await link(a, again);
  await swap();
  expect(await readFile(again, "utf8")).toBe("what b holds");
  expect(await readFile(b, "utf8")).toBe("of a");
  // Both with several names, and as they were.
  await link(b, join(root, "b again"));
  await swap();
  expect(await readFile(again, "utf8")).toBe("of a");
  expect(await readFile(join(root, "b again"), "utf8")).toBe("what b holds");
  expect((await readdir(root)).sort()).toEqual(["a", "again", "b", "b again"]);
});

test("a save keeps the file's permissions", async () => {
  const path = join(root, "private.txt");
  await writeFile(path, "one");
  await chmod(path, 0o600);
  await ops().write(path, bytes("two"));
  expect((await stat(path)).mode & 0o777).toBe(0o600);
  await chmod(path, 0o755);
  await ops().write(path, bytes("three"));
  expect((await stat(path)).mode & 0o777).toBe(0o755);
  expect(await readFile(path, "utf8")).toBe("three");
});

test("a file is written from another one, and is a new file all the same", async () => {
  const [source, path, fresh] = [join(root, "source"), join(root, "a.txt"), join(root, "b.txt")];
  await writeFile(source, "as it was", { mode: 0o600 });
  await utimes(source, 1, 1);
  await writeFile(path, "now");
  await chmod(path, 0o640);
  await writeFile(join(root, "like"), "");
  const from = { path: source, size: 9 };
  const { stat: made } = await ops().write(path, from);
  await ops().write(fresh, from);
  expect(await readFile(path, "utf8")).toBe("as it was");
  expect(await readFile(source, "utf8")).toBe("as it was");
  expect(made.size).toBe(9);
  expect(made.modifiedAt).toBeGreaterThan(Date.now() - 60_000);
  const modeOf = async (at: string) => (await stat(at)).mode & 0o777;
  expect(await modeOf(path)).toBe(0o640);
  // What any new file here gets, and not what the source had.
  expect(await modeOf(fresh)).toBe(await modeOf(join(root, "like")));
  expect((await readdir(root)).sort()).toEqual(["a.txt", "b.txt", "like", "source"]);
});

test("a save through a symlink writes its target and keeps the link", async () => {
  const target = join(root, "target.txt");
  const link_ = join(root, "link.txt");
  await writeFile(target, "one");
  await symlink(target, link_);
  await ops().write(link_, bytes("two"));
  expect((await lstat(link_)).isSymbolicLink()).toBe(true);
  expect(await readFile(target, "utf8")).toBe("two");
  expect((await readdir(root)).sort()).toEqual(["link.txt", "target.txt"]);
});

test("the real path follows links and says when nothing is there", async () => {
  const real = (path: string) => ops().realPath?.(join(root, path));
  await writeFile(join(root, "real.txt"), "one");
  await symlink(join(root, "real.txt"), join(root, "link.txt"));
  await symlink(join(root, "gone"), join(root, "nowhere"));
  expect(await real("link.txt")).toBe(join(root, "real.txt"));
  expect(await real("nothing")).toBeNull();
  expect((await Promise.allSettled([real("nowhere")]))[0].status).toBe("rejected");
});

test("the place of a path is where it really leads", async () => {
  const at = ops();
  const placeOf = (path: string, itself?: boolean) => at.placeOf(path, itself);
  const file = join(root, "folder", "file.txt");
  await mkdir(join(root, "folder"));
  await writeFile(file, "one");
  await symlink(join(root, "folder"), join(root, "to folder"));
  await symlink("folder/file.txt", join(root, "to file"));
  await symlink(join(root, "to file"), join(root, "to link"));
  expect(await placeOf(file)).toBe(file);
  expect(await placeOf(join(root, "to folder", "file.txt"))).toBe(file);
  expect(await placeOf(join(root, "to link"))).toBe(file);
  // The link itself, wherever the folder it is in really is.
  expect(await placeOf(join(root, "to link"), true)).toBe(join(root, "to link"));
  // What is not there yet is where it would be made, through a link as well.
  expect(await placeOf(join(root, "to folder", "new", "a.txt"))).toBe(
    join(root, "folder", "new", "a.txt"),
  );
  await symlink("to folder/made", join(root, "to nothing"));
  expect(await placeOf(join(root, "to nothing"))).toBe(join(root, "folder", "made"));
  await symlink("ring b", join(root, "ring a"));
  await symlink("ring a", join(root, "ring b"));
  expect(await rejection(placeOf(join(root, "ring a")))).toMatchObject({ code: "ELOOP" });
});

test("a save of a hard-linked file writes in place: every name sees it", async () => {
  const a = join(root, "a.txt");
  const b = join(root, "b.txt");
  await writeFile(a, "one");
  await link(a, b);
  const before = await stat(a);
  await ops().write(a, bytes("two"));
  expect(await readFile(b, "utf8")).toBe("two");
  expect((await stat(a)).ino).toBe(before.ino);
  expect((await readdir(root)).sort()).toEqual(["a.txt", "b.txt"]);
});

test("a guarded save goes over the file that is meant, and over no other", async () => {
  const path = join(root, "letter.txt");
  await writeFile(path, "one");
  const guarded = bunRealFileOperations(macInodePath, { exchange: bunExchange() });
  const refused = () => rejection(guarded.write(path, bytes("two"), undefined, () => false));
  expect(await refused()).toMatchObject({ code: "EBUSY" });
  await link(path, join(root, "same.txt"));
  expect(await refused()).toMatchObject({ code: "EBUSY" });
  expect(await readFile(path, "utf8")).toBe("one");
  expect((await readdir(root)).sort()).toEqual(["letter.txt", "same.txt"]);
  await guarded.write(path, bytes("two"), undefined, (item) => item?.size === 3);
  expect(await readFile(join(root, "same.txt"), "utf8")).toBe("two");
  await rm(path);
  await symlink(join(root, "same.txt"), path);
  expect(await rejection(guarded.write(path, bytes("three"), undefined, () => true))).toMatchObject(
    { code: "EBUSY" },
  );
  expect(await readFile(join(root, "same.txt"), "utf8")).toBe("two");
});

/** The class of open files, whose methods a test watches or makes fail. */
async function fileHandles(): Promise<FileHandle> {
  const file = await open(join(root, "any"), "w");
  await file.close();
  await rm(join(root, "any"));
  return Object.getPrototypeOf(file) as FileHandle;
}

test("a save is on the disk before it replaces the document, and private until then", async () => {
  const path = join(root, "private.txt");
  await writeFile(path, "old");
  await chmod(path, 0o600);
  const handles = await fileHandles();
  const temporary = async () => (await readdir(root)).find((name) => name !== "private.txt") ?? "";
  const seen: string[] = [];
  const before = process.umask(0);
  // oxlint-disable-next-line typescript/unbound-method -- called with each handle as `this`
  const { writeFile: writeHandle, sync } = handles;
  const spies = [
    spyOn(handles, "writeFile").mockImplementation(async function (this: FileHandle, data) {
      const { mode } = await stat(join(root, await temporary()));
      seen.push(`write ${(mode & 0o777).toString(8)}`);
      await writeHandle.call(this, data);
    }),
    spyOn(handles, "sync").mockImplementation(async function (this: FileHandle) {
      seen.push(`sync ${await readFile(path, "utf8")}`);
      await sync.call(this);
    }),
  ];
  try {
    await ops().write(path, bytes("new"));
  } finally {
    for (const spy of spies) spy.mockRestore();
    process.umask(before);
  }
  // The file, and then the folder that has its name.
  expect(seen).toEqual(["write 600", "sync old", "sync new"]);
  expect(await readdir(root)).toEqual(["private.txt"]);
});

test("a document with as long a name as there can be is saved", async () => {
  const path = join(root, `${"n".repeat(251)}.txt`);
  await ops().write(path, bytes("one"));
  await ops().write(path, bytes("two"));
  expect(await readFile(path, "utf8")).toBe("two");
  expect(await readdir(root)).toHaveLength(1);
});

test("a hard-linked file that cannot be written whole keeps what it held", async () => {
  const [a, b] = [join(root, "a.txt"), join(root, "b.txt")];
  await writeFile(a, "what it held");
  await link(a, b);
  const handles = await fileHandles();
  const kept: number[] = [];
  const full = spyOn(handles, "truncate").mockImplementationOnce(async () => {
    kept.push((await readdir(root)).length);
    throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" });
  });
  try {
    expect(
      await ops()
        .write(a, bytes("new"))
        .catch((error: unknown) => (error as { code?: unknown }).code),
    ).toBe("ENOSPC");
  } finally {
    full.mockRestore();
  }
  // Meanwhile it was beside them, had the computer stopped.
  expect(kept).toEqual([3]);
  expect(await readFile(b, "utf8")).toBe("what it held");
  expect((await readdir(root)).sort()).toEqual(["a.txt", "b.txt"]);
});

test("an item that cannot be looked at does not take the folder with it", async () => {
  const closed = join(root, "closed");
  await mkdir(closed);
  await writeFile(join(closed, "in"), "x");
  await writeFile(join(root, "a.txt"), "a");
  await symlink(join(closed, "in"), join(root, "link"));
  await chmod(closed, 0o000);
  try {
    const items = await ops().list(root);
    expect(items.map((item) => item.name).sort()).toEqual(["a.txt", "closed", "link"]);
    // The link is there, whatever it leads to, and can be removed.
    expect(items.find((item) => item.name === "link")?.stat.link?.target).toBe(join(closed, "in"));
    await ops().remove(join(root, "link"));
  } finally {
    await chmod(closed, 0o700);
  }
  expect(await readFile(join(closed, "in"), "utf8")).toBe("x");
});

test("stat reports kind, size and inode; a missing path is null", async () => {
  const path = join(root, "a.txt");
  await ops().write(path, bytes("hello"));
  const file = await ops().stat(path);
  expect(file?.kind).toBe("file");
  expect(file?.size).toBe(5);
  expect(file?.inode).toBeGreaterThan(0);
  expect((await ops().stat(root))?.kind).toBe("directory");
  expect(await ops().stat(join(root, "missing"))).toBeNull();
});

test("list names a folder's items with their stats", async () => {
  await ops().write(join(root, "a.txt"), bytes("a"));
  await ops().mkdir(join(root, "sub/deeper"), true);
  const items = (await ops().list(root))
    .map((i) => [i.name, i.stat.kind])
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  expect(items).toEqual([
    ["a.txt", "file"],
    ["sub", "directory"],
  ]);
});

test("append grows a file, creating it when missing", async () => {
  const path = join(root, "log.txt");
  await ops().append(path, bytes("ab"));
  await ops().append(path, bytes("cd"));
  expect(new TextDecoder().decode(await ops().read(path))).toBe("abcd");
});

test.skipIf(process.platform !== "darwin")(
  "a moved file's inode resolves to its new path",
  async () => {
    const a = join(root, "a.txt");
    const b = join(root, "b.txt");
    await ops().write(a, bytes("x"));
    await ops().move(a, b);
    const moved = await ops().stat(b);
    if (!moved) throw new Error("b.txt is missing");
    expect(await ops().pathOfInode(moved.device, moved.inode)).toBe(await realpath(b));
  },
);

test("copy duplicates and remove deletes; removing a missing path is ENOENT", async () => {
  const a = join(root, "a.txt");
  await ops().write(a, bytes("x"));
  await ops().copy(a, join(root, "b.txt"));
  await ops().remove(a);
  expect(await readdir(root)).toEqual(["b.txt"]);
  expect(ops().remove(a)).rejects.toMatchObject({ code: "ENOENT" });
});

test("a file under the home folder is writable", async () => {
  await ops().write(join(root, "a.txt"), bytes("x"));
  expect(await ops().isWritable(join(root, "a.txt"))).toBe(true);
  expect(ops().homeDirectory().length).toBeGreaterThan(1);
});

let stopWatch: (() => void) | null = null;
afterEach(() => {
  stopWatch?.();
  stopWatch = null;
});

// No deadline of its own: a host too loaded to report in time fails by the
// test timeout, which `bun run test` (scripts/test.mjs) runs again.
test("watch reports a file written inside the watched folder", async () => {
  const changed = Promise.withResolvers<string>();
  stopWatch = ops().watch(root, (path) => {
    changed.resolve(path);
  });
  // FSEvents starts asynchronously: write after it is listening.
  await Bun.sleep(100);
  await ops().write(join(root, "new.txt"), bytes("x"));
  expect((await changed.promise).startsWith(root)).toBe(true);
}, 20_000);

test("the seam throws until bound", () => {
  expect(() => realFileOperations()).toThrow("Real file operations are not bound");
  const release = bindRealFileOperations(ops());
  try {
    expect(() => bindRealFileOperations(ops())).toThrow("already bound");
    expect(realFileOperations().homeDirectory()).toBe(ops().homeDirectory());
  } finally {
    release();
  }
  expect(() => realFileOperations()).toThrow("not bound");
});

test("a watch that fails after it starts warns, closes and does not crash", () => {
  const watcher = Object.assign(new EventEmitter(), { closed: 0 });
  const close = () => {
    watcher.closed++;
  };
  const ops = bunRealFileOperations(macInodePath, {
    watchPath: () => Object.assign(watcher, { close }),
  });
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const stop = ops.watch(root, () => {});
    const error = Object.assign(new Error("EPERM: operation not permitted, watch"), {
      code: "EPERM",
    });
    expect(() => watcher.emit("error", error)).not.toThrow();
    expect(warn).toHaveBeenCalledWith(`[real-files] cannot watch ${root}:`, error);
    expect(watcher.closed).toBe(1);
    stop();
  } finally {
    warn.mockRestore();
  }
});

/** Watches `folder`, and says what a host would. */
function watchSaid(folder: string) {
  let say: (event: string, name: string | null) => void = () => {};
  const heard: string[] = [];
  const ops = bunRealFileOperations(macInodePath, {
    watchPath: (_path, _options, listener) => {
      say = listener;
      return Object.assign(new EventEmitter(), { close: () => {} });
    },
  });
  stopWatch = ops.watch(folder, (path) => heard.push(path.slice(root.length)), {
    recursive: false,
    onLost: () => heard.push("lost"),
    onGone: () => heard.push("gone"),
  });
  return async (event: string, name: string | null) => {
    heard.length = 0;
    say(event, name);
    await Bun.sleep(120);
    return [...heard];
  };
}

test("a watched folder that is removed, or made again, is told of as gone", async () => {
  const folder = join(root, "inbox");
  await mkdir(folder);
  let say = watchSaid(folder);
  // A host may name the folder itself while it is still there.
  expect(await say("rename", "inbox")).toEqual(["/inbox/inbox"]);
  expect(await say("rename", null)).toEqual(["/inbox"]);
  await rm(folder, { recursive: true });
  expect(await say("rename", "inbox")).toEqual(["/inbox/inbox", "gone"]);

  await mkdir(folder);
  say = watchSaid(folder);
  await rm(folder, { recursive: true });
  // (Another in between: a number that is free is given again.)
  await mkdir(join(root, "between"));
  await mkdir(folder);
  expect(await say("rename", null)).toEqual(["/inbox", "gone"]);
});

test("a host that says it did not tell everything is heard", async () => {
  const say = watchSaid(root);
  expect(await say("lost", null)).toEqual(["lost"]);
  expect(await say("change", null)).toEqual([process.platform === "linux" ? "lost" : ""]);
});

// Holding a file: both openers are non-blocking and keep only a descriptor
// that is a regular file, so a FIFO at the path (even one swapped in after
// the path was checked) is never a hang and never held.
for (const [name, opener] of [
  ["openHeld", openHeld],
  ["bunOpenHeld", bunOpenHeld],
] as const) {
  test(`${name} opens a FIFO without blocking and does not hold it`, async () => {
    const fifo = join(root, "pipe");
    execFileSync("mkfifo", [fifo]);
    expect(await opener(fifo)).toBeNull();
  });

  test(`${name} holds a regular file and nothing else`, async () => {
    const path = join(root, "a.txt");
    await writeFile(path, "a");
    const held = await opener(path);
    expect(held).not.toBeNull();
    expect(fstatSync(held?.fd ?? -1).nlink).toBe(1);
    unlinkSync(path);
    expect(fstatSync(held?.fd ?? -1).nlink).toBe(0);
    held?.close();
    expect(await opener(root)).toBeNull();
    expect(await opener(join(root, "missing"))).toBeNull();
  });
}

test("a hold is the opener's descriptor, and a FIFO is never held", async () => {
  const fifo = join(root, "pipe");
  execFileSync("mkfifo", [fifo]);
  for (const opener of [openHeld, bunOpenHeld]) {
    const files = bunRealFileOperations(macInodePath, { openHeld: opener });
    expect(await files.hold?.(fifo)).toBeNull();
    const path = join(root, "b.txt");
    await writeFile(path, "b");
    const hold = await files.hold?.(path);
    expect(hold?.stat()?.links).toBe(1);
    hold?.close();
    expect(hold?.stat()).toBeNull();
  }
  // An opener that refuses (the file was swapped for a FIFO after the
  // check) leaves nothing held.
  const refusing = bunRealFileOperations(macInodePath, { openHeld: () => Promise.resolve(null) });
  expect(await refusing.hold?.(join(root, "b.txt"))).toBeNull();
});

test("a save tells the time the file has once it is closed, and never that of other bytes", async () => {
  const path = join(root, "c.txt");
  const time = new Date(1_700_000_000_000);
  /** Saves "mine" while `run` has the file, between its last look and its close. */
  const saving = async (run: (at: string) => Promise<void>) => {
    const files = bunRealFileOperations(macInodePath, {
      async openHeld(at) {
        await run(at);
        return null;
      },
    });
    const { stat: told } = await files.write(path, bytes("mine"), () => true);
    return { told, now: await files.stat(path) };
  };
  // (As a server does it. Over nothing first, then over the file.)
  for (let saves = 0; saves < 2; saves++) {
    const { told, now } = await saving((at) => utimes(at, time, time));
    expect(told.modifiedAt).toBe(time.getTime());
    expect(told).toEqual(now ?? told);
  }
  const { told, now } = await saving(async (at) => {
    await writeFile(at, "THEY");
    await utimes(at, time, time);
  });
  expect([told.inode, now?.modifiedAt]).toEqual([now?.inode ?? 0, time.getTime()]);
  expect(told.modifiedAt).not.toBe(time.getTime());
});

test("a device or a pipe is there, and is never read", async () => {
  const zero = "/dev/zero";
  expect((await ops().stat(zero))?.kind).toBe("file");
  const said = (error: unknown) => String(error);
  expect(await ops().read(zero).catch(said)).toContain("not a file");
  expect(await ops().readAt(zero, 0, 16).catch(said)).toContain("not a file");
});

test("a file is cut to a length in place, and a volume says what is free", async () => {
  const path = join(root, "disk.img");
  await ops().write(path, bytes("0123456789"));
  const before = await stat(path);
  await ops().truncate?.(path, 4);
  expect(await readFile(path, "utf8")).toBe("0123");
  expect((await stat(path)).ino).toBe(before.ino);
  // A folder that is not made yet is on its parent's volume.
  const space = await ops().space?.(join(root, "not", "yet"));
  expect(space?.free).toBeGreaterThan(0);
  expect(space?.total).toBeGreaterThanOrEqual(space?.free ?? Infinity);
});

test("a file is written over in place, and past its end with zeros between", async () => {
  const path = join(root, "drive.img");
  await ops().write(path, bytes("0123456789"));
  const before = await stat(path);
  await ops().writeAt?.(path, 3, bytes("abc"));
  expect(await readFile(path, "utf8")).toBe("012abc6789");
  const told = await ops().writeAt?.(path, 12, bytes("z"));
  expect(await readFile(path, "utf8")).toBe("012abc6789\0\0z");
  expect(told?.size).toBe(13);
  expect((await stat(path)).ino).toBe(before.ino);
  await ops().sync?.(path);
  expect(await readFile(path, "utf8")).toBe("012abc6789\0\0z");
  for (const mode of [0o444, 0o200, 0o644]) {
    await chmod(path, mode); // (what was written before is synced all the same)
    await ops().sync?.(path);
  }
  const unsynced = await ops()
    .sync?.(join(root, "none.img"))
    .catch((error: unknown) => String(error));
  expect(unsynced).toContain("ENOENT");
  const none = await ops()
    .writeAt?.(join(root, "none.img"), 0, bytes("a"))
    .catch((error: unknown) => String(error));
  expect(none).toContain("ENOENT");
});

test("a link that cannot be followed is there, and says why", async () => {
  const folder = join(root, "links");
  await mkdir(folder);
  const links = await brokenLinks(folder, root);
  try {
    const items = await ops().list(folder);
    expect(items.map(({ name }) => name).sort()).toEqual(links.names);
    const whys = items.map(({ name, stat }) => [name, stat.link?.broken]);
    expect(Object.fromEntries(whys)).toMatchObject({ nowhere: "gone", round: "gone" });
    // (Root may look into any folder, and finds nothing in this one.)
    const shut = process.getuid?.() === 0 ? "gone" : "closed";
    expect((await ops().stat(join(folder, "shut.txt")))?.link?.broken).toBe(shut);
    expect(await ops().stat(join(folder, "never"))).toBeNull();
    for (const name of links.names) await ops().remove(join(folder, name));
    await ops().remove(folder);
  } finally {
    await links.open();
  }
  const by = (code: string) => brokenBy(Object.assign(new Error(code), { code }));
  expect(["ENOENT", "ENOTDIR", "ELOOP"].map(by)).toEqual(["gone", "gone", "gone"]);
  expect(["EACCES", "ENOTCONN", "EIO"].map(by)).toEqual(["closed", "closed", "closed"]);
});

test("the names in a folder come without asking what they lead to", async () => {
  await mkdir(join(root, "names/folder"), { recursive: true });
  await writeFile(join(root, "names/file"), "");
  await symlink("nowhere", join(root, "names/link"));
  const names = await ops().names(join(root, "names"));
  expect(names.sort((a, b) => a.name.localeCompare(b.name))).toEqual([
    { name: "file", kind: "file" },
    { name: "folder", kind: "directory" },
    { name: "link", kind: "link", target: join(root, "names/nowhere") },
  ]);
});
