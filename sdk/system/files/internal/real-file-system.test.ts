import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import {
  existsSync,
  mkdirSync,
  realpathSync,
  renameSync,
  statSync,
  truncateSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { createRealFileSystem } from "./real-file-system.ts";
import { bunRealFileOperations } from "../../../platform/native/real-files.ts";
import { withinFolders } from "../../../platform/native/open-folders.ts";
import { createFileBlobs } from "../../../platform/native/real-file-blobs.ts";
import { driveGone, driveLeaving, driveStays } from "../../../platform/drives.ts";
import type { Window } from "../../../gui/toolkit.ts";
import { bunRealFileAttributes } from "../../../platform/native/real-file-attributes.ts";
import type { RealFileHold, RealFileOperations, RealStat } from "../../../platform/real-files.ts";
import {
  createMemoryRealFileRecords,
  createSqliteRealFileRecords,
  type RealFileRecords,
} from "./real-file-records.ts";
import { bunSqliteFileHost } from "./backends/bun-sqlite-host.ts";
import type { FileSystemHost } from "./files-binding.ts";
import { followById } from "../follow.ts";
import { bindCallingContext, forProgram } from "../../program/internal/calling.ts";
import { makeProgram } from "../../program/internal/program.ts";
import { createWorkContext } from "../../../platform/native/work-context.ts";
import { brokenLinks } from "../../../platform/native/broken-links.fixture.ts";
import { isWaiting, sleepingFiles } from "../../../platform/sleeping-files.fixture.ts";

let root = "";
let home = "";
let appData = "";
let fs: FileSystemHost;

/** Where an inode is, found by walking the test's folder: portable, where
 *  macOS's `/.vol` is not (CI runs on Linux). */
function scanInodePath(base: string) {
  return async (device: number, inode: number): Promise<string | null> => {
    const walk = async (dir: string): Promise<string | null> => {
      for (const name of await readdir(dir)) {
        const path = join(dir, name);
        const info = await stat(path).catch(() => null);
        if (!info) continue;
        if (info.dev === device && info.ino === inode) return path;
        if (info.isDirectory()) {
          const found = await walk(path);
          if (found) return found;
        }
      }
      return null;
    };
    return walk(base);
  };
}

function testOps(base: string, homeDir: string): RealFileOperations {
  return { ...bunRealFileOperations(scanInodePath(base)), homeDirectory: () => homeDir };
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "yore-real-fs-")));
  home = join(root, "home");
  appData = join(root, "app-support");
  await mkdir(join(home, "Documents"), { recursive: true });
  fs = createRealFileSystem({
    ops: testOps(root, home),
    appDataRoot: appData,
    closed: { yore: [] },
  });
});
/** Listeners a watcher test started and has not stopped. */
const listening = new Set<() => void>();
afterEach(async () => {
  for (const stop of listening) stop();
  listening.clear();
  await rm(root, { recursive: true, force: true });
});

async function failure(call: () => unknown): Promise<{ code?: unknown; message: string } | null> {
  try {
    await call();
    return null;
  } catch (error) {
    return error as { code?: unknown; message: string };
  }
}

test("named folders are the Mac's; Yore-only ones are unsupported", async () => {
  expect(fs.folder("home")).toBe(home);
  expect(fs.folder("documents")).toBe(`${home}/Documents`);
  expect(fs.folder("pictures")).toBe(`${home}/Pictures`);
  expect(fs.folder("games")).toBe(`${home}/Documents/Games`);
  expect(fs.folder("trash")).toBe(`${home}/.Trash`);
  expect((await failure(() => fs.folder("shared")))?.code).toBe("ENOTSUP");
  expect((await failure(() => fs.folder("sync")))?.code).toBe("ENOTSUP");
  expect(fs.appDataFolder("text")).toBe(`${appData}/text`);
  expect(fs.appDataRoot()).toBe(appData);
  expect((await failure(() => fs.appDataFolder("../x")))?.code).toBe("EINVAL");
});

test("all of it is operations: an app's own copy of it is made of nothing else", () => {
  const others = Object.entries(fs).filter(([, member]) => typeof member !== "function");
  expect(others).toEqual([]);
});

test("text written is UTF-8 on disk and reads back", async () => {
  const path = `${home}/Documents/a.txt`;
  await fs.writeText(path, "hé");
  expect(await fs.readText(path)).toBe("hé");
  expect([...(await readFile(path))]).toEqual([0x68, 0xc3, 0xa9]);
});

test("a reader of parts of a file never reads the whole", async () => {
  const path = `${home}/Documents/long.bin`;
  writeFileSync(path, "0123456789");
  const ops = testOps(root, home);
  const whole = spyOn(ops, "read");
  const source = await createRealFileSystem({
    ops,
    appDataRoot: appData,
    closed: { yore: [] },
  }).openReadSource(path);
  if (source instanceof Blob) throw new Error("the whole file was read");
  expect(source.size).toBe(10);
  expect(new TextDecoder().decode(await source.read(3, 4))).toBe("3456");
  await source.close();
  expect(whole).not.toHaveBeenCalled();
  expect((await failure(() => fs.openReadSource(`${home}/none`)))?.code).toBe("ENOENT");
});

test("a neighbor's file is asked for its picture, by whatever link, and never read", async () => {
  const neighbors = `${root}/neighbors`;
  await mkdir(`${neighbors}/Bob/Work`, { recursive: true });
  writeFileSync(`${neighbors}/Bob/Work/cat.jpg`, "x");
  await symlink(`${neighbors}/Bob`, `${home}/Bob`);
  writeFileSync(`${home}/own.jpg`, "x");
  const asked: string[] = [];
  const options = {
    ops: testOps(root, home),
    appDataRoot: appData,
    closed: { yore: [] },
    neighbors: () => neighbors,
  };
  const files = createRealFileSystem({
    ...options,
    neighborPicture: (path) => {
      asked.push(path);
      return Promise.resolve(new Blob(["small"]));
    },
  });
  const ask = { type: "image", px: 32, signal: new AbortController().signal };
  expect(await files.thumbnail?.(`${neighbors}/Bob/Work/cat.jpg`, ask)).toBeInstanceOf(Blob);
  expect(await files.thumbnail?.(`${home}/Bob/Work/cat.jpg`, ask)).toBeInstanceOf(Blob);
  expect(asked).toEqual([`${neighbors}/Bob/Work/cat.jpg`, `${neighbors}/Bob/Work/cat.jpg`]);
  expect(await files.thumbnail?.(`${home}/Bob`, { ...ask, type: "folder" })).toBeNull();
  // Undefined would have it read: right for the user's own, and only for those.
  expect(await files.thumbnail?.(`${home}/own.jpg`, ask)).toBeUndefined();
  const without = createRealFileSystem(options);
  expect(await without.thumbnail?.(`${neighbors}/Bob/Work/cat.jpg`, ask)).toBeNull();
  expect(asked).toHaveLength(2);
});

test("a file whose place cannot be told is not read for its picture either", async () => {
  const ops: RealFileOperations = {
    ...testOps(root, home),
    realPath: () => Promise.reject(new Error("the neighbor does not answer")),
  };
  const files = createRealFileSystem({
    ops,
    appDataRoot: appData,
    closed: { yore: [] },
    neighbors: () => `${root}/far`,
  });
  const ask = { type: "image", px: 32, signal: new AbortController().signal };
  expect(await files.thumbnail?.(`${home}/Bob/cat.jpg`, ask)).toBeNull();
  expect(await files.readHead?.(`${home}/Bob/cat.jpg`, 10)).toBeNull();
});

test("a note record becomes a plain file", async () => {
  const path = `${home}/Documents/n.txt`;
  await fs.write(path, { type: "note", body: "x" });
  const entry = await fs.read(path);
  expect(entry).toMatchObject({ type: "file", mime: "text/plain", name: "n.txt", path, size: 1 });
  expect(await readFile(path, "utf8")).toBe("x");
});

test("an image record's data URL is written as its bytes", async () => {
  const path = `${home}/Pictures/dot.png`;
  await fs.mkdir(`${home}/Pictures`);
  await fs.write(path, { type: "image", body: "data:image/png;base64,AAEC" });
  expect([...(await readFile(path))]).toEqual([0, 1, 2]);
  expect((await fs.read(path)).mime).toBe("image/png");
  await fs.writeBlob(path, new Uint8Array([9, 8]));
  expect([...new Uint8Array(await (await fs.readBlob(path)).arrayBuffer())]).toEqual([9, 8]);
});

test("a text body that begins with data: is written verbatim, never decoded", async () => {
  const path = `${home}/Documents/notes.yaml`;
  await fs.write(path, { type: "note", body: "data:x,y" });
  expect(await readFile(path, "utf8")).toBe("data:x,y");
  const id = (await fs.stat(path))?.id ?? "";
  await fs.patchById(id, { body: "data: a, b" });
  expect(await readFile(path, "utf8")).toBe("data: a, b");
  await fs.writeById(id, { type: "note", body: "data: 100%, done" });
  expect(await readFile(path, "utf8")).toBe("data: 100%, done");
  // A typeless patch of an image file still decodes its data URL.
  await fs.mkdir(`${home}/Pictures`);
  const png = `${home}/Pictures/p.png`;
  await fs.writeBlob(png, new Uint8Array([7]));
  await fs.patch(png, { body: "data:image/png;base64,AAEC" });
  expect([...(await readFile(png))]).toEqual([0, 1, 2]);
});

test("a document written as a text record reads back with its body", async () => {
  const docs = `${home}/Documents`;
  // Page: a page record under the bare name the user saved it as.
  const page =
    (await fs.write(`${docs}/Essay`, { type: "page", creator: "page", body: "<p>Hé</p>" })).id ??
    "";
  expect((await fs.readById(page)).body).toBe("<p>Hé</p>");
  expect((await fs.read(`${docs}/Essay`)).body).toBe("<p>Hé</p>");
  expect((await fs.stat(`${docs}/Essay`))?.body).toBe("<p>Hé</p>");
  expect((await fs.statById(page))?.body).toBe("<p>Hé</p>");
  // Calendar: an extensionless event named by its title.
  const event = JSON.stringify({ title: "Lunch", start: "2026-11-25T12:00" });
  await fs.write(`${docs}/(untitled)`, { type: "event", creator: "calendar", body: event });
  expect((await fs.read(`${docs}/(untitled)`)).body).toBe(event);
  // Text files by MIME.
  await fs.writeText(`${docs}/a.json`, "{}");
  expect((await fs.read(`${docs}/a.json`)).body).toBe("{}");
  // Binary files have none, and a listing reads no file.
  await fs.writeBlob(`${docs}/blob`, new Uint8Array([0, 159, 146, 150]));
  expect((await fs.read(`${docs}/blob`)).body).toBeUndefined();
  await fs.writeBlob(`${docs}/p.png`, new Uint8Array([137, 80, 78, 71]));
  expect((await fs.read(`${docs}/p.png`)).body).toBeUndefined();
  expect((await fs.list(docs)).every((entry) => entry.body === undefined)).toBe(true);
});

test("a Slide stack round-trips: what was written is what the next open reads", async () => {
  const path = `${home}/Documents/Deck`;
  const stack = JSON.stringify({
    version: 1,
    current: 0,
    cards: [{ id: "c1", objects: [{ id: "obj-1", kind: "text", content: "Hello, data: 1, 2" }] }],
  });
  const id = (await fs.write(path, { type: "slide", body: stack })).id ?? "";
  const opened = await fs.readById(id);
  expect(opened.body).toBe(stack);
  // Its autosave writes back what it read: the file is unchanged.
  await fs.writeById(id, { type: "slide", body: opened.body ?? "" });
  expect(await readFile(path, "utf8")).toBe(stack);
});

test("a document of many megabytes opens again; a stat of it brings no content", async () => {
  // A deck with its pictures inside. Without its text Slide took it for a new
  // one, and the next edit saved an empty deck over it.
  const path = `${home}/Documents/Pictures`;
  const stack = JSON.stringify({ version: 1, cards: ["x".repeat(6 * 1024 * 1024)] });
  const id = (await fs.write(path, { type: "slide", body: stack })).id ?? "";
  expect((await fs.readById(id)).body).toBe(stack);
  expect((await fs.read(path)).body).toBe(stack);
  const known = await fs.stat(path);
  expect(known?.body).toBeUndefined();
  expect(known?.size).toBe(stack.length);
});

test("a folder is a folder record; list sorts by name", async () => {
  const docs = `${home}/Documents`;
  await fs.writeText(`${docs}/b.txt`, "b");
  await fs.writeText(`${docs}/a.txt`, "a");
  await fs.mkdir(`${docs}/C`);
  expect((await fs.stat(docs))?.type).toBe("folder");
  const listed = await fs.list(docs);
  expect(listed.map((e) => e.name)).toEqual(["a.txt", "b.txt", "C"]);
  expect(listed.map((e) => e.type)).toEqual(["file", "file", "folder"]);
  expect(listed[0]?.path).toBe(`${docs}/a.txt`);
});

test("uniqueName numbers the way Finder does", async () => {
  const docs = `${home}/Documents`;
  expect(await fs.uniqueName(docs, "a.txt")).toBe("a.txt");
  await fs.writeText(`${docs}/a.txt`, "a");
  expect(await fs.uniqueName(docs, "a.txt")).toBe("a 2.txt");
  await fs.writeText(`${docs}/a 2.txt`, "a");
  expect(await fs.uniqueName(docs, "a.txt")).toBe("a 3.txt");
  await fs.mkdir(`${docs}/Folder`);
  expect(await fs.uniqueName(docs, "Folder")).toBe("Folder 2");
});

test("an id survives the backend's own saves, which replace the inode", async () => {
  const path = `${home}/Documents/doc.txt`;
  const id = (await fs.writeText(path, "one")).id;
  if (!id) throw new Error("no id");
  expect(id).toMatch(/^real:\d+:\d+(:\d+|-[a-z0-9]+)$/);
  await fs.writeById(id, { type: "note", body: "two" });
  await fs.writeText(path, "three");
  expect((await fs.stat(path))?.id).toBe(id);
  expect(await fs.pathFor(id)).toBe(path);
  expect(await fs.readText(path)).toBe("three");
  expect((await fs.readById(id)).path).toBe(path);
  await fs.patchById(id, { body: "four" });
  expect(await fs.readText(path)).toBe("four");
});

test("a file put over a document keeping its birth and modified times is still another file", async () => {
  // An editor's atomic save that keeps the creation date looks the same as
  // a restore from a backup or a file made within one tick of a coarse
  // clock: the same name, length and times, another inode. No evidence
  // says it is the document, so a stale save must not land on it.
  for (const watched of [false, true]) {
    const volume = fakeVolume();
    const fs1 = session(createMemoryRealFileRecords(), volume.ops);
    const path = `${home}/Documents/doc-${String(watched)}.txt`;
    const id = (await fs1.writeText(path, "mine")).id ?? "";
    const heard = watched ? replacementHeard(fs1, path, id) : null;
    if (heard) await settle();
    volume.replaceKeepingTimes(path, "THEM");
    if (heard) {
      expect(await heard.next).not.toBe(id);
      expect(heard.gone()).toBe(false);
    }
    expect((await failure(() => fs1.writeById(id, { type: "note", body: "MINE" })))?.code).toBe(
      "ENOENT",
    );
    expect(await readFile(path, "utf8")).toBe("THEM");
    expect(await fs1.statById(id)).toBeNull();
    expect((await fs1.stat(path))?.id).not.toBe(id);
  }
});

test("a save is refused over what another program wrote into the file since", async () => {
  const path = `${home}/Documents/doc.txt`;
  const mine = await fs.writeText(path, "mine");
  const id = mine.id ?? "";
  // Written in place: the same file, so its id still names it.
  await Bun.sleep(5);
  writeFileSync(path, "their");
  for (const save of [
    () => fs.writeById(id, { type: "note", body: "mine, later" }, { base: mine }),
    () => fs.patchById(id, { body: "mine, later" }, { base: mine }),
  ])
    expect((await failure(save))?.code).toBe("ECHANGED");
  expect(await readFile(path, "utf8")).toBe("their");
  // What is not content is no save of it; and one read again may be saved.
  await fs.patchById(id, { x: 1 }, { base: mine });
  const saved = await fs.writeById(id, { body: "both" }, { base: await fs.readById(id) });
  await fs.patchById(id, { body: "both, later" }, { base: saved });
  expect(await readFile(path, "utf8")).toBe("both, later");
});

test("an atomic save that does not keep the birth time leaves the id naming nothing", async () => {
  // It cannot be told from a delete and an unrelated file made at the path:
  // the file there is opened again by its path, with an id of its own.
  const path = `${home}/Documents/doc.txt`;
  const id = (await fs.writeText(path, "mine")).id ?? "";
  writeFileSync(`${home}/Documents/.saving`, "theirs");
  renameSync(`${home}/Documents/.saving`, path);
  expect((await failure(() => fs.writeById(id, { type: "note", body: "stale" })))?.code).toBe(
    "ENOENT",
  );
  expect(await readFile(path, "utf8")).toBe("theirs");
  expect((await fs.stat(path))?.id).not.toBe(id);
  expect(await fs.statById(id)).toBeNull();
});

