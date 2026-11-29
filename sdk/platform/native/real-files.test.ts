import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { EventEmitter } from "node:events";
import {
  chmod,
  link,
  lstat,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bunRealFileOperations } from "./real-files.ts";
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

test("writing over a file leaves no temporary file beside it", async () => {
  const path = join(root, "a.txt");
  await ops().write(path, bytes("one"));
  await ops().write(path, bytes("two"));
  expect(await readdir(root)).toEqual(["a.txt"]);
  expect(new TextDecoder().decode(await ops().read(path))).toBe("two");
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