test("rename, move, copy and remove act on the real files", async () => {
  const docs = `${home}/Documents`;
  const id = (await fs.writeText(`${docs}/a.txt`, "a")).id;
  if (!id) throw new Error("no id");
  await fs.renameById(id, { name: "b.txt" });
  expect(await fs.pathFor(id)).toBe(`${docs}/b.txt`);
  await fs.mkdir(`${docs}/Sub`);
  await fs.move(`${docs}/b.txt`, `${docs}/Sub/b.txt`);
  expect(await fs.pathFor(id)).toBe(`${docs}/Sub/b.txt`);
  await fs.copy(`${docs}/Sub`, `${docs}/Copy`);
  expect(await fs.readText(`${docs}/Copy/b.txt`)).toBe("a");
  await fs.remove(`${docs}/Sub`);
  expect(await fs.exists(`${docs}/Sub`)).toBe(false);
  expect(await fs.pathFor(id)).toBeNull();
  expect(await fs.statById(id)).toBeNull();
});

test("what a copy had to leave in a folder goes when the folder is looked at, and nothing else", async () => {
  const records = createMemoryRealFileRecords();
  fs = createRealFileSystem({
    ops: testOps(root, home),
    appDataRoot: appData,
    closed: { yore: [] },
    records,
  });
  const share = join(home, "Share");
  const put = async (name: string, ...files: string[]) => {
    await mkdir(join(share, name), { recursive: true });
    for (const file of files) await writeFile(join(share, name, file), "half");
  };
  await put(".yore-write-1-1-left", "film");
  await put(".yore-write-1-2-empty");
  // Somebody put something of their own into this one.
  await put(".yore-write-1-3-used", "film", "notes");
  await put(".yore-write-1-4-other", "film");
  await put("films", "film");
  const gone = ["left", "empty", "used"].map((name, i) => `.yore-write-1-${String(i + 1)}-${name}`);
  for (const name of [...gone, "films", "nothing"]) records.setUnfinished(join(share, name), true);
  records.setUnfinished(join(home, "Elsewhere", "film"), true);
  await fs.list(share);
  while (records.unfinished().length > 2) await Bun.sleep(5);
  // One that is not there now may be on a volume that is not mounted.
  expect(records.unfinished().sort()).toEqual([
    join(home, "Elsewhere", "film"),
    join(share, "nothing"),
  ]);
  expect((await readdir(share)).sort()).toEqual([
    ".yore-write-1-3-used",
    ".yore-write-1-4-other",
    "films",
  ]);
  expect(await readdir(join(share, "films"))).toEqual(["film"]);
});

test("a move, a rename and a patched name never replace another file unasked", async () => {
  const docs = `${home}/Documents`;
  const id = (await fs.writeText(`${docs}/a.txt`, "a")).id ?? "";
  const other = (await fs.writeText(`${docs}/b.txt`, "b")).id ?? "";
  for (const attempt of [
    () => fs.move(`${docs}/a.txt`, `${docs}/b.txt`),
    () => fs.rename(`${docs}/a.txt`, `${docs}/b.txt`),
    () => fs.patch(`${docs}/a.txt`, { name: "b.txt" }),
    () => fs.patchById(id, { name: "b.txt" }),
    () => fs.renameById(id, { name: "b.txt" }),
  ])
    expect((await failure(attempt))?.code).toBe("EEXIST");
  expect(await fs.readText(`${docs}/a.txt`)).toBe("a");
  expect(await fs.readText(`${docs}/b.txt`)).toBe("b");
  expect(await fs.pathFor(other)).toBe(`${docs}/b.txt`);
  // Its own name in capitals is no other file's.
  await fs.renameById(id, { name: "A.txt" });
  expect((await readdir(docs)).sort()).toEqual(["A.txt", "b.txt"]);
  expect(await fs.pathFor(id)).toBe(`${docs}/A.txt`);
  await fs.move(`${docs}/A.txt`, `${docs}/b.txt`, { overwrite: true });
  expect(await readdir(docs)).toEqual(["b.txt"]);
  expect(await fs.readText(`${docs}/b.txt`)).toBe("a");
  expect(await fs.pathFor(id)).toBe(`${docs}/b.txt`);
  expect(await fs.pathFor(other)).toBeNull();
});

test("a copied folder's links lead where they led, in the copy", async () => {
  const docs = `${home}/Documents`;
  await fs.mkdir(`${docs}/F/sub`);
  await fs.writeText(`${docs}/F/sub/file`, "original");
  await symlink("sub/file", `${docs}/F/link`);
  await symlink("not there", `${docs}/F/dangling`);
  await symlink("../../outside", `${docs}/F/out`);
  await fs.writeText(`${home}/outside`, "outside");
  await fs.patch(`${docs}/F/sub`, { x: 4, y: 5 });
  await fs.copy(`${docs}/F`, `${home}/G`);
  expect(await readlink(`${home}/G/link`)).toBe("sub/file");
  expect(await readlink(`${home}/G/dangling`)).toBe("not there");
  expect(await fs.readText(`${home}/G/out`)).toBe("outside");
  expect(await fs.stat(`${home}/G/sub`)).toMatchObject({ x: 4, y: 5 });
  await fs.writeText(`${home}/G/link`, "changed");
  expect(await fs.readText(`${docs}/F/sub/file`)).toBe("original");
});

/** Files whose folder `drive` stands for another volume. `onCross` runs once an
 *  item is known to go there or back, and before it is copied. */
async function withDrive(onCross: () => void = () => {}) {
  const drive = join(root, "drive");
  await mkdir(drive);
  const real = realpathSync.native(drive);
  // (A way to it may lead through an open folder.)
  const onDrive = (path: string) => {
    const folder = realpathSync.native(dirname(path));
    return folder === real || folder.startsWith(`${real}/`);
  };
  const ops: RealFileOperations = {
    ...bunRealFileOperations(scanInodePath(root), {
      renameNew: (from, to) => {
        if (onDrive(from) !== onDrive(to)) {
          onCross();
          return "EXDEV";
        }
        if (statSync(to, { throwIfNoEntry: false })) return "EEXIST";
        renameSync(from, to);
        return null;
      },
    }),
    homeDirectory: () => home,
  };
  return {
    drive,
    files: createRealFileSystem({ ops, appDataRoot: appData, closed: { yore: [] } }),
  };
}

test("a document moved to another volume is the same document there", async () => {
  const { drive, files } = await withDrive();
  const folder = `${home}/Documents/F`;
  await files.mkdir(folder);
  const id = (await files.writeText(`${folder}/doc.txt`, "one")).id ?? "";
  const alone = (await files.writeText(`${home}/Documents/alone.txt`, "alone")).id ?? "";
  await files.patchById(id, { x: 7 });
  const base = (await files.statById(id)) ?? undefined;
  expect((await failure(() => files.move(folder, `${drive}/F`)))?.code).toBe("EXDEV");
  const paths: string[] = [];
  const stop = followById(files, id, { onPath: (path) => void paths.push(path) });
  await files.move(folder, `${drive}/F`, { acrossVolumes: true });
  await files.move(`${home}/Documents/alone.txt`, `${drive}/alone.txt`, { acrossVolumes: true });
  stop();
  expect(await readdir(`${home}/Documents`)).toEqual([]);
  expect(new Set(paths)).toEqual(new Set([`${drive}/F/doc.txt`]));
  expect(await files.pathFor(id)).toBe(`${drive}/F/doc.txt`);
  expect(await files.pathFor(alone)).toBe(`${drive}/alone.txt`);
  expect((await files.statById(id))?.x).toBe(7);
  await files.writeById(id, { type: "note", body: "two" }, { base });
  expect(await readFile(`${drive}/F/doc.txt`, "utf8")).toBe("two");
});

test("what another program wrote while a document went to another volume is not written over", async () => {
  let once: (() => void) | null = null;
  const { drive, files } = await withDrive(() => {
    const run = once;
    once = null;
    run?.();
  });
  const changes: string[] = [];
  const watch = files.watch("/", (event) => {
    if (event.kind === undefined && event.id) changes.push(event.id);
  });
  for (const [name, inFolder, atomic] of [
    ["a", false, false],
    ["b", true, false],
    ["c", false, true],
    ["d", true, true],
  ] as const) {
    const folder = `${home}/Documents/${name}`;
    const doc = `${folder}/doc.txt`;
    await files.mkdir(folder);
    const id = (await files.writeText(doc, "opened")).id ?? "";
    const base = (await files.statById(id)) ?? undefined;
    changes.length = 0;
    once = () => {
      writeFileSync(atomic ? `${doc}.new` : doc, "THEIR NEW TEXT");
      if (atomic) renameSync(`${doc}.new`, doc);
    };
    const [from, to] = inFolder ? [folder, `${drive}/${name}`] : [doc, `${drive}/${name}.txt`];
    const refused = await failure(() => files.move(from, to, { acrossVolumes: true }));
    expect([name, once]).toEqual([name, null]);
    // Another file than the one that was to go stays where it is.
    const stays = atomic && !inFolder;
    expect([name, refused?.code]).toEqual([name, stays ? "EBUSY" : undefined]);
    expect((await readdir(drive)).includes(basename(to))).toBe(!stays);
    const now = stays ? doc : inFolder ? `${to}/doc.txt` : to;
    expect([name, changes.includes(id)]).toEqual([name, !atomic]);
    const save = await failure(() => files.writeById(id, { type: "note", body: "mine" }, { base }));
    expect([name, save?.code]).toEqual([name, atomic ? "ENOENT" : "ECHANGED"]);
    expect(await readFile(now, "utf8")).toBe("THEIR NEW TEXT");
  }
  watch.cancel();
});

test("a move takes the file that was meant, whenever another gets its name", async () => {
  const [here, there] = [`${home}/Documents/here`, `${home}/Documents/there`];
  for (let at = 1; at <= 12; at++) {
    await mkdir(here);
    await mkdir(there);
    let looks = at;
    const host = testOps(root, home);
    const files = createRealFileSystem({
      ops: {
        ...host,
        async stat(path) {
          const found = await host.stat(path);
          const isThere =
            existsSync(path) && realpathSync.native(path) === realpathSync.native(there);
          if (isThere && --looks === 0) {
            writeFileSync(`${here}/new`, "theirs");
            renameSync(`${here}/new`, `${here}/doc.txt`);
          }
          return found;
        },
      },
      appDataRoot: appData,
      closed: { yore: [] },
    });
    looks = Infinity;
    const id = (await files.writeText(`${here}/doc.txt`, "one")).id ?? "";
    const parentId = (await files.stat(there))?.id ?? "";
    looks = at;
    const refused = await failure(() => files.renameById(id, { parentId }));
    if (refused) {
      expect([at, await readdir(there)]).toEqual([at, []]);
      expect(await readFile(`${here}/doc.txt`, "utf8")).toBe("theirs");
    } else expect([at, await readFile(`${there}/doc.txt`, "utf8")]).toEqual([at, "one"]);
    await rm(here, { recursive: true });
    await rm(there, { recursive: true });
  }
});

test("the host's word that the original is gone does not end a document on its way", async () => {
  const drive = join(root, "drive");
  await mkdir(drive);
  const folder = `${home}/Documents/F`;
  let report: (path: string) => void = () => {};
  const find = scanInodePath(root);
  const real = bunRealFileOperations(async (device, inode) => {
    const path = await find(device, inode);
    // Slow enough for the move to end meanwhile.
    await new Promise((done) => setTimeout(done, 30));
    return path;
  });
  const ops: RealFileOperations = {
    ...real,
    homeDirectory: () => home,
    watch: (_path, changed) => {
      report = changed;
      return () => {};
    },
    async move(from, to) {
      const copies = await real.copy(from, to);
      await rm(from, { recursive: true });
      report(`${folder}/doc.txt`);
      await new Promise((done) => setTimeout(done, 10));
      return copies;
    },
  };
  const files = createRealFileSystem({ ops, appDataRoot: appData, closed: { yore: [] } });
  await files.mkdir(folder);
  const id = (await files.writeText(`${folder}/doc.txt`, "one")).id ?? "";
  const ends: string[] = [];
  const stop = followById(files, id, { onGone: () => void ends.push("gone") });
  await files.move(folder, `${drive}/F`, { acrossVolumes: true });
  await new Promise((done) => setTimeout(done, 100));
  stop();
  expect(ends).toEqual([]);
  expect(await files.pathFor(id)).toBe(`${drive}/F/doc.txt`);
});

test("openWrite appends to the file", async () => {
  const path = `${home}/Documents/log.bin`;
  const writer = await fs.openWrite(path);
  await writer.write(new Uint8Array([1, 2]));
  await writer.write(new Blob([new Uint8Array([3])]));
  await writer.close();
  expect([...(await readFile(path))]).toEqual([1, 2, 3]);
  const more = await fs.openWrite(path, { append: true });
  expect(more.size).toBe(3);
  await more.write(new Uint8Array([4]));
  await more.close();
  expect([...(await readFile(path))]).toEqual([1, 2, 3, 4]);
});

test("openWrite writes at an offset, in the file as it is", async () => {
  const path = `${home}/Documents/disk.img`;
  await writeFile(path, "0123456789");
  const id = (await fs.stat(path))?.id;
  const writer = await fs.openWrite(path, { append: true });
  await writer.writeAt(2, new Uint8Array([97, 98]));
  expect(writer.size).toBe(10);
  await writer.writeAt(11, new Uint8Array([99]));
  expect(writer.size).toBe(12);
  await writer.write(new Uint8Array([100]));
  expect(await writer.writeAt(-1, new Uint8Array(1)).catch((e: unknown) => e)).toBeInstanceOf(
    RangeError,
  );
  await writer.sync();
  await writer.close();
  expect(await readFile(path, "utf8")).toBe("01ab456789\0cd");
  expect((await fs.stat(path))?.id).toBe(id);
  // One that is not there yet is made.
  const made = await fs.openWrite(`${home}/Documents/new.img`, { append: true });
  await made.writeAt(1, new Uint8Array([97]));
  await made.close();
  expect(await readFile(`${home}/Documents/new.img`, "utf8")).toBe("\0a");
});

test("openWrite says when a folder did not take what was written", async () => {
  // A server that is full: closing the file fails, and nobody is told.
  const host = testOps(root, home);
  const ops: RealFileOperations = {
    ...host,
    append: async (path) => {
      const stat = await host.stat(path);
      if (!stat) throw new Error(`${path} is not there`);
      return stat;
    },
  };
  const files = createRealFileSystem({ ops, appDataRoot: appData, closed: { yore: [] } });
  const writer = await files.openWrite(`${home}/Documents/log.bin`);
  expect((await failure(() => writer.write(new Uint8Array([1, 2]))))?.code).toBe("EIO");
});

test("mutations made through the backend notify its watchers", async () => {
  const docs = `${home}/Documents`;
  const events: { path: string; kind?: string; id?: string; to?: string }[] = [];
  const watch = fs.watch(docs, (event) => {
    events.push(event as { path: string; kind?: string; id?: string; to?: string });
  });
  const id = (await fs.writeText(`${docs}/a.txt`, "a")).id;
  await fs.rename(`${docs}/a.txt`, `${docs}/b.txt`);
  await fs.remove(`${docs}/b.txt`);
  watch.cancel();
  await fs.writeText(`${docs}/c.txt`, "c");
  expect(events).toContainEqual({ path: `${docs}/a.txt`, id });
  expect(events).toContainEqual(
    expect.objectContaining({ kind: "move", to: `${docs}/b.txt`, id }) as never,
  );
  expect(events).toContainEqual(expect.objectContaining({ kind: "remove", id }) as never);
  expect(events.some((e) => e.path.endsWith("c.txt"))).toBe(false);
});

test("history and sessions are the host's to keep; mounts and the Trash are not this backend's", async () => {
  const path = `${home}/Documents/a.txt`;
  const id = (await fs.writeText(path, "a")).id ?? "";
  for (const call of [
    () => fs.listVersionsById(id),
    () => fs.listVersions(path),
    () => fs.readVersionById(id, 1),
    () => fs.restoreVersionById(id, 1),
    () => fs.deleteVersionById(id, 1),
    () => fs.checkpoint(path),
    () => fs.checkpointById(id),
    () => fs.labelVersion(path, 1, "x"),
    () => fs.labelVersionById(id, 1, "x"),
    () => fs.listSessions(path),
    () => fs.listSessionsById(id),
    () => fs.beginSession(path),
    () => fs.beginSessionById(id),
    () => fs.emptyTrash(),
    () => fs.restoreFromTrash(`${home}/.Trash/a.txt`),
    // No file panels bound: nothing to hand the item to.
    () => fs.moveToTrash(path),
  ]) {
    expect((await failure(call))?.code).toBe("ENOTSUP");
  }
  // Unsupported async members reject rather than throw.
  const rejected = fs.listVersionsById(id).then(
    () => null,
    (error: unknown) => (error as { code?: unknown }).code,
  );
  expect(await rejected).toBe("ENOTSUP");
  expect(fs.isSharedPath(path)).toBe(false);
  expect(fs.isEjectable(home)).toBe(false);
  expect(fs.listMounts()).toEqual([]);
  expect(await fs.readFork(path, "rsrc")).toBeNull();
});

test("moveToTrash hands the item to the bound file panels", async () => {
  const { bindFilePanelHost } = await import("../../../platform/file-panels.ts");
  const path = `${home}/Documents/a.txt`;
  const id = (await fs.writeText(path, "a")).id;
  const trashed: string[] = [];
  const release = bindFilePanelHost({
    pick: () => Promise.resolve(null),
    trash: async (item) => {
      trashed.push(item);
      await rm(item);
      return `${home}/.Trash/a.txt`;
    },
  });
  const events: { kind?: string; id?: string }[] = [];
  const watch = fs.watch(home, (event) => {
    events.push(event as { kind?: string; id?: string });
  });
  try {
    expect(await fs.moveToTrash(path)).toBe(`${home}/.Trash/a.txt`);
  } finally {
    watch.cancel();
    release();
  }
  expect(trashed).toEqual([path]);
  expect(events).toContainEqual(expect.objectContaining({ kind: "remove", id }) as never);
});

test("another item that the host's Trash took by the name is given back", async () => {
  const { bindFilePanelHost } = await import("../../../platform/file-panels.ts");
  const trash = `${home}/.Trash`;
  await mkdir(trash, { recursive: true });
  // (A script may not open the hidden Trash, and it is not asked about it.)
  const script = makeProgram({ title: "Script", path: "/work", end() {} });
  const whoAsks = {
    desktop: <T>(call: () => T): T => call(),
    script: <T>(call: () => T): T => forProgram(script, call),
  };
  const releaseContext = bindCallingContext(createWorkContext());
  try {
    for (const [who, asks] of Object.entries(whoAsks))
      for (const kind of ["file", "folder"]) {
        const name = `${kind} of the ${who}`;
        const path = `${home}/Documents/${name}`;
        if (kind === "file") await fs.writeText(path, "meant");
        else await fs.mkdir(path);
        const release = bindFilePanelHost({
          embeddable: false,
          pick: () => Promise.resolve(null),
          trash: async (item) => {
            // Another program is quicker.
            await rename(item, `${item} moved`);
            await writeFile(item, "another's");
            await rename(item, `${trash}/${name}`);
            return `${trash}/${name}`;
          },
        });
        try {
          expect((await failure(() => asks(() => fs.moveToTrash(path))))?.code).toBe("EBUSY");
        } finally {
          release();
        }
        expect(await readFile(path, "utf8")).toBe("another's");
        expect(await readdir(trash)).toEqual([]);
      }
  } finally {
    releaseContext();
  }
});

test("an item that is in the Trash already is not said to be gone", async () => {
  const { bindFilePanelHost } = await import("../../../platform/file-panels.ts");
  const path = `${home}/bin/a.txt`;
  await fs.mkdir(`${home}/bin`);
  await fs.writeText(path, "a");
  const release = bindFilePanelHost({
    pick: () => Promise.resolve(null),
    // `bin` leads to the Trash.
    trash: () => Promise.resolve(`${home}/.Trash/a.txt`),
  });
  const kinds: unknown[] = [];
  const watch = fs.watch(`${home}/bin`, (event) => kinds.push((event as { kind?: string }).kind));
  try {
    expect(await fs.moveToTrash(path)).toBe(`${home}/.Trash/a.txt`);
    expect(await fs.readText(path)).toBe("a");
  } finally {
    watch.cancel();
    release();
  }
  expect(kinds).not.toContain("remove");
});

test("a file the host's Trash refuses is where it was, under the name it had", async () => {
  const { bindFilePanelHost } = await import("../../../platform/file-panels.ts");
  const path = `${home}/Documents/a1b2`;
  await fs.writeText(path, "a");
  const asked: string[] = [];
  const release = bindFilePanelHost({
    pick: () => Promise.resolve(null),
    trash: (item) => {
      asked.push(item);
      return Promise.reject(new Error("no Trash here"));
    },
  });
  try {
    const refused = await fs.moveToTrash(path, `${home}/Documents/Letter`).then(
      () => false,
      () => true,
    );
    expect(refused).toBe(true);
  } finally {
    release();
  }
  expect(asked).toEqual([`${home}/Documents/Letter`]);
  expect(await fs.readText(path)).toBe("a");
  expect(await fs.stat(`${home}/Documents/Letter`)).toBeNull();
});

// ── Watching and following (files changed by other apps) ───────────────

/** A watcher test waits for its event with no deadline of its own: a host
 *  too loaded to deliver it fails by this test timeout, in Bun's own words,
 *  which `bun run test` (scripts/test.mjs) runs again. */
const WATCH_TIMEOUT = 20_000;

/** Resolves with the first value `listen` reports. A test that times out
 *  first never reaches its own cleanup: `afterEach` stops the listener. */
function reported<T>(listen: (report: (value: T) => void) => () => void): Promise<T> {
  return new Promise<T>((resolve) => {
    let done = false;
    const stop = listen((value) => {
      if (done) return;
      done = true;
      listening.delete(stop);
      stop();
      resolve(value);
    });
    listening.add(stop);
  });
}

/** Waits for the watcher to report a file at `path` under an id other than
 *  `id`, noting whether `id` was ever reported gone. */
function replacementHeard(host: FileSystemHost, path: string, id: string) {
  let gone = false;
  const unfollow = followById(host, id, {
    onGone: () => {
      gone = true;
    },
  });
  listening.add(unfollow);
  const next = reported<string>((report) => {
    const watch = host.watch(dirname(path), (event) => {
      const { path: at, id: other } = event as { path: string; id?: string };
      if (at === path && other !== undefined && other !== id) report(other);
    });
    return () => {
      watch.cancel();
    };
  });
  return { next, gone: () => gone };
}

/** FSEvents starts listening asynchronously. */
const settle = () => Bun.sleep(150);

test(
  "a document renamed on disk while followed reports its new path",
  async () => {
    const path = `${home}/Documents/open.txt`;
    const id = (await fs.writeText(path, "a")).id;
    const moved = reported<string | undefined>((report) => followById(fs, id, { onPath: report }));
    await settle();
    renameSync(path, `${home}/Documents/renamed.txt`);
    expect(await moved).toBe(`${home}/Documents/renamed.txt`);
    expect(await fs.pathFor(id ?? "")).toBe(`${home}/Documents/renamed.txt`);
  },
  WATCH_TIMEOUT,
);

test(
  "a document moved to another folder on disk reports its new path",
  async () => {
    const path = `${home}/Documents/open.txt`;
    await mkdir(`${home}/Elsewhere`);
    const id = (await fs.writeText(path, "a")).id;
    const moved = reported<string | undefined>((report) => followById(fs, id, { onPath: report }));
    await settle();
    renameSync(path, `${home}/Elsewhere/open.txt`);
    expect(await moved).toBe(`${home}/Elsewhere/open.txt`);
  },
  WATCH_TIMEOUT,
);

test(
  "a document deleted on disk while followed is gone",
  async () => {
    const path = `${home}/Documents/open.txt`;
    const id = (await fs.writeText(path, "a")).id;
    const gone = reported<true>((report) =>
      followById(fs, id, {
        onGone: () => {
          report(true);
        },
      }),
    );
    await settle();
    unlinkSync(path);
    expect(await gone).toBe(true);
  },
  WATCH_TIMEOUT,
);

test(
  "a rewrite by another app is a change to the same id, read fresh",
  async () => {
    const path = `${home}/Documents/open.txt`;
    const id = (await fs.writeText(path, "mine")).id ?? "";
    const changed = reported<{ path: string; id?: string; kind?: string }>((report) => {
      const watch = fs.watch(`${home}/Documents`, (event) => {
        report(event as { path: string; id?: string; kind?: string });
      });
      return () => {
        watch.cancel();
      };
    });
    await settle();
    writeFileSync(path, "theirs");
    expect(await changed).toEqual({ path, id });
    expect(await fs.readText(path)).toBe("theirs");
    expect(await (await fs.readBlob((await fs.readById(id)).path ?? "")).text()).toBe("theirs");
    // Saving over it now writes the new content, under the same id.
    await fs.writeById(id, { type: "note", body: "mine again" });
    expect(await readFile(path, "utf8")).toBe("mine again");
    expect((await fs.stat(path))?.id).toBe(id);
  },
  WATCH_TIMEOUT,
);

test(
  "the watcher hears another app's atomic save as a new file: the old id names nothing, and is not reported gone",
  async () => {
    // Something is still at the path, so an editor following the document
    // keeps its window and text; only a save by the old id is refused.
    const path = `${home}/Documents/open.txt`;
    const id = (await fs.writeText(path, "mine")).id ?? "";
    const heard = replacementHeard(fs, path, id);
    await settle();
    writeFileSync(`${home}/Documents/.saving`, "theirs");
    renameSync(`${home}/Documents/.saving`, path);
    expect(await heard.next).not.toBe(id);
    expect(heard.gone()).toBe(false);
    expect(await fs.statById(id)).toBeNull();
    expect((await fs.stat(path))?.id).not.toBe(id);
  },
  WATCH_TIMEOUT,
);

test(
  "the backend's own saves are not reported twice by the disk watcher",
  async () => {
    const docs = `${home}/Documents`;
    const events: string[] = [];
    const watch = fs.watch(docs, (event) => {
      const { kind, path } = event as { kind?: string; path: string };
      events.push(`${kind ?? "change"} ${path}`);
    });
    await settle();
    await fs.writeText(`${docs}/a.txt`, "a");
    await fs.writeText(`${docs}/a.txt`, "b");
    await fs.rename(`${docs}/a.txt`, `${docs}/b.txt`);
    await fs.remove(`${docs}/b.txt`);
    // Every report the host made of those saves is classified before one it
    // makes after them: an outside write is the marker that they are done.
    await reported<true>((report) => {
      const marker = fs.watch(docs, (event) => {
        if ((event as { path: string }).path.endsWith("/marker.txt")) report(true);
      });
      writeFileSync(`${docs}/marker.txt`, "m");
      return () => {
        marker.cancel();
      };
    });
    watch.cancel();
    expect(events.filter((event) => !event.endsWith("/marker.txt"))).toEqual([
      `change ${docs}/a.txt`,
      `change ${docs}/a.txt`,
      `move ${docs}/a.txt`,
      `move ${docs}/b.txt`,
      `remove ${docs}/b.txt`,
    ]);
  },
  WATCH_TIMEOUT,
);

// ── Races: a path's mutations and the watcher's view of it run in order ──

/** Resolves when `gate` does, or after `ms` (a gate the fixed code never
 *  opens must not hang the test). */
const gateOr = (gate: Promise<unknown>, ms: number) => Promise.race([gate, Bun.sleep(ms)]);
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

/** Ops whose `stat` of the inode a write of `slowAfter` made blocks until
 *  `release` (once): the save's own stat-after-write then lands late. */
function racingOps(slowAfter: string) {
  const base = testOps(root, home);
  const opened = Promise.withResolvers<null>();
  const written = Promise.withResolvers<null>();
  const release = Promise.withResolvers<null>();
  let slowInode: number | null = null;
  const ops: RealFileOperations = {
    ...base,
    async write(path, bytes, holds) {
      const made = await base.write(path, bytes, holds);
      if (text(bytes) === slowAfter) {
        slowInode = made.stat.inode;
        written.resolve(null);
      }
      return made;
    },
    async stat(path) {
      const info = await base.stat(path);
      if (info && info.inode === slowInode) {
        slowInode = null;
        opened.resolve(null);
        await gateOr(release.promise, 200);
      }
      return info;
    },
  };
  return {
    ops,
    written: written.promise,
    opened: opened.promise,
    release: () => {
      release.resolve(null);
    },
  };
}

test("overlapping saves of one file keep its id on the file", async () => {
  const path = `${home}/Documents/doc.txt`;
  const race = racingOps("first");
  fs = createRealFileSystem({ ops: race.ops, appDataRoot: appData, closed: { yore: [] } });
  const id = (await fs.writeText(path, "zero")).id ?? "";
  const first = fs.writeById(id, { type: "note", body: "first" });
  // The second save starts while the first one's stat-after-write is held.
  await gateOr(race.opened, 200);
  const second = fs.writeById(id, { type: "note", body: "second" });
  await second.catch(() => null);
  race.release();
  await Promise.allSettled([first, second]);
  await second;
  expect(await fs.pathFor(id)).toBe(path);
  expect((await fs.statById(id))?.id).toBe(id);
  expect((await fs.stat(path))?.id).toBe(id);
  expect(await readFile(path, "utf8")).toBe("second");
});

test("a path write during a save does not give the file a second id", async () => {
  const path = `${home}/Documents/doc.txt`;
  const race = racingOps("first");
  fs = createRealFileSystem({ ops: race.ops, appDataRoot: appData, closed: { yore: [] } });
  const id = (await fs.writeText(path, "zero")).id ?? "";
  const first = fs.writeById(id, { type: "note", body: "first" });
  await gateOr(race.opened, 200);
  const second = fs.writeText(path, "second");
  await Bun.sleep(30);
  race.release();
  await Promise.all([first, second]);
  expect((await fs.stat(path))?.id).toBe(id);
  expect(await fs.pathFor(id)).toBe(path);
});

test("a watcher report of a save, before the save finishes, adds no id and no events", async () => {
  const docs = `${home}/Documents`;
  const path = `${docs}/doc.txt`;
  const base = testOps(root, home);
  const reporters = new Map<string, (path: string) => void>();
  let slowNextStat = false;
  const ops: RealFileOperations = {
    ...base,
    async write(at, bytes, holds) {
      const made = await base.write(at, bytes, holds);
      if (text(bytes) !== "two") return made;
      slowNextStat = true;
      // The host reports the rename at once (inotify does).
      setTimeout(() => reporters.get(docs)?.(at), 0);
      return made;
    },
    async stat(at) {
      const info = await base.stat(at);
      if (slowNextStat) {
        slowNextStat = false;
        await Bun.sleep(50);
      }
      return info;
    },
    watch(dir, onChange) {
      reporters.set(dir, onChange);
      return () => {
        reporters.delete(dir);
      };
    },
  };
  fs = createRealFileSystem({ ops, appDataRoot: appData, closed: { yore: [] } });
  const id = (await fs.writeText(path, "one")).id ?? "";
  const events: string[] = [];
  const watch = fs.watch(docs, (event) => {
    const { kind, path: at, id: eventId } = event as { kind?: string; path: string; id?: string };
    events.push(`${kind ?? "change"} ${at} ${eventId === id ? "id" : String(eventId)}`);
  });
  await fs.writeById(id, { type: "note", body: "two" });
  await Bun.sleep(150);
  await fs.rename(path, `${docs}/renamed.txt`);
  reporters.get(docs)?.(path);
  reporters.get(docs)?.(`${docs}/renamed.txt`);
  await Bun.sleep(150);
  watch.cancel();
  expect(events).toEqual([`change ${path} id`, `move ${path} id`, `move ${docs}/renamed.txt id`]);
});

test("following a document watches its folder, never a folder only looked at", async () => {
  const watched: string[] = [];
  const base = testOps(root, home);
  const recording = createRealFileSystem({
    ops: {
      ...base,
      watch: (path, onChange) => {
        watched.push(path);
        return base.watch(path, onChange);
      },
    },
    appDataRoot: appData,
    closed: { yore: [] },
  });
  // Looking at a folder (here, the home's Documents) must not make its
  // parent — the whole home — a watched tree.
  await recording.stat(`${home}/Documents`);
  const id = (await recording.writeText(`${home}/Documents/open.txt`, "a")).id ?? "";
  const stop = followById(recording, id, {});
  try {
    await settle();
    expect(watched).toEqual([`${home}/Documents`]);
  } finally {
    stop();
  }
});

/** A backend whose watches are recorded as `<folder> recursive|flat`, over
 *  the real watcher or, with `fake`, over reporters the test fires itself. */
function recordingFs(
  fake = false,
  options: Partial<Parameters<typeof createRealFileSystem>[0]> = {},
) {
  const watched: string[] = [];
  const lost = new Map<string, () => void>();
  const reporters = new Map<string, (path: string) => void>();
  const base = testOps(root, home);
  const files = createRealFileSystem({
    ops: {
      ...base,
      watch: (path, onChange, how) => {
        const recursive = how?.recursive ?? true;
        watched.push(`${path} ${recursive ? "recursive" : "flat"}`);
        if (!fake) return base.watch(path, onChange, how);
        reporters.set(path, onChange);
        lost.set(path, how?.onLost ?? (() => {}));
        return () => {
          reporters.delete(path);
          lost.delete(path);
        };
      },
    },
    appDataRoot: appData,
    closed: { yore: [] },
    ...options,
  });
  return { files, watched, reporters, lost };
}

test(
  "a document directly in the home watches the home flat, never its whole tree",
  async () => {
    const { files, watched } = recordingFs();
    const id = (await files.writeText(`${home}/notes.txt`, "a")).id ?? "";
    listening.add(followById(files, id, {}));
    await settle();
    // Another app churning files deep under the home.
    await mkdir(`${home}/Library/Caches/app`, { recursive: true });
    for (let i = 0; i < 50; i++) writeFileSync(`${home}/Library/Caches/app/f${String(i)}`, "x");
    await Bun.sleep(300);
    // A later handed-out file re-syncs the watches.
    await files.writeText(`${home}/Documents/b.txt`, "b");
    expect(watched).toEqual([`${home} flat`, `${home}/Documents flat`]);
  },
  WATCH_TIMEOUT,
);

test("files the watcher hears about but never handed out are not tracked or watched", async () => {
  const { files, watched, reporters } = recordingFs(true);
  const notes = `${home}/notes.txt`;
  const id = (await files.writeText(notes, "a")).id ?? "";
  const changed = Promise.withResolvers<null>();
  const tree = files.watch(home, (event) => {
    if ((event as { path: string }).path === notes) changed.resolve(null);
  });
  listening.add(followById(files, id, {}));
  await mkdir(`${home}/Library/Caches`, { recursive: true });
  for (let i = 0; i < 100; i++) {
    const path = `${home}/Library/Caches/f${String(i)}`;
    writeFileSync(path, "x");
    reporters.get(home)?.(path);
  }
  // Reports are classified in order: once the document's change is heard,
  // every stranger before it has been.
  writeFileSync(notes, "changed");
  reporters.get(home)?.(notes);
  await changed.promise;
  await files.writeText(`${home}/Documents/b.txt`, "b");
  // One recursive watch of the home covers the document's folder and
  // Documents; no folder of a stranger is watched.
  expect(watched).toEqual([`${home} recursive`]);
  // Without the tree's listener, the handed-out files' folders are
  // watched flat — still no stranger's.
  tree.cancel();
  expect(watched.slice(1).sort()).toEqual([`${home} flat`, `${home}/Documents flat`]);
});

test("who shows a folder has it watched, but none of what is in its folders", async () => {
  const { files, watched, reporters } = recordingFs(true, {
    isShared: (path) => path.startsWith(`${home}/Server`),
  });
  const docs = `${home}/Documents`;
  await mkdir(`${docs}/Trip`);
  const heard: string[] = [];
  const shown = [docs, `${home}/Server`].map((path) =>
    files.watch(path, (event) => heard.push((event as { path: string }).path), {
      itemsOnly: true,
    }),
  );
  // Another computer may not answer: it is not asked.
  expect(watched).toEqual([`${docs} flat`]);
  // A folder with no file in it that anybody opened is followed too.
  writeFileSync(`${docs}/new.txt`, "x");
  reporters.get(docs)?.(`${docs}/new.txt`);
  while (!heard.length) await Bun.sleep(5);
  expect(heard).toEqual([`${docs}/new.txt`]);
  await files.writeText(`${docs}/Trip/plan.txt`, "x");
  await files.writeText(`${docs}/own.txt`, "x");
  expect(new Set(heard)).toEqual(new Set([`${docs}/new.txt`, `${docs}/own.txt`]));
  for (const watch of shown) watch.cancel();
  expect([...reporters.keys()]).toEqual([]);
});

test("when not everything was told, who listens there looks, and no document is lost", async () => {
  const { files, lost } = recordingFs(true);
  const docs = `${home}/Documents`;
  const path = `${docs}/a.txt`;
  const id = (await files.writeText(path, "a")).id ?? "";
  const heard: unknown[] = [];
  const shown = files.watch(docs, (event) => heard.push(event), { itemsOnly: true });
  const elsewhere = files.watch(`${home}/Music`, (event) => heard.push(event), {
    itemsOnly: true,
  });
  const moved = reported<string | undefined>((report) => followById(files, id, { onPath: report }));
  await settle();
  renameSync(path, `${docs}/b.txt`);
  lost.get(docs)?.();
  expect(heard).toContainEqual({ path: docs, kind: "lost" });
  expect(heard).not.toContainEqual({ path: `${home}/Music`, kind: "lost" });
  expect(await moved).toBe(`${docs}/b.txt`);
  shown.cancel();
  elsewhere.cancel();
});

test("who shows the Trash hears of what is in the trash of other volumes", async () => {
  const usb = `${root}/usb/.Trash-1/files`;
  const sd = `${root}/sd/.Trash-1/files`;
  const nas = `${root}/nas/.Trash-1/files`;
  const trash = `${home}/.Trash`;
  for (const path of [usb, sd, trash]) await mkdir(path, { recursive: true });
  const places = [usb];
  const { files, reporters } = recordingFs(true, {
    folders: { trash },
    trash: {
      restore: () => Promise.reject(new Error("not asked")),
      empty: () => Promise.reject(new Error("not asked")),
      places: () => Promise.resolve([...places]),
    },
    isShared: (path) => path.startsWith(`${root}/nas`),
  });
  const heard: string[] = [];
  const shown = files.watch(trash, (event) => heard.push((event as { path: string }).path), {
    itemsOnly: true,
  });
  await settle();
  expect([...reporters.keys()].sort()).toEqual([trash, usb].sort());
  writeFileSync(`${usb}/old.txt`, "x");
  reporters.get(usb)?.(`${usb}/old.txt`);
  expect(heard).toEqual([trash]);
  // A volume that comes brings its own; one of another computer is not watched.
  heard.length = 0;
  places.push(nas, sd);
  files.invalidate(`${root}/sd`, { kind: "mount" });
  expect(heard).toEqual([trash]);
  await settle();
  expect([...reporters.keys()].sort()).toEqual([trash, usb, sd].sort());
  shown.cancel();
  expect([...reporters.keys()]).toEqual([]);
});

test(
  "a folder that is removed and made again is followed as before",
  async () => {
    const docs = `${home}/Documents`;
    let isLost = Promise.withResolvers<null>();
    const heard = new Set<string>();
    const shown = fs.watch(
      docs,
      (event) => {
        const { path, kind } = event as { path: string; kind?: string };
        heard.add(path);
        if (kind === "lost") isLost.resolve(null);
      },
      { itemsOnly: true },
    );
    listening.add(() => {
      shown.cancel();
    });
    // (The host's watcher begins a moment after it was asked.)
    await Bun.sleep(100);
    await rm(docs, { recursive: true });
    await isLost.promise;
    isLost = Promise.withResolvers<null>();
    await Bun.sleep(100);
    await mkdir(docs);
    await isLost.promise;
    await Bun.sleep(100);
    writeFileSync(`${docs}/after.txt`, "x");
    while (!heard.has(`${docs}/after.txt`)) await Bun.sleep(20);
  },
  WATCH_TIMEOUT,
);

test(
  "a folder the host refuses to watch is skipped with a warning; others still follow",
  async () => {
    const protectedDir = `${home}/Protected`;
    await mkdir(protectedDir);
    const base = testOps(root, home);
    const attempted: string[] = [];
    const refusing = createRealFileSystem({
      ops: {
        ...base,
        watch: (path, onChange) => {
          attempted.push(path);
          if (path === protectedDir)
            throw Object.assign(new Error("EPERM: operation not permitted, watch"), {
              code: "EPERM",
            });
          return base.watch(path, onChange);
        },
      },
      appDataRoot: appData,
      closed: { yore: [] },
    });
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const locked = (await refusing.writeText(`${protectedDir}/locked.txt`, "a")).id ?? "";
      const path = `${home}/Documents/open.txt`;
      const open = (await refusing.writeText(path, "a")).id ?? "";
      const stopLocked = followById(refusing, locked, {});
      const moved = reported<string | undefined>((report) =>
        followById(refusing, open, { onPath: report }),
      );
      await settle();
      expect(attempted).toContain(protectedDir);
      expect(warn).toHaveBeenCalledWith(
        `[real-files] cannot watch ${protectedDir}:`,
        expect.anything(),
      );
      renameSync(path, `${home}/Documents/renamed.txt`);
      expect(await moved).toBe(`${home}/Documents/renamed.txt`);
      stopLocked();
    } finally {
      warn.mockRestore();
    }
  },
  WATCH_TIMEOUT,
);

const yoreAttributes = bunRealFileAttributes();

/** Real files with Yore attributes, as a Bun host binds them. */
function withAttributeOps(attributes: NonNullable<typeof yoreAttributes>): RealFileOperations {
  return {
    ...bunRealFileOperations(scanInodePath(root), { attributes }),
    homeDirectory: () => home,
  };
}
(yoreAttributes ? test : test.skip)(
  "Yore-only fields live in a Yore attribute: kept across saves and renames, copied, removable",
  async () => {
    const attributes = yoreAttributes;
    if (!attributes) return;
    const withAttributes = createRealFileSystem({
      ops: {
        ...bunRealFileOperations(scanInodePath(root), { attributes }),
        homeDirectory: () => home,
      },
      appDataRoot: appData,
      closed: { yore: [] },
    });
    const path = join(home, "Documents", "note.txt");
    await withAttributes.write(path, { type: "file", body: "one" });
    const heard: string[] = [];
    const watch = withAttributes.watch(dirname(path), (event) => heard.push(event.path));
    const patched = await withAttributes.patch(path, { icon: "px-note", x: 40, y: 80 });
    watch.cancel();
    // Nothing on the disk's side reports an attribute.
    expect(heard).toContain(path);
    expect(patched).toMatchObject({ icon: "px-note", x: 40, y: 80, type: "file" });
    await withAttributes.write(path, { type: "file", body: "two" });
    await withAttributes.rename(path, join(home, "Documents", "renamed.txt"));
    const renamed = join(home, "Documents", "renamed.txt");
    expect(await withAttributes.stat(renamed)).toMatchObject({ icon: "px-note", x: 40, y: 80 });
    const copy = join(home, "Documents", "copy.txt");
    await withAttributes.copy(renamed, copy);
    expect(await withAttributes.stat(copy)).toMatchObject({ icon: "px-note", x: 40 });
    // An attribute that arrived with the file from elsewhere chooses nothing:
    // only display fields of the right type are read.
    await attributes.set(
      renamed,
      "attrs",
      new TextEncoder().encode(
        JSON.stringify({ icon: "px-note", creator: "evil", target: "/Apps/X.app", x: "1", y: 2 }),
      ),
    );
    const read = await withAttributes.stat(renamed);
    expect(read).toMatchObject({ icon: "px-note", y: 2 });
    expect(read?.creator).toBeUndefined();
    expect(read?.target).toBeUndefined();
    expect(read?.x).toBeUndefined();
    await withAttributes.patch(renamed, { creator: "app", target: "/Apps/Y.app" } as never);
    expect(await withAttributes.stat(renamed)).not.toHaveProperty("creator");
    await withAttributes.patch(renamed, { icon: null, x: null, y: null });
    const cleared = await withAttributes.stat(renamed);
    expect(cleared?.icon).toBeUndefined();
    expect(await attributes.list(renamed)).toEqual([]);
  },
);

test("a copy keeps its fields though the folder it is in moves just as it ends", async () => {
  // In an attribute where there are any, and in the records.
  for (const attributes of new Set([yoreAttributes, null])) {
    const real = bunRealFileOperations(scanInodePath(root), { attributes, within: withinFolders });
    const documents = join(home, "Documents");
    const [from, into, moved] = [
      join(documents, "from"),
      join(documents, "into"),
      join(documents, "moved"),
    ];
    const files = createRealFileSystem({
      ops: {
        ...real,
        homeDirectory: () => home,
        async copy(source, target) {
          const copies = await real.copy(source, target);
          await rename(into, moved);
          return copies;
        },
      },
      appDataRoot: appData,
      closed: { yore: [] },
    });
    await mkdir(join(from, "in it"), { recursive: true });
    await mkdir(into);
    const doc = join("in it", "doc.txt");
    await files.write(join(from, doc), { type: "file", body: "text" });
    await files.patch(join(from, doc), { icon: { base: "px-note" }, x: 40 });
    await files.patch(from, { icon: { base: "px-folder" } });

    const copied = await files.copy(from, join(into, "copy"));
    expect(copied.type).toBe("folder");
    expect(await files.stat(join(moved, "copy"))).toMatchObject({ icon: { base: "px-folder" } });
    expect(await files.stat(join(moved, "copy", doc))).toMatchObject({
      icon: { base: "px-note" },
      x: 40,
    });
    await rm(from, { recursive: true });
    await rm(moved, { recursive: true });
  }
});

test("the copy of a file that may not be written to keeps its fields, and so do the others", async () => {
  const names = ["1", "2 locked", "3", "4 locked", "5"];
  // Taken along with the copy, stored afterwards, and in the records.
  const later = yoreAttributes && { ...yoreAttributes, list: () => Promise.resolve([]) };
  for (const attributes of new Set([yoreAttributes, later, null])) {
    const real = bunRealFileOperations(scanInodePath(root), { attributes, within: withinFolders });
    const files = createRealFileSystem({
      ops: { ...real, homeDirectory: () => home },
      appDataRoot: appData,
      closed: { yore: [] },
    });
    const [from, to] = [join(home, "Documents", "from"), join(home, "Documents", "to")];
    await mkdir(from);
    for (const name of names) {
      await files.write(join(from, name), { type: "file", body: name });
      await files.patch(join(from, name), { icon: { base: "px-note" }, x: 40 });
      if (name.endsWith("locked")) await chmod(join(from, name), 0o444);
    }
    await files.copy(from, to);
    for (const name of names) {
      expect(await files.stat(join(to, name))).toMatchObject({ icon: { base: "px-note" }, x: 40 });
      const isLocked = name.endsWith("locked");
      expect(((await stat(join(to, name))).mode & 0o222) === 0).toBe(isLocked);
    }
    // One alone.
    const alone = join(home, "Documents", "alone");
    expect(await files.copy(join(from, "2 locked"), alone)).toMatchObject({
      icon: { base: "px-note" },
    });
    for (const path of [from, to, alone]) await rm(path, { recursive: true, force: true });
  }
});

(yoreAttributes ? test : test.skip)(
  "a copy that takes no fields is made all the same, and the others keep theirs",
  async () => {
    const attributes = yoreAttributes;
    if (!attributes) return;
    const documents = join(home, "Documents");
    const [from, to] = [join(documents, "from"), join(documents, "to")];
    const files = createRealFileSystem({
      ops: {
        ...bunRealFileOperations(scanInodePath(root), {
          within: withinFolders,
          attributes: {
            ...attributes,
            async set(path, name, value) {
              const text = await readFile(path, "utf8").catch(() => "");
              if (text === "full" && (await attributes.list(path)).length === 0 && isCopying)
                throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" });
              await attributes.set(path, name, value);
            },
          },
        }),
        homeDirectory: () => home,
      },
      appDataRoot: appData,
      closed: { yore: [] },
    });
    let isCopying = false;
    await mkdir(from);
    for (const name of ["a", "full", "z"]) {
      await files.write(join(from, name), { type: "file", body: name });
      await files.patch(join(from, name), { icon: { base: "px-note" } });
    }
    const warned = spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      isCopying = true;
      expect(await files.copy(from, to)).toMatchObject({ type: "folder" });
      expect(warned).toHaveBeenCalledTimes(1);
    } finally {
      warned.mockRestore();
    }
    expect((await files.stat(join(to, "full")))?.icon).not.toEqual({ base: "px-note" });
    expect(await readFile(join(to, "full"), "utf8")).toBe("full");
    for (const name of ["a", "z"])
      expect(await files.stat(join(to, name))).toMatchObject({ icon: { base: "px-note" } });
  },
);

// ── Receipts ───────────────────────────────────────────────────────────

/** An installed disc as packages/internal/install.ts writes it. */
const DISC = {
  type: "file" as const,
  mime: "application/x-iso9660-image",
  kind: "disc",
  pkgVersion: 6,
  sha256: "ab".repeat(32),
  icon: "px-cd",
};

test("a disc's receipt lasts into the next session, and only while its bytes do", async () => {
  await mkdir(appData, { recursive: true });
  const records = createSqliteRealFileRecords(join(appData, "files.sqlite3"), bunSqliteFileHost);
  try {
    const { ops } = fakeVolume();
    const path = `${home}/Documents/disc.iso`;
    const written = await session(records, ops).write(path, {
      ...DISC,
      blob: new Blob([new Uint8Array(4096).fill(1)]),
    });
    expect(written).toMatchObject({ kind: "disc", pkgVersion: 6, sha256: DISC.sha256 });
    expect(await session(records, ops).stat(path)).toMatchObject({
      kind: "disc",
      pkgVersion: 6,
      sha256: DISC.sha256,
      size: 4096,
    });
    // Rewritten in place by something other than Yore: the same inode, the
    // same size, other bytes. Nothing vouches for them.
    const inode = statSync(path).ino;
    await Bun.sleep(5);
    writeFileSync(path, new Uint8Array(4096).fill(2));
    expect(statSync(path).ino).toBe(inode);
    const rewritten = await session(records, ops).stat(path);
    expect(rewritten?.size).toBe(4096);
    expect(rewritten?.sha256).toBeUndefined();
    expect(rewritten?.pkgVersion).toBeUndefined();
    expect(rewritten?.kind).toBeUndefined();
  } finally {
    records.close();
  }
});

test("a copy of a disc carries no receipt, and a save drops it", async () => {
  const { ops } = fakeVolume();
  const fs1 = session(createMemoryRealFileRecords(), ops);
  const path = `${home}/Documents/disc.iso`;
  await fs1.write(path, { ...DISC, blob: new Blob([new Uint8Array(2048)]) });
  const copy = `${home}/Documents/copy.iso`;
  await fs1.copy(path, copy);
  expect((await fs1.stat(copy))?.sha256).toBeUndefined();
  expect((await fs1.stat(path))?.sha256).toBe(DISC.sha256);
  // Saving other bytes over it (a new inode) keeps its id, not its receipt.
  await fs1.write(path, { type: "file", blob: new Blob([new Uint8Array(2048).fill(3)]) });
  expect((await fs1.stat(path))?.sha256).toBeUndefined();
  // A patch gives one to the bytes the file has.
  await fs1.patch(path, { pkgVersion: 7, sha256: "cd".repeat(32) });
  expect(await fs1.stat(path)).toMatchObject({ pkgVersion: 7, sha256: "cd".repeat(32) });
});

test("no receipt is kept where the volume reports no birth times", async () => {
  const { ops } = fakeVolume(false);
  const fs1 = session(createMemoryRealFileRecords(), ops);
  const path = `${home}/Documents/disc.iso`;
  const written = await fs1.write(path, { ...DISC, blob: new Blob([new Uint8Array(2048)]) });
  expect(written.sha256).toBeUndefined();
  expect((await fs1.stat(path))?.pkgVersion).toBeUndefined();
});

(yoreAttributes ? test : test.skip)(
  "a receipt that arrives in a file's attribute vouches for nothing",
  async () => {
    const attributes = yoreAttributes;
    if (!attributes) return;
    const fs1 = createRealFileSystem({
      ops: withAttributeOps(attributes),
      appDataRoot: appData,
      closed: { yore: [] },
    });
    const path = join(home, "Documents", "downloaded.iso");
    writeFileSync(path, new Uint8Array(2048));
    await attributes.set(
      path,
      "attrs",
      new TextEncoder().encode(
        JSON.stringify({ icon: "px-cd", kind: "disc", pkgVersion: 6, sha256: DISC.sha256 }),
      ),
    );
    const read = await fs1.stat(path);
    expect(read?.icon).toBe("px-cd");
    expect(read?.sha256).toBeUndefined();
    expect(read?.pkgVersion).toBeUndefined();
    expect(read?.kind).toBeUndefined();
  },
);

// ── Persisted identity (#2558) ─────────────────────────────────────────

/** A session of the backend over `records` (a new process, when the records
 *  are a store another session wrote). */
function session(
  records: RealFileRecords,
  ops: RealFileOperations = testOps(root, home),
): FileSystemHost {
  return createRealFileSystem({ ops, appDataRoot: appData, closed: { yore: [] }, records });
}

/** Records that count their writes. */
function countingRecords(records: RealFileRecords = createMemoryRealFileRecords()) {
  const counted = {
    ...records,
    puts: 0,
    put(record: Parameters<RealFileRecords["put"]>[0]) {
      counted.puts += 1;
      records.put(record);
    },
  };
  return counted;
}

/** Real files whose stats report a birth time, from `born` by inode (1 when
 *  it has none), so verification behaves the same on every host. */
function bornOps(
  base: RealFileOperations,
  born: Map<number, number> = new Map(),
  deviceShift = 0,
): RealFileOperations {
  const dress = (stat: RealStat): RealStat => ({
    ...stat,
    device: stat.device + deviceShift,
    createdAt: born.get(stat.inode) ?? 1,
  });
  return {
    ...base,
    stat: async (path) => {
      const stat = await base.stat(path);
      return stat && dress(stat);
    },
    list: async (path) =>
      (await base.list(path)).map((item) => ({ ...item, stat: dress(item.stat) })),
    write: async (path, bytes, holds) => {
      const made = await base.write(path, bytes, holds && ((stat) => holds(dress(stat))));
      return { ...made, stat: dress(made.stat) };
    },
    pathOfInode: (device, inode) => base.pathOfInode(device - deviceShift, inode),
  };
}

/** TextEdit-style save from another app: a new inode renamed over the path. */
function replaceOutside(path: string, text: string): void {
  const temp = join(home, "Documents", `.outside-${String(Math.random()).slice(2)}`);
  writeFileSync(temp, text);
  renameSync(temp, path);
}

test("a saved document keeps its id in the next session", async () => {
  const { ops } = fakeVolume();
  const records = createMemoryRealFileRecords();
  const path = `${home}/Documents/doc.txt`;
  const first = session(records, ops);
  const id = (await first.writeText(path, "one")).id ?? "";
  await first.writeText(path, "two");
  await first.writeById(id, { type: "note", body: "three" });
  const next = session(records, ops);
  expect((await next.stat(path))?.id).toBe(id);
  expect(await next.pathFor(id)).toBe(path);
  expect((await next.statById(id))?.body).toBe("three");
  // A session that has not looked at the file finds it by id alone.
  expect((await session(records, ops).readById(id)).path).toBe(path);
});

test("on a volume with no birth times a saved id lasts the session, never naming another file", async () => {
  const { ops } = fakeVolume(false);
  const records = createMemoryRealFileRecords();
  const path = `${home}/Documents/doc.txt`;
  const first = session(records, ops);
  const id = (await first.writeText(path, "one")).id ?? "";
  await first.writeText(path, "two");
  expect(await first.pathFor(id)).toBe(path);
  // The next session cannot be sure the file is the one the id was given to.
  await expectStale(records, ops, id, path, "two");
});

test("a saved document renamed by another app is found by id in the next session", async () => {
  const { ops } = fakeVolume();
  const records = createMemoryRealFileRecords();
  const first = session(records, ops);
  const path = `${home}/Documents/doc.txt`;
  const id = (await first.writeText(path, "one")).id ?? "";
  await first.writeText(path, "two");
  renameSync(path, `${home}/Documents/renamed.txt`);
  const next = session(records, ops);
  expect(await next.pathFor(id)).toBe(`${home}/Documents/renamed.txt`);
  expect((await next.stat(`${home}/Documents/renamed.txt`))?.id).toBe(id);
});

test("a save cut short after its rename leaves the old id naming nothing, never another file", async () => {
  const records = createMemoryRealFileRecords();
  const base = fakeVolume().ops;
  const path = `${home}/Documents/doc.txt`;
  const id = (await session(records, base).writeText(path, "one")).id ?? "";
  const dying = session(records, {
    ...base,
    write: async (at, bytes) => {
      await base.write(at, bytes);
      throw new Error("the app died here");
    },
  });
  expect((await failure(() => dying.writeText(path, "two")))?.message).toBe("the app died here");
  // Nothing says the file there is the document: it may be, but a new id is
  // safe where a wrong one is not.
  await expectStale(records, base, id, path, "two");
});

test("two sessions sharing records give a document one id through each other's saves", async () => {
  const { ops } = fakeVolume();
  const records = createMemoryRealFileRecords();
  const path = `${home}/Documents/doc.txt`;
  const a = session(records, ops);
  const b = session(records, ops);
  const id = (await a.writeText(path, "a1")).id ?? "";
  expect((await b.stat(path))?.id).toBe(id);
  await b.writeById(id, { type: "note", body: "b1" });
  await a.writeById(id, { type: "note", body: "a2" });
  await b.writeText(path, "b2");
  expect((await a.stat(path))?.id).toBe(id);
  expect((await b.statById(id))?.body).toBe("b2");
  expect(await a.pathFor(id)).toBe(path);
  expect(await session(records, ops).pathFor(id)).toBe(path);
});

test("two apps' processes, each with its own connection, agree on a document's id", async () => {
  const connect = () =>
    createSqliteRealFileRecords(join(appData, "files.sqlite3"), bunSqliteFileHost);
  await mkdir(appData, { recursive: true });
  const [textRecords, pageRecords] = [connect(), connect()];
  try {
    const path = `${home}/Documents/doc.txt`;
    const { ops } = fakeVolume();
    const text = session(textRecords, ops);
    const page = session(pageRecords, ops);
    const id = (await text.writeText(path, "1")).id ?? "";
    for (let n = 2; n < 8; n++) {
      const app = n % 2 ? text : page;
      await app.writeById(id, { type: "note", body: String(n) });
      expect((await (n % 2 ? page : text).stat(path))?.id).toBe(id);
    }
    const later = connect();
    try {
      expect((await session(later, ops).statById(id))?.body).toBe("7");
    } finally {
      later.close();
    }
  } finally {
    textRecords.close();
    pageRecords.close();
  }
});

// The shipped combination: the host's own birth times, through SQLite.
// (macOS reports them; elsewhere `bunRealFileOperations` reports none.)
(process.platform === "darwin" ? test : test.skip)(
  "a saved document keeps its id across sessions on the host's own birth times",
  async () => {
    await mkdir(appData, { recursive: true });
    const connect = () =>
      createSqliteRealFileRecords(join(appData, "files.sqlite3"), bunSqliteFileHost);
    const path = `${home}/Documents/doc.txt`;
    expect((await testOps(root, home).stat(home))?.createdAt).toBeGreaterThan(0);
    const first = connect();
    let id = "";
    try {
      const fs1 = session(first);
      id = (await fs1.writeText(path, "one")).id ?? "";
      await fs1.writeText(path, "two");
      await fs1.writeById(id, { type: "note", body: "three" });
    } finally {
      first.close();
    }
    for (const where of [path, `${home}/Documents/renamed.txt`]) {
      if (where !== path) renameSync(path, where);
      const next = connect();
      try {
        const fs2 = session(next);
        expect((await fs2.stat(where))?.id).toBe(id);
        expect(await fs2.pathFor(id)).toBe(where);
        expect((await session(next).statById(id))?.body).toBe("three");
      } finally {
        next.close();
      }
    }
  },
);

test("where only held files can be found, an open document is followed after a save", async () => {
  const base = testOps(root, home);
  const open = new Set<string>();
  const noted = (held: RealFileHold | null): RealFileHold | null => {
    const info = held?.stat();
    if (!held || !info) return null;
    const key = `${String(info.device)}:${String(info.inode)}`;
    open.add(key);
    return {
      ...held,
      close: () => {
        open.delete(key);
        held.close();
      },
    };
  };
  const ops: RealFileOperations = {
    ...base,
    pathNeedsHold: true,
    hold: async (path) => noted((await base.hold?.(path)) ?? null),
    async write(path, bytes, holds) {
      const { stat, hold } = await base.write(path, bytes, holds);
      return { stat, hold: noted(hold) };
    },
    pathOfInode: async (device, inode) =>
      open.has(`${String(device)}:${String(inode)}`) ? base.pathOfInode(device, inode) : null,
  };
  const linux = createRealFileSystem({ ops, appDataRoot: appData, closed: { yore: [] } });
  const path = `${home}/Documents/doc.txt`;
  const { id = "" } = await linux.writeText(path, "one");
  await linux.writeById(id, { type: "note", body: "two" });
  // Another program moves it.
  const moved = `${home}/Documents/moved.txt`;
  renameSync(path, moved);
  expect(await linux.pathFor(id)).toBe(moved);
  await linux.writeById(id, { type: "note", body: "three" });
  expect(await readFile(moved, "utf8")).toBe("three");
  // Listing a folder still holds none of its files.
  const held = open.size;
  writeFileSync(`${home}/Documents/other.txt`, "x");
  await linux.list(`${home}/Documents`);
  expect(open.size).toBe(held);
});

test("a drive that is ejected is let go of, but for what a window has open", async () => {
  const drive = join(root, "HOLIDAY");
  mkdirSync(drive);
  const base = testOps(root, home);
  const open = new Set<string>();
  const ops: RealFileOperations = {
    ...base,
    pathNeedsHold: true,
    async hold(path) {
      const held = (await base.hold?.(path)) ?? null;
      if (!held) return null;
      open.add(basename(path));
      return {
        ...held,
        close() {
          open.delete(basename(path));
          held.close();
        },
      };
    },
  };
  // The drive's folder is on the disk of everything else here, as one is
  // that stays when its drive is gone: the disk's own files are kept.
  const files = createRealFileSystem({ ops, appDataRoot: appData, closed: { yore: [] } });
  const list = join(drive, "Packing list.txt");
  const journal = join(drive, "Diary.txt");
  const other = join(home, "Documents", "other.txt");
  for (const path of [list, journal, other]) writeFileSync(path, "socks");
  const id = (await files.stat(list))?.id ?? "";
  await files.stat(other);
  const diary = (await files.stat(journal))?.id ?? "";
  expect([...open].sort()).toEqual(["Diary.txt", "Packing list.txt", "other.txt"]);

  const closing: (() => void)[] = [];
  const window = { app: () => "text", own: (stop: () => void) => closing.push(stop) };
  // (Without a history the session is refused; the window has the file.)
  await files
    .beginSessionById(diary, { window: window as unknown as Window })
    .catch(() => undefined);
  await driveLeaving(drive);
  expect([...open].sort()).toEqual(["Diary.txt", "other.txt"]);
  // It is the same document when it is looked at again.
  expect((await files.stat(list))?.id).toBe(id);

  for (const close of closing) close();
  await driveLeaving(drive);
  expect([...open]).toEqual(["other.txt"]);
});

test("a file let go of keeps its id while its drive stays, with or without a birth time", async () => {
  const drive = join(root, "HOLIDAY");
  mkdirSync(drive);
  for (const births of [true, false]) {
    const volume = fakeVolume(births).ops;
    const open = new Set<string>();
    const ops: RealFileOperations = {
      ...volume,
      pathNeedsHold: true,
      // Only a held file is found, as on Linux.
      pathOfInode: async (device, inode) => {
        const path = await volume.pathOfInode(device, inode);
        return path !== null && open.has(path) ? path : null;
      },
      async hold(path) {
        const held = (await volume.hold?.(path)) ?? null;
        if (!held) return null;
        open.add(path);
        return {
          ...held,
          close() {
            open.delete(path);
            held.close();
          },
        };
      },
    };
    const files = createRealFileSystem({ ops, appDataRoot: appData, closed: { yore: [] } });
    const list = join(drive, `list-${String(births)}.txt`);
    writeFileSync(list, "socks");
    const id = (await files.stat(list))?.id ?? "";
    await driveLeaving(drive);
    expect(open.size).toBe(0);
    expect(await files.pathFor(id)).toBe(list);
    // It was not ejected: the file is found again wherever it goes.
    await driveStays(drive);
    expect([...open]).toEqual([list]);
    expect((await files.stat(list))?.id).toBe(id);
    // A look alone holds it again too.
    await driveLeaving(drive);
    expect((await files.stat(list))?.id).toBe(id);
    expect([...open]).toEqual([list]);
    // Once the drive is gone, another may have a file with that number.
    await driveLeaving(drive);
    await driveGone(drive);
    const next = (await files.stat(list))?.id ?? "";
    expect(next === id).toBe(births);
    // With no birth time one that changed meanwhile is not certain.
    await driveLeaving(drive);
    writeFileSync(list, "socks and shoes");
    expect(await files.pathFor(next)).toBe(births ? list : null);
    await driveStays(drive);
    expect([...open]).toEqual(births ? [list] : []);
    // A listing, which holds nothing, gives it no id of before either.
    const [listed] = (await files.list(drive)).filter((entry) => entry.path === list);
    expect(listed?.id === next).toBe(births);
  }
});

test("a file with no birth time gets no id recorded, but keeps its display fields", async () => {
  const records = countingRecords();
  const fs1 = session(records, fakeVolume(false).ops);
  const path = `${home}/Documents/n.txt`;
  await fs1.writeText(path, "one");
  await fs1.writeText(path, "two");
  expect(records.puts).toBe(0);
  await fs1.patch(path, { icon: "px-note" });
  await fs1.writeText(path, "three");
  expect(await fs1.stat(path)).toMatchObject({ icon: "px-note" });
  expect(records.atPath(path).map((record) => record.id)).toEqual([null]);
});

test("a copy has an id of its own; a removed document's id names nothing", async () => {
  const { ops } = fakeVolume();
  const records = createMemoryRealFileRecords();
  const fs1 = session(records, ops);
  const docs = `${home}/Documents`;
  const id = (await fs1.writeText(`${docs}/a.txt`, "a")).id ?? "";
  await fs1.writeText(`${docs}/a.txt`, "saved");
  const copy = (await fs1.copy(`${docs}/a.txt`, `${docs}/b.txt`)).id;
  expect(copy).not.toBe(id);
  expect((await session(records, ops).stat(`${docs}/b.txt`))?.id).not.toBe(id);
  await fs1.remove(`${docs}/a.txt`);
  expect(records.byId(id)).toBeNull();
  expect(await fs1.statById(id)).toBeNull();
  expect(await session(records, ops).statById(id)).toBeNull();
  // A new file at its path is a new document.
  const fresh = (await fs1.writeText(`${docs}/a.txt`, "new")).id;
  expect(fresh).not.toBe(id);
});

test("a document moved over another replaces it: the other's id is gone", async () => {
  const { ops } = fakeVolume();
  const records = createMemoryRealFileRecords();
  const fs1 = session(records, ops);
  const docs = `${home}/Documents`;
  const keep = (await fs1.writeText(`${docs}/keep.txt`, "k")).id ?? "";
  await fs1.writeText(`${docs}/keep.txt`, "k2");
  const lost = (await fs1.writeText(`${docs}/lost.txt`, "l")).id ?? "";
  await fs1.writeText(`${docs}/lost.txt`, "l2");
  await fs1.renameById(keep, { name: "lost.txt", overwrite: true });
  const next = session(records, ops);
  expect((await next.stat(`${docs}/lost.txt`))?.id).toBe(keep);
  expect(await next.statById(lost)).toBeNull();
});

test("looking at files writes no records; only a save that replaces a file does", async () => {
  const records = countingRecords();
  const fs1 = session(records, fakeVolume().ops);
  const docs = `${home}/Documents`;
  for (const name of ["a.txt", "b.txt", "c.txt"]) writeFileSync(`${docs}/${name}`, name);
  await fs1.list(docs);
  for (const name of ["a.txt", "b.txt", "c.txt"]) await fs1.stat(`${docs}/${name}`);
  await fs1.writeText(`${docs}/new.txt`, "new");
  expect(records.puts).toBe(0);
  await fs1.writeText(`${docs}/a.txt`, "saved");
  expect(records.puts).toBeGreaterThan(0);
});

test("a later file given a removed or saved document's inode number gets an id of its own", async () => {
  const volume = fakeVolume(false);
  const records = createMemoryRealFileRecords();
  const docs = `${home}/Documents`;
  const fs1 = session(records, volume.ops);
  const removed = (await fs1.writeText(`${docs}/a.txt`, "a")).id ?? "";
  const inode = await volume.inodeOf(`${docs}/a.txt`);
  const device = statSync(`${docs}/a.txt`).dev;
  await fs1.remove(`${docs}/a.txt`);
  volume.reuse(inode);
  writeFileSync(`${docs}/stranger.txt`, "s");
  expect((await fs1.stat(`${docs}/stranger.txt`))?.id).toBe(`${removed}~1`);
  expect(await fs1.statById(removed)).toBeNull();
  // Where birth times say when a file was made, the number alone is not its
  // id: a later file never shares one.
  const born = fakeVolume();
  writeFileSync(`${docs}/later.txt`, "l");
  const later = await born.inodeOf(`${docs}/later.txt`);
  const laterId = (await session(records, born.ops).stat(`${docs}/later.txt`))?.id;
  expect(laterId).toMatch(new RegExp(`^real:${String(device)}:${String(later)}:\\d+$`));
  // A record left at the inode by a file born earlier gives it nothing.
  records.put({
    device,
    inode: later,
    createdAt: 7,
    path: `${docs}/old-place.txt`,
    id: "real:1:2",
    fields: { icon: "px-evil" },
    receipt: null,
  });
  const fresh = await session(records, born.ops).stat(`${docs}/later.txt`);
  expect(fresh?.id).toBe(laterId);
  expect(fresh?.icon).toBeUndefined();
  expect(await session(records, born.ops).pathFor("real:1:2")).toBeNull();
});

test("a document saved back onto its first inode number keeps its id", async () => {
  // Hosts that give inode numbers out again may put a save's replacement at
  // the number the document's id was made from.
  for (const births of [false, true]) {
    const volume = fakeVolume(births);
    const records = createMemoryRealFileRecords();
    const path = `${home}/Documents/doc-${String(births)}.txt`;
    const fs1 = session(records, volume.ops);
    const id = (await fs1.writeText(path, "one")).id ?? "";
    const first = await volume.inodeOf(path);
    await fs1.writeText(path, "two");
    volume.reuse(first);
    await fs1.writeById(id, { type: "note", body: "three" });
    expect(await volume.inodeOf(path)).toBe(first);
    expect((await fs1.stat(path))?.id).toBe(id);
    expect(await fs1.pathFor(id)).toBe(path);
    // With birth times the next session is sure of it too.
    if (births) expect((await session(records, volume.ops).statById(id))?.body).toBe("three");
  }
});

test("records that fail leave ids to the session and never fail a save or a read", async () => {
  const broken = () => {
    throw new Error("SQLITE_CORRUPT: database disk image is malformed");
  };
  const records: RealFileRecords = {
    at: broken,
    atPath: broken,
    byId: broken,
    put: broken,
    remove: broken,
    movePaths: broken,
    close: broken,
  };
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const fs1 = session(records);
    const docs = `${home}/Documents`;
    const id = (await fs1.writeText(`${docs}/doc.txt`, "one")).id ?? "";
    await fs1.writeText(`${docs}/doc.txt`, "two");
    await fs1.writeById(id, { type: "note", body: "three" });
    expect((await fs1.stat(`${docs}/doc.txt`))?.id).toBe(id);
    expect((await fs1.list(docs)).map((entry) => entry.id)).toContain(id);
    await fs1.rename(`${docs}/doc.txt`, `${docs}/renamed.txt`);
    expect((await fs1.statById(id))?.body).toBe("three");
    await fs1.remove(`${docs}/renamed.txt`);
    // Display fields that cannot be stored are an error, never a silent loss.
    await fs1.writeText(`${docs}/n.txt`, "n");
    expect(
      (await failure(() => fs1.patch(`${docs}/n.txt`, { icon: "px-note" })))?.message,
    ).toContain("SQLITE_CORRUPT");
    expect(warn).toHaveBeenCalledTimes(1);
  } finally {
    warn.mockRestore();
  }
});

test("a remounted volume's documents keep their ids and fields", async () => {
  const records = createMemoryRealFileRecords();
  const path = `${home}/Documents/doc.txt`;
  const before = session(records, bornOps(testOps(root, home)));
  const id = (await before.writeText(path, "one")).id ?? "";
  await before.writeText(path, "two");
  await before.patch(path, { icon: "px-note" });
  // The same volume, mounted again under another device number.
  const after = session(records, bornOps(testOps(root, home), new Map(), 1));
  expect(await after.pathFor(id)).toBe(path);
  expect(await after.stat(path)).toMatchObject({ id, icon: "px-note" });
});

test("display fields on a volume without attributes live in the records", async () => {
  const records = createMemoryRealFileRecords();
  const docs = `${home}/Documents`;
  const fs1 = session(records);
  await fs1.writeText(`${docs}/n.txt`, "one");
  expect(await fs1.patch(`${docs}/n.txt`, { icon: "px-note", x: 10, y: 20 })).toMatchObject({
    icon: "px-note",
    x: 10,
    y: 20,
  });
  await fs1.writeText(`${docs}/n.txt`, "two");
  await fs1.rename(`${docs}/n.txt`, `${docs}/m.txt`);
  expect(await session(records).stat(`${docs}/m.txt`)).toMatchObject({ icon: "px-note", x: 10 });
  await fs1.copy(`${docs}/m.txt`, `${docs}/c.txt`);
  expect(await session(records).stat(`${docs}/c.txt`)).toMatchObject({ icon: "px-note", y: 20 });
  await fs1.patch(`${docs}/c.txt`, { icon: null, x: null, y: null });
  expect((await fs1.stat(`${docs}/c.txt`))?.icon).toBeUndefined();
  await fs1.remove(`${docs}/m.txt`);
  writeFileSync(`${docs}/m.txt`, "new");
  expect((await session(records).stat(`${docs}/m.txt`))?.icon).toBeUndefined();
});

test("a volume that refuses attributes keeps the fields in the records", async () => {
  const records = createMemoryRealFileRecords();
  const refuse = () =>
    Promise.reject(Object.assign(new Error("ENOTSUP: no attributes"), { code: "ENOTSUP" }));
  const ops: RealFileOperations = {
    ...fakeVolume().ops,
    attributes: {
      support: () => Promise.resolve("unsupported" as const),
      get: refuse,
      set: refuse,
      remove: refuse,
      list: refuse,
    },
  };
  const fs1 = session(records, ops);
  const path = `${home}/Documents/n.txt`;
  const id = (await fs1.writeText(path, "one")).id ?? "";
  await fs1.writeText(path, "two");
  await fs1.patch(path, { icon: "px-note" });
  expect(await session(records, ops).stat(path)).toMatchObject({ id, icon: "px-note" });
});

// ── Stale ids after a restart (#2621 review) ───────────────────────────

/**
 * A volume whose inode numbers and birth times the test decides, over the
 * real files. Each new file is born when first seen (APFS never gives a
 * number out twice); `reuse(n)` makes the next new file report inode number
 * `n`, as a host that gives freed numbers out again would. `unlink` deletes a
 * file outside the backend. `births: false` is a volume with no birth times.
 */
function fakeVolume(births = true) {
  const base = testOps(root, home);
  const reported = new Map<number, { inode: number; born: number }>();
  let armed: number | null = null;
  let clock = 1000;
  const dress = (stat: RealStat): RealStat => {
    let seen = reported.get(stat.inode);
    if (!seen) {
      seen = { inode: armed ?? stat.inode, born: clock++ };
      armed = null;
      reported.set(stat.inode, seen);
    }
    const { createdAt: _host, ...rest } = stat;
    return births
      ? { ...rest, inode: seen.inode, createdAt: seen.born }
      : { ...rest, inode: seen.inode };
  };
  const realInode = async (path: string) => (await base.stat(path))?.inode;
  const ops: RealFileOperations = {
    ...base,
    stat: async (path) => {
      const found = await base.stat(path);
      return found && dress(found);
    },
    list: async (path) =>
      (await base.list(path)).map((item) => ({ ...item, stat: dress(item.stat) })),
    pathOfInode: async (device, inode) => {
      for (const [real, seen] of reported)
        if (seen.inode === inode) {
          const found = await base.pathOfInode(device, real);
          if (found !== null) return found;
        }
      return null;
    },
    write: async (path, bytes, holds) => {
      const before = await realInode(path);
      const made = await base.write(path, bytes, holds);
      if (before !== undefined && before !== made.stat.inode) reported.delete(before);
      return { ...made, stat: dress(made.stat) };
    },
    append: async (path, bytes) => dress(await base.append(path, bytes)),
    remove: async (path) => {
      const before = await realInode(path);
      await base.remove(path);
      if (before !== undefined) reported.delete(before);
    },
    hold: async (path) => {
      const hold = await base.hold?.(path);
      if (!hold) return null;
      return {
        stat: () => {
          const now = hold.stat();
          if (!now) return null;
          const seen = reported.get(now.inode);
          const { createdAt: _host, ...rest } = now;
          const inode = seen?.inode ?? now.inode;
          return births && seen ? { ...rest, inode, createdAt: seen.born } : { ...rest, inode };
        },
        close: () => {
          hold.close();
        },
      };
    },
  };
  return {
    ops,
    reuse(inode: number) {
      armed = inode;
    },
    unlink(path: string) {
      const real = statSync(path).ino;
      unlinkSync(path);
      reported.delete(real);
    },
    /** A new file put over `path` keeping the old one's birth time and
     *  modified time: an editor's atomic save that keeps the creation date,
     *  a restore from a backup, or a coarse clock. */
    replaceKeepingTimes(path: string, text: string) {
      const old = statSync(path);
      const born = reported.get(old.ino)?.born ?? clock++;
      const temp = join(dirname(path), ".saving");
      writeFileSync(temp, text);
      utimesSync(temp, old.atime, old.mtime);
      const real = statSync(temp).ino;
      reported.set(real, { inode: real, born });
      renameSync(temp, path);
      reported.delete(old.ino);
    },
    async inodeOf(path: string) {
      return (await ops.stat(path))?.inode ?? -1;
    },
  };
}

/** What a stale id must do in a new session: name nothing, refuse a write,
 *  and leave the file now at `path` — `text` — alone, with an id of its own. */
async function expectStale(
  records: RealFileRecords,
  ops: RealFileOperations,
  id: string,
  path: string,
  text: string,
) {
  const next = session(records, ops);
  expect(await next.statById(id)).toBeNull();
  expect(await next.pathFor(id)).toBeNull();
  const write = await failure(() => next.writeById(id, { type: "note", body: "stale" }));
  expect(write?.code).toBe("ENOENT");
  expect(await readFile(path, "utf8")).toBe(text);
  expect((await next.stat(path))?.id).not.toBe(id);
  expect(await next.statById(id)).toBeNull();
  expect(await readFile(path, "utf8")).toBe(text);
}

for (const births of [true, false])
  for (const reused of [false, true])
    test(`a saved document deleted while no session ran names nothing (${reused ? "reused" : "new"} inode, ${births ? "" : "no "}birth times)`, async () => {
      const volume = fakeVolume(births);
      const records = createMemoryRealFileRecords();
      const path = `${home}/Documents/doc.txt`;
      const first = session(records, volume.ops);
      const id = (await first.writeText(path, "mine 1")).id ?? "";
      await first.writeText(path, "mine 2");
      const inode = await volume.inodeOf(path);
      // Deleted and an unrelated file made at its path, with no Yore app open.
      volume.unlink(path);
      volume.reuse(reused ? inode : inode + 1_000_000);
      writeFileSync(path, "theirs");
      expect(await volume.inodeOf(path)).toBe(reused ? inode : inode + 1_000_000);
      await expectStale(records, volume.ops, id, path, "theirs");
    });

for (const births of [true, false])
  test(`an id never saved names nothing once its file is gone (${births ? "" : "no "}birth times)`, async () => {
    const volume = fakeVolume(births);
    const records = createMemoryRealFileRecords();
    const path = `${home}/Documents/doc.txt`;
    const id = (await session(records, volume.ops).writeText(path, "mine")).id ?? "";
    const inode = await volume.inodeOf(path);
    volume.unlink(path);
    volume.reuse(inode);
    writeFileSync(`${home}/Documents/other.txt`, "theirs");
    await expectStale(records, volume.ops, id, `${home}/Documents/other.txt`, "theirs");
  });

test("another app's save made while no session ran leaves the old id naming nothing", async () => {
  const volume = fakeVolume();
  const records = createMemoryRealFileRecords();
  const path = `${home}/Documents/doc.txt`;
  const first = session(records, volume.ops);
  const id = (await first.writeText(path, "one")).id ?? "";
  await first.writeText(path, "two");
  replaceOutside(path, "theirs");
  await expectStale(records, volume.ops, id, path, "theirs");
});

(yoreAttributes ? test : test.skip)(
  "a copy or a forged id attribute is never the deleted document",
  async () => {
    const attributes = yoreAttributes;
    if (!attributes) return;
    const ops = withAttributeOps(attributes);
    const records = createMemoryRealFileRecords();
    const docs = `${home}/Documents`;
    const first = session(records, ops);
    const id = (await first.writeText(`${docs}/doc.txt`, "one")).id ?? "";
    await first.writeText(`${docs}/doc.txt`, "two");
    // Finder's Duplicate carries every attribute.
    writeFileSync(`${docs}/copy.txt`, "copy");
    for (const name of await attributes.list(`${docs}/doc.txt`)) {
      const value = await attributes.get(`${docs}/doc.txt`, name);
      if (value) await attributes.set(`${docs}/copy.txt`, name, value);
    }
    unlinkSync(`${docs}/doc.txt`);
    await expectStale(records, ops, id, `${docs}/copy.txt`, "copy");
    // A file made afterwards at the document's own path, claiming its id.
    writeFileSync(`${docs}/doc.txt`, "forged");
    await attributes.set(`${docs}/doc.txt`, "id", new TextEncoder().encode(id));
    await expectStale(records, ops, id, `${docs}/doc.txt`, "forged");
  },
);

// ── Stale ids within a session (#2621 review) ──────────────────────────

for (const births of [true, false])
  for (const reused of [false, true])
    for (const watched of [false, true])
      test(
        `a tracked file deleted and remade by another app is not written by its old id (${reused ? "reused" : "new"} inode, ${births ? "" : "no "}birth times, ${watched ? "after" : "before"} the watcher)`,
        async () => {
          const volume = fakeVolume(births);
          const fs1 = session(createMemoryRealFileRecords(), volume.ops);
          const path = `${home}/Documents/doc.txt`;
          const id = (await fs1.writeText(path, "mine 1")).id ?? "";
          await fs1.writeText(path, "mine 2");
          const inode = await volume.inodeOf(path);
          const heard = watched ? replacementHeard(fs1, path, id) : null;
          if (heard) await settle();
          volume.unlink(path);
          volume.reuse(reused ? inode : inode + 1_000_000);
          writeFileSync(path, "theirs, longer");
          if (heard) {
            expect(await heard.next).not.toBe(id);
            expect(heard.gone()).toBe(false);
          }
          const write = await failure(() => fs1.writeById(id, { type: "note", body: "stale" }));
          expect(write?.code).toBe("ENOENT");
          expect(await readFile(path, "utf8")).toBe("theirs, longer");
          expect(await fs1.statById(id)).toBeNull();
          expect((await fs1.stat(path))?.id).not.toBe(id);
          expect(await fs1.statById(id)).toBeNull();
        },
        WATCH_TIMEOUT,
      );

for (const watched of [false, true])
  test(
    `with no birth times, a held file tells a remade file of the same length and times from the document (${watched ? "after" : "before"} the watcher)`,
    async () => {
      const volume = fakeVolume(false);
      const fs1 = session(createMemoryRealFileRecords(), volume.ops);
      const docs = `${home}/Documents`;
      const id = (await fs1.writeText(`${docs}/doc.txt`, "mine")).id ?? "";
      await fs1.writeById(id, { type: "note", body: "mine 2" });
      // A rename and an edit in place keep the file: still held, still linked.
      renameSync(`${docs}/doc.txt`, `${docs}/renamed.txt`);
      expect(await fs1.pathFor(id)).toBe(`${docs}/renamed.txt`);
      writeFileSync(`${docs}/renamed.txt`, "edit 2");
      expect((await fs1.statById(id))?.body).toBe("edit 2");
      await fs1.writeById(id, { type: "note", body: "mine 3" });
      expect((await fs1.stat(`${docs}/renamed.txt`))?.id).toBe(id);
      const heard = watched ? replacementHeard(fs1, `${docs}/renamed.txt`, id) : null;
      if (heard) await settle();
      // Deleted, and an unrelated file of the same length given its inode
      // number and its modified time.
      const before = statSync(`${docs}/renamed.txt`);
      const inode = await volume.inodeOf(`${docs}/renamed.txt`);
      volume.unlink(`${docs}/renamed.txt`);
      volume.reuse(inode);
      writeFileSync(`${docs}/renamed.txt`, "THEM 3");
      utimesSync(`${docs}/renamed.txt`, before.atime, before.mtime);
      expect(await volume.inodeOf(`${docs}/renamed.txt`)).toBe(inode);
      if (heard) {
        expect(await heard.next).not.toBe(id);
        expect(heard.gone()).toBe(false);
      }
      expect((await failure(() => fs1.writeById(id, { type: "note", body: "stale" })))?.code).toBe(
        "ENOENT",
      );
      expect(await readFile(`${docs}/renamed.txt`, "utf8")).toBe("THEM 3");
      expect(await fs1.statById(id)).toBeNull();
      expect((await fs1.stat(`${docs}/renamed.txt`))?.id).not.toBe(id);
    },
    WATCH_TIMEOUT,
  );

test("with no birth times and no way to hold a file, ids name nothing once handed out", async () => {
  // The trade-off where the host gives no evidence at all: an editor's saves
  // by id fail (ENOENT), and the document must be opened again by its path.
  const ops: RealFileOperations = { ...fakeVolume(false).ops };
  delete ops.hold;
  const fs1 = session(createMemoryRealFileRecords(), ops);
  const path = `${home}/Documents/doc.txt`;
  const id = (await fs1.writeText(path, "mine")).id ?? "";
  expect((await failure(() => fs1.writeById(id, { type: "note", body: "two" })))?.code).toBe(
    "ENOENT",
  );
  await fs1.writeText(path, "by path");
  expect(await readFile(path, "utf8")).toBe("by path");
});

for (const births of [true, false])
  test(`a host that cannot find an inode finds a document only where it was, as itself (${births ? "" : "no "}birth times)`, async () => {
    // No `/.vol` for the volume: an id is followed only to the last place
    // it was seen, and only to the same file there.
    const volume = fakeVolume(births);
    const ops: RealFileOperations = { ...volume.ops, pathOfInode: () => Promise.resolve(null) };
    const fs1 = session(createMemoryRealFileRecords(), ops);
    const path = `${home}/Documents/doc.txt`;
    const id = (await fs1.writeText(path, "mine")).id ?? "";
    await fs1.writeById(id, { type: "note", body: "mine 2" });
    expect((await fs1.readById(id)).body).toBe("mine 2");
    const before = statSync(path);
    const inode = await volume.inodeOf(path);
    volume.unlink(path);
    volume.reuse(inode);
    writeFileSync(path, "THEM 2");
    utimesSync(path, before.atime, before.mtime);
    expect((await failure(() => fs1.writeById(id, { type: "note", body: "stale" })))?.code).toBe(
      "ENOENT",
    );
    expect(await readFile(path, "utf8")).toBe("THEM 2");
  });

/** Ops whose held files are counted: how many are open now, and at most. */
function countingHolds(ops: RealFileOperations) {
  const counts = { open: 0, most: 0, opened: 0 };
  const hold = ops.hold ? (path: string) => ops.hold?.(path) ?? Promise.resolve(null) : undefined;
  return {
    counts,
    ops: {
      ...ops,
      ...(hold
        ? {
            hold: async (path: string) => {
              const held = await hold(path);
              if (!held) return null;
              counts.opened += 1;
              counts.open += 1;
              counts.most = Math.max(counts.most, counts.open);
              let closed = false;
              return {
                stat: () => held.stat(),
                close: () => {
                  if (!closed) counts.open -= 1;
                  closed = true;
                  held.close();
                },
              };
            },
          }
        : {}),
    } satisfies RealFileOperations,
  };
}

test("with no birth times, listing a folder of 200 files opens none and leaves an open document's saves working", async () => {
  const { ops, counts } = countingHolds(fakeVolume(false).ops);
  const fs1 = session(createMemoryRealFileRecords(), ops);
  const docs = `${home}/Documents`;
  const id = (await fs1.writeText(`${docs}/doc.txt`, "mine")).id ?? "";
  await mkdir(`${docs}/Many`);
  for (let n = 0; n < 200; n++) writeFileSync(`${docs}/Many/${String(n)}.txt`, String(n));
  const opened = counts.opened;
  const listed = await fs1.list(`${docs}/Many`);
  expect(listed).toHaveLength(200);
  await fs1.list(docs);
  expect(counts.opened).toBe(opened);
  await fs1.writeById(id, { type: "note", body: "mine 2" });
  expect(await readFile(`${docs}/doc.txt`, "utf8")).toBe("mine 2");
  // An id a listing handed out names nothing by id; the file, stat'ed, gets
  // an id of its own that does.
  const listedId = listed.find((entry) => entry.name === "7.txt")?.id ?? "";
  expect(await fs1.statById(listedId)).toBeNull();
  const own = (await fs1.stat(`${docs}/Many/7.txt`))?.id ?? "";
  expect(own).not.toBe(listedId);
  expect((await fs1.statById(own))?.body).toBe("7");
});

test("with no birth times, files held are bounded, and an id let go is never held again", async () => {
  const { ops, counts } = countingHolds(fakeVolume(false).ops);
  const fs1 = session(createMemoryRealFileRecords(), ops);
  const docs = `${home}/Documents`;
  const id = (await fs1.writeText(`${docs}/doc.txt`, "mine")).id ?? "";
  await mkdir(`${docs}/Many`);
  for (let n = 0; n < 200; n++) writeFileSync(`${docs}/Many/${String(n)}.txt`, String(n));
  // Opened one at a time, however many stats are in flight.
  await Promise.all(
    Array.from({ length: 200 }, (_, n) => fs1.stat(`${docs}/Many/${String(n)}.txt`)),
  );
  expect(counts.most).toBeLessThanOrEqual(129);
  expect(counts.open).toBeLessThanOrEqual(128);
  // The document's id was let go: it names nothing, even though its file is
  // unchanged, and stays so — the file gets a new id when stat'ed.
  expect((await failure(() => fs1.writeById(id, { type: "note", body: "x" })))?.code).toBe(
    "ENOENT",
  );
  const again = (await fs1.stat(`${docs}/doc.txt`))?.id ?? "";
  expect(again).not.toBe(id);
  expect(await fs1.statById(id)).toBeNull();
  expect((await fs1.statById(again))?.body).toBe("mine");
});

test("an icon is a FileIcon, kept for files and new folders, with or without attributes", async () => {
  const records = createMemoryRealFileRecords();
  const docs = `${home}/Documents`;
  const icon = { base: "px-folder", inside: "px-mail" };
  for (const ops of [
    testOps(root, home),
    ...(yoreAttributes ? [withAttributeOps(yoreAttributes)] : []),
  ]) {
    const fs1 = session(records, ops);
    const name = ops.attributes ? "with" : "without";
    const folder = await fs1.mkdir(`${docs}/Mail ${name}`, { icon });
    expect(folder.icon).toEqual(icon);
    await fs1.writeText(`${docs}/${name}.txt`, "x");
    await fs1.patch(`${docs}/${name}.txt`, { icon: { base: "px-note" } });
    expect((await session(records, ops).stat(`${docs}/${name}.txt`))?.icon).toEqual({
      base: "px-note",
    });
    // Anything else is no icon: a glyph that is not one, or extra keys.
    await fs1.patch(`${docs}/${name}.txt`, {
      icon: { base: "px-note", target: "/Apps/X.app" } as never,
    });
    expect((await fs1.stat(`${docs}/${name}.txt`))?.icon).toEqual({ base: "px-note" });
  }
});

test("a host's own folder names are the folders, and the rest keep the usual ones", () => {
  const named = createRealFileSystem({
    ops: testOps(root, home),
    appDataRoot: appData,
    closed: { yore: [] },
    folders: { desktop: "/home/a/Schreibtisch", trash: "/home/a/.local/share/Trash/files" },
  });
  expect(named.folder("desktop")).toBe("/home/a/Schreibtisch");
  expect(named.folder("trash")).toBe("/home/a/.local/share/Trash/files");
  expect(named.folder("documents")).toBe(join(home, "Documents"));
});

test("restoring from the Trash keeps the file's id and reports the move", async () => {
  const trashed = join(home, "Trash-a.txt");
  const back = join(home, "Documents/a.txt");
  const withTrash = createRealFileSystem({
    ops: testOps(root, home),
    appDataRoot: appData,
    closed: { yore: [] },
    trash: {
      restore: (path) => {
        renameSync(path, back);
        return Promise.resolve(back);
      },
      empty: () => Promise.resolve(),
    },
  });
  writeFileSync(trashed, "x");
  const id = (await withTrash.stat(trashed))?.id;
  const seen: unknown[] = [];
  const watching = withTrash.watch(back, (event: unknown) => seen.push(event));
  expect(await withTrash.restoreFromTrash(trashed)).toBe(back);
  watching.cancel();
  expect((await withTrash.stat(back))?.id).toBe(id);
  expect(seen).toContainEqual(expect.objectContaining({ kind: "move", from: trashed, to: back }));
});

test("what is in another volume's trash is in the Trash folder's listing, and leaves it", async () => {
  const volume = join(root, "disk/.Trash-1000/files");
  mkdirSync(volume, { recursive: true });
  const forgotten: string[] = [];
  const withTrash = createRealFileSystem({
    ops: testOps(root, home),
    appDataRoot: appData,
    closed: { yore: [] },
    folders: { trash: join(home, "Trash/files") },
    trash: {
      restore: (path) => Promise.resolve(path),
      empty: () => Promise.resolve(),
      elsewhere: () => Promise.resolve([join(volume, "a.txt"), join(volume, "gone.txt")]),
      forget: (path) => {
        forgotten.push(path);
        return Promise.resolve();
      },
    },
  });
  const trash = withTrash.folder("trash");
  writeFileSync(join(volume, "a.txt"), "x");
  // The folder itself need not be there yet.
  const [item, ...more] = await withTrash.list(trash);
  expect([item?.path, more]).toEqual([join(volume, "a.txt"), []]);
  mkdirSync(trash, { recursive: true });
  writeFileSync(join(trash, "b.txt"), "y");
  expect((await withTrash.list(trash)).map(({ name }) => name)).toEqual(["a.txt", "b.txt"]);
  const seen: unknown[] = [];
  const watching = withTrash.watch(trash, (event: unknown) => seen.push(event));
  await withTrash.remove(join(volume, "a.txt"));
  expect(seen).toEqual([{ path: trash }]);
  await withTrash.remove(join(trash, "b.txt"));
  watching.cancel();
  expect(forgotten).toEqual([join(volume, "a.txt"), join(trash, "b.txt")]);
  // A file that is in no trash has no record in one.
  writeFileSync(join(home, "c.txt"), "z");
  await withTrash.remove(join(home, "c.txt"));
  expect(forgotten).toHaveLength(2);
});

test("a host that cannot restore or empty the Trash says so", async () => {
  expect((await failure(() => fs.restoreFromTrash(join(home, "x"))))?.message).toContain(
    "isn't available",
  );
  expect((await failure(() => fs.emptyTrash()))?.message).toContain("isn't available");
});

test("telling a file's type reads its first bytes, not the file", async () => {
  await mkdir(home, { recursive: true });
  const path = join(home, "disk.img");
  await fs.write(path, { type: "file", body: "header and the rest" });
  const whole: string[] = [];
  const base = testOps(root, home);
  const files = createRealFileSystem({
    ops: {
      ...base,
      read: (each) => {
        whole.push(each);
        return base.read(each);
      },
    },
    appDataRoot: appData,
    closed: { yore: [] },
  });
  const source = await files.openReadSource(path);
  if (source instanceof Blob) throw new Error("the whole file was read");
  expect(source.size).toBe(19);
  expect(new TextDecoder().decode(await source.read(0, 6))).toBe("header");
  await source.close();
  expect(whole).toEqual([]);
});

test("a folder of devices can be looked at", async () => {
  const entry = await fs.stat("/dev/zero");
  expect(entry?.type).toBe("file");
  expect(entry?.body).toBeUndefined();
});

test("an alias is a symbolic link, listed as what it leads to", async () => {
  const docs = join(home, "Documents");
  const link = join(home, "Papers");
  await fs.writeText(join(docs, "a.txt"), "a");
  const made = await fs.mkAlias(link, docs, { icon: { base: "px-star" }, ordinal: 3 });
  expect(made).toMatchObject({ type: "folder", name: "Papers", linkTarget: docs });
  expect(await realpath(link)).toBe(docs);
  await fs.patch(link, { x: 10, y: 20 });
  // What is kept of the link is the link's own.
  expect(await fs.stat(link)).toMatchObject({ x: 10, ordinal: 3, icon: { base: "px-star" } });
  expect((await fs.stat(docs))?.x).toBeUndefined();
  expect((await fs.resolveAlias(link))?.path).toBe(docs);
  expect((await failure(() => fs.mkAlias(link, docs)))?.code).toBe("EEXIST");
  expect((await failure(() => fs.mkAlias(`${home}/none`, `${home}/gone`)))?.code).toBe("ENOENT");
  await fs.move(link, join(home, "Files"));
  expect((await fs.stat(join(home, "Files")))?.x).toBe(10);
});

test("what becomes of a link is not told of what it leads to", async () => {
  for (const kind of ["file", "folder"])
    for (const first of ["item", "link"]) {
      const base = join(home, `${kind} ${first}`);
      const target = join(base, "target");
      const at = (name: string) => join(base, name);
      await mkdir(base);
      if (kind === "file") writeFileSync(target, "a");
      else await mkdir(target);
      let report: (path: string) => void = () => {};
      const files = createRealFileSystem({
        ops: {
          ...testOps(root, home),
          // (Not every host can say where a folder is.)
          pathOfInode: () => Promise.resolve(null),
          watch: (_path, changed) => {
            report = changed;
            return () => {};
          },
        },
        appDataRoot: appData,
        closed: { yore: [] },
      });
      const events: { path?: string; kind?: string; id?: string }[] = [];
      const heard = Promise.withResolvers<null>();
      const watched = files.watch(base, (event) => {
        events.push(event as { path?: string; kind?: string; id?: string });
        if (event.path === at("last")) heard.resolve(null);
      });
      listening.add(() => {
        watched.cancel();
      });
      if (first === "item") await files.stat(target);
      const id = (await files.mkAlias(at("link"), target)).id ?? "";
      await files.move(at("link"), at("renamed"));
      await files.copy(at("renamed"), at(".copying"));
      await files.move(at(".copying"), at("copy"));
      for (const name of ["link", "renamed", ".copying", "copy"]) report(at(name));
      // Another program renames one, and then what they lead to is changed.
      renameSync(at("copy"), at("other"));
      report(at("copy"));
      report(at("other"));
      if (kind === "file") writeFileSync(target, "changed");
      report(target);
      writeFileSync(at("last"), "");
      report(at("last"));
      await heard.promise;
      // It hears of its own change alone, and once: where it is, or at the link
      // while only that is known.
      const changed = { path: first === "item" ? target : at("renamed"), id };
      expect(events.filter((event) => event.id === id)).toEqual(kind === "file" ? [changed] : []);
      if (kind === "file") expect(events.map(({ path }) => path)).toContain(target);
      expect(await files.pathFor(id)).toBe(target);
    }
});

/** Files whose host cannot say where a folder is, and reports only what the test
 *  does. `told(path)` is everything heard until the host's word of `path`. */
async function unfoundFolders(base: string) {
  let report: (path: string) => void = () => {};
  const files = createRealFileSystem({
    ops: {
      ...testOps(root, home),
      pathOfInode: () => Promise.resolve(null),
      watch: (_path, changed) => {
        report = changed;
        return () => {};
      },
    },
    appDataRoot: appData,
    closed: { yore: [] },
  });
  await mkdir(base);
  let events: { path?: string; kind?: string; id?: string; to?: string }[] = [];
  let done = Promise.withResolvers<null>();
  const last = join(base, "last");
  const watched = files.watch(base, (event) => {
    events.push(event as (typeof events)[number]);
    if (event.path === last) done.resolve(null);
  });
  listening.add(() => {
    watched.cancel();
  });
  const told = async (...paths: string[]) => {
    events = [];
    done = Promise.withResolvers<null>();
    writeFileSync(last, "");
    for (const path of [...paths, last]) report(path);
    await done.promise;
    return events;
  };
  return { files, told };
}

test("a folder that another program renames is the same one where the host cannot find it", async () => {
  for (const way of ["itself", "a link"]) {
    const base = join(home, `renamed by ${way}`);
    const { files, told } = await unfoundFolders(base);
    const at = (name: string) => join(base, name);
    await mkdir(at("folder"));
    const seenAt = way === "itself" ? at("folder") : at("link");
    if (way === "a link") await symlink(at("folder"), seenAt);
    const { id = "" } = (await files.stat(seenAt)) ?? {};
    renameSync(at("folder"), at("other"));
    const events = await told(seenAt, at("other"));
    expect(events).toContainEqual(
      expect.objectContaining({ kind: "move", id, to: at("other") }) as object,
    );
    expect(events.filter(({ kind }) => kind === "remove")).toEqual([]);
    expect(await files.pathFor(id)).toBe(at("other"));
    // In another folder nobody finds it, until somebody comes by it there.
    await mkdir(at("deep"));
    renameSync(at("other"), join(at("deep"), "other"));
    expect(await told(at("other"))).toContainEqual({ path: at("other"), kind: "remove", id });
    expect(await files.pathFor(id)).toBeNull();
    expect((await files.stat(join(at("deep"), "other")))?.id).toBe(id);
    expect(await files.pathFor(id)).toBe(join(at("deep"), "other"));
  }
});

test("a copy of a link does not hide what another program did to its target just before", async () => {
  const base = join(home, "copied link");
  const { files, told } = await unfoundFolders(base);
  const target = join(base, "target");
  writeFileSync(target, "a");
  await symlink(target, join(base, "link"));
  const { id } = (await files.stat(target)) ?? {};
  writeFileSync(target, "changed");
  await files.copy(join(base, "link"), join(base, "copy"));
  expect((await told(target)).filter((event) => event.id === id)).toEqual([{ path: target, id }]);
});

test("restoring a link from the Trash does not move what it leads to", async () => {
  const target = join(home, "Documents/a.txt");
  const [trashed, back] = [join(home, "Trash-link"), join(home, "link")];
  const files = createRealFileSystem({
    ops: { ...testOps(root, home), pathOfInode: () => Promise.resolve(null) },
    appDataRoot: appData,
    closed: { yore: [] },
    trash: {
      restore: (path) => {
        renameSync(path, back);
        return Promise.resolve(back);
      },
      empty: () => Promise.resolve(),
    },
  });
  writeFileSync(target, "a");
  await symlink(target, trashed);
  const id = (await files.stat(target))?.id ?? "";
  const events: { path?: string; kind?: string }[] = [];
  const watched = files.watch(home, (event) => {
    events.push(event as { path?: string; kind?: string });
  });
  expect(await files.restoreFromTrash(trashed)).toBe(back);
  watched.cancel();
  expect(events).toContainEqual({ path: trashed, kind: "remove" });
  expect(events).toContainEqual({ path: back });
  expect(events.some(({ kind }) => kind === "move")).toBe(false);
  expect(await files.pathFor(id)).toBe(target);
});

test("deleting or copying a folder never goes through the links in it", async () => {
  const docs = join(home, "Documents");
  await fs.writeText(join(docs, "keep.txt"), "keep");
  const folder = join(home, "Folder");
  await fs.mkdir(folder);
  await fs.mkAlias(join(folder, "docs"), docs);
  await fs.mkAlias(join(folder, "round"), folder);
  const id = (await fs.stat(join(docs, "keep.txt")))?.id ?? "";
  await fs.mkAlias(join(folder, "keep"), join(docs, "keep.txt"));
  await fs.copy(folder, join(home, "Copy"));
  expect((await fs.stat(join(home, "Copy/docs")))?.linkTarget).toBe(docs);
  await fs.remove(join(folder, "keep"));
  await fs.remove(folder);
  await fs.remove(join(home, "Copy"));
  // The document its link led to is still known by its id.
  expect(await fs.pathFor(id)).toBe(join(docs, "keep.txt"));
  expect(await readdir(docs)).toEqual(["keep.txt"]);
});

test("a large file is opened as a Blob where the host can, a small one is read", async () => {
  const opened: string[] = [];
  const base = testOps(root, root);
  const ops: RealFileOperations = {
    ...base,
    async stat(path) {
      const info = await base.stat(path);
      return info && path.endsWith("large.iso") ? { ...info, size: 64 * 1024 * 1024 } : info;
    },
    openBlob(path, type) {
      opened.push(path);
      return Promise.resolve(new Blob(["opened"], { type }));
    },
  };
  const files = createRealFileSystem({
    closed: { yore: [] },
    ops,
    appDataRoot: join(root, "support"),
  });
  writeFileSync(join(root, "small.iso"), "read");
  writeFileSync(join(root, "large.iso"), "read");
  expect(await (await files.readBlob(join(root, "small.iso"))).text()).toBe("read");
  expect(await (await files.readBlob(join(root, "large.iso"))).text()).toBe("opened");
  expect(opened).toEqual([join(root, "large.iso")]);
});

test("a download is refused only when it does not fit, or nobody can say", async () => {
  const space = (free?: () => Promise<number>) => {
    const ops = testOps(root, root);
    Reflect.deleteProperty(ops, "space");
    const all = async () => ({ free: (await free?.()) ?? 0, total: 100 * 1024 ** 3 });
    return createRealFileSystem({
      closed: { yore: [] },
      ops: free ? { ...ops, space: all } : ops,
      appDataRoot: join(root, "support"),
    });
  };
  const GB = 1024 ** 3;
  const free = space(() => Promise.resolve(2 * GB));
  expect(await free.storageQuotaShortfall(GB)).toBe(null);
  expect(await free.storageQuotaShortfall(2 * GB)).toContain("2.0 GB needed, 1.8 GB free");
  expect(await space().storageQuotaShortfall(0)).toBe(null);
  expect(await space().storageQuotaShortfall(1)).toContain("did not start");
  const failing = space(() => Promise.reject(new Error("gone")));
  const logged = spyOn(console, "error").mockImplementation(() => {});
  expect(await failing.storageQuotaShortfall(1)).toContain("Try again");
  logged.mockRestore();
});

test.skipIf(process.platform !== "linux")(
  "a large file's address reads it for as long as it is given out",
  async () => {
    const blobs = createFileBlobs({ idleMs: 100 });
    const files = createRealFileSystem({
      closed: { yore: [] },
      ops: { ...testOps(root, home), openBlob: blobs.open },
      appDataRoot: appData,
    });
    const path = join(home, "long.wav");
    await files.writeText(path, "RIFF");
    truncateSync(path, 65 * 1024 * 1024);
    const heard = async () => {
      const response = await fetch(await files.readURL(path));
      return (await response.arrayBuffer()).byteLength;
    };
    expect(await heard()).toBe(65 * 1024 * 1024);
    await Bun.sleep(1000);
    expect(await heard()).toBe(65 * 1024 * 1024);
    // With the file its address goes, and what it held.
    await files.remove(path);
    for (const end = Date.now() + 5000; blobs.held() && Date.now() < end; ) await Bun.sleep(50);
    expect(blobs.held()).toBe(0);
  },
  20_000,
);

test("a folder is known again after a restart, at home by its inode and birth alone", async () => {
  const path = join(home, "Documents");
  /** The file system after a start that gave the disks other numbers; the
   *  folder is on one of its own where `apart`. */
  const files = (device: number, apart = false) => {
    const ops = testOps(root, home);
    const stat: RealFileOperations["stat"] = async (at) => {
      const found = await ops.stat(at);
      return found && { ...found, device: apart && at === path ? device + 1 : device };
    };
    return createRealFileSystem({
      closed: { yore: [] },
      ops: { ...ops, stat },
      appDataRoot: appData,
    });
  };
  const known = await files(7).lastingId(path);
  expect(await files(9).lastingId(path)).toBe(known);
  // Another disk may be a copy, with the same numbers in it.
  expect(await files(7, true).lastingId(path)).not.toBe(known);
  await rm(path, { recursive: true });
  expect(await files(7).lastingId(path)).toBeNull();
  await mkdir(path);
  expect(await files(7).lastingId(path)).not.toBe(known);
});

/** The home folder with some items that do not answer (`sleeping-files`). */
function sleepingHome() {
  const files = sleepingFiles(testOps(root, home));
  // (What the disk itself tells of would come in between.)
  const ops = { ...files.ops, watch: () => () => {} };
  const fs = createRealFileSystem({ ops, appDataRoot: appData, closed: { yore: [] } });
  const changed: string[] = [];
  const watched = fs.watch(home, ({ path }) => void changed.push(String(path)));
  listening.add(() => {
    watched.cancel();
  });
  const told = async (path: string) => {
    for (let turn = 0; turn < 100 && !changed.includes(path); turn++) await Bun.sleep(10);
    expect(changed).toContain(path);
    changed.length = 0;
  };
  return { ...files, fs, told, changed };
}

test("an item that does not answer holds up no view of its folder", async () => {
  const dead = join(home, "dead");
  await mkdir(dead);
  writeFileSync(join(home, "notes.txt"), "x");
  const { fs, told, ...files } = sleepingHome();
  const shown = async () =>
    (await fs.list(home, { late: true })).map(({ name, type, isLate }) => [
      name,
      type,
      isLate ?? false,
    ]);
  const id = (await fs.stat(dead))?.id;
  files.sleep(dead);
  const now = [
    ["dead", "folder", true],
    ["Documents", "folder", false],
    ["notes.txt", "file", false],
  ];
  const before = files.asked(dead);
  expect(await shown()).toEqual(now);
  // It is the one it was, and is asked no more while it owes its answer.
  expect(await shown()).toEqual(now);
  expect((await fs.list(home, { late: true }))[0]?.id).toBe(id);
  expect(files.asked(dead)).toBe(before + 1);
  files.wake(dead);
  await told(dead);
  expect(await shown()).toEqual(now.map(([name, type]) => [name, type, false]));
});

test("what does not answer is given to nobody but a view: the others wait for it", async () => {
  const docs = join(home, "Documents");
  const link = join(docs, "far");
  await mkdir(join(home, "elsewhere"));
  await symlink("../elsewhere", link);
  const { fs, ...files } = sleepingHome();
  files.sleep(link);
  // A view has it as the link it is, though nothing is known of what it leads to.
  const [seen] = await fs.list(docs, { late: true });
  expect(seen).toMatchObject({ name: "far", isLate: true, linkTarget: join(home, "elsewhere") });
  const listing = fs.list(docs);
  expect(await isWaiting(listing)).toBe(true);
  files.wake(link);
  const [entry] = await listing;
  expect(entry).toMatchObject({ type: "folder", linkTarget: join(home, "elsewhere") });
  expect(entry).not.toHaveProperty("isLate");
});

test("an item that cannot be looked at is not left out of a listing", async () => {
  const docs = join(home, "Documents");
  await mkdir(join(docs, "sub"));
  writeFileSync(join(docs, "a.txt"), "a");
  const { fs, ...files } = sleepingHome();
  files.break(join(docs, "sub"));
  // A folder is known to be one. What is in it is another question.
  expect((await fs.list(docs)).map(({ name, type }) => [name, type])).toEqual([
    ["a.txt", "file"],
    ["sub", "folder"],
  ]);
  expect((await failure(() => fs.list(join(docs, "sub"))))?.code).toBe("EIO");
  files.break(join(docs, "a.txt"));
  const failed = await failure(() => fs.list(docs));
  expect(failed?.code).toBe("EIO");
  expect(failed?.message).toContain(join(docs, "a.txt"));
  // A view shows the rest, and that it is there.
  expect((await fs.list(docs, { late: true })).map(({ name }) => name)).toEqual(["a.txt", "sub"]);
});

test("a view has what a late item became, and lists no more once it says the same", async () => {
  const docs = join(home, "Documents");
  const path = join(docs, "a.txt");
  writeFileSync(path, "a");
  const { fs, told, changed, ...files } = sleepingHome();
  const size = async () => (await fs.list(docs, { late: true }))[0]?.size;
  files.sleep(path);
  expect(await size()).toBeUndefined();
  files.wake(path);
  await told(path);
  // It is late again: what it said is shown, and nothing is told for the same.
  files.sleep(path);
  expect(await size()).toBe(1);
  files.wake(path);
  await Bun.sleep(500);
  expect(changed).toEqual([]);
  // It changed: what it said before holds no more.
  files.sleep(path);
  await size();
  writeFileSync(path, "abc");
  fs.invalidate(path);
  changed.length = 0;
  expect(await size()).toBeUndefined();
  files.wake(path);
  await told(path);
  expect(await size()).toBe(3);
});

test("a link that cannot be followed is listed as a link, for everyone", async () => {
  const docs = join(home, "Documents");
  writeFileSync(join(docs, "a.txt"), "a");
  await mkdir(join(home, "elsewhere"));
  await symlink("../elsewhere", join(docs, "far"));
  const { fs, ...files } = sleepingHome();
  files.cut(join(docs, "far"));
  const links = await brokenLinks(docs, home);
  try {
    const targets = {
      "a.txt": undefined,
      far: join(home, "elsewhere"),
      nowhere: join(docs, "not there"),
      round: join(docs, "round"),
      "shut.txt": join(home, "closed/key"),
    };
    for (const how of [{}, { late: true }]) {
      const listed = await fs.list(docs, how);
      expect(listed.some((entry) => "isLate" in entry)).toBe(false);
      expect(Object.fromEntries(listed.map((each) => [each.name, each.linkTarget]))).toEqual(
        targets,
      );
    }
    // Its text is not to be had, and it is there all the same.
    const shut = await fs.stat(join(docs, "shut.txt"));
    expect(shut).toMatchObject({ type: "file", linkTarget: targets["shut.txt"] });
    expect(shut).not.toHaveProperty("body");
    expect((await failure(() => fs.read(join(docs, "nowhere"))))?.code).toBe("ENOENT");
    expect(await fs.resolveAlias(join(docs, "nowhere"))).toBeNull();
    // It can be deleted, and a name that is not there is still nothing.
    await fs.remove(join(docs, "round"));
    expect(await fs.stat(join(docs, "round"))).toBeNull();
    // What is saved through one is a file of its own.
    const saved = await fs.writeText(join(docs, "nowhere"), "new");
    expect(await readFile(join(docs, "not there"), "utf8")).toBe("new");
    expect(saved).toMatchObject({ linkTarget: targets.nowhere, size: 3 });
  } finally {
    await links.open();
  }
});

test("a link that leads nowhere is read, saved and made a folder by its own rules", async () => {
  const docs = join(home, "links");
  await mkdir(docs);
  await symlink("nothing.txt", join(docs, "gone.txt"));
  await symlink("nothing.png", join(docs, "gone.png"));
  await symlink("../made/later", join(docs, "Music"));
  const ids = new Map((await fs.list(docs)).map((entry) => [entry.name, String(entry.id)]));
  const idOf = (name: string) => ids.get(name) ?? "";
  for (const name of ["gone.txt", "gone.png"]) {
    expect(await fs.statById(idOf(name))).toMatchObject({ name });
    expect((await failure(() => fs.read(join(docs, name))))?.code).toBe("ENOENT");
    expect((await failure(() => fs.readById(idOf(name))))?.code).toBe("ENOENT");
  }
  // A save goes through it, by its id as by its path, and it keeps that id.
  const saved = await fs.writeById(idOf("gone.txt"), { type: "note", body: "new" });
  expect(saved.id).toBe(idOf("gone.txt"));
  expect(await readFile(join(docs, "nothing.txt"), "utf8")).toBe("new");
  // (The id is the file's from now on, which has two names.)
  expect(await fs.readById(idOf("gone.txt"))).toMatchObject({ body: "new" });
  // The folder a link leads to is made where it leads.
  expect(await fs.mkdir(join(docs, "Music"))).toMatchObject({ type: "folder", name: "Music" });
  expect(await readdir(join(home, "made"))).toEqual(["later"]);
});
