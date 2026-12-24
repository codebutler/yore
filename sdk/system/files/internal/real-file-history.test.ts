// The versions of real files, on a real disk and over the store the desktop
// has: what is kept, whose it is, what another program does to it, and that a
// save is a save whatever becomes of its history.

import { Database } from "bun:sqlite";
import { afterAll, afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { randomBytes } from "node:crypto";
import {
  appendFile,
  chmod,
  copyFile,
  link,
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
  truncate,
  utimes,
  writeFile,
} from "node:fs/promises";
import { truncateSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { RealFileClones } from "../../../platform/real-file-clones.ts";
import { realFileClones } from "../../../platform/native/real-file-clones.ts";
import { bunFileSpace, bunFileUnlock } from "../../../platform/native/real-file-space.ts";
import { bunRealFileAttributes } from "../../../platform/native/real-file-attributes.ts";
import { linuxInodePath } from "../../../platform/native/linux/inode-path.ts";
import { bunRealFileOperations, openHeld } from "../../../platform/native/real-files.ts";
import { createWorkContext } from "../../../platform/native/work-context.ts";
import { bindCallingContext } from "../../program/internal/calling.ts";
import { encodeStream } from "./chunk-codec.ts";
import { bunSqliteFileHost } from "./backends/bun-sqlite-host.ts";
import { createSqliteVersionStore } from "./backends/sqlite-versions.ts";
import { createRealFileVersions, leastFree } from "./real-file-history.ts";
import { createSqliteRealFileRecords } from "./real-file-records.ts";
import { createRealFileSystem } from "./real-file-system.ts";
import { Window } from "../../../gui/internal/widgets/window.ts";
import { answered, type AskedSave } from "./answered-save.ts";
import { rewordById } from "./reword.ts";
import { clearAllHistory, clearFileHistory, historyUsage, restoreGoneFile } from "../history.ts";
import { bindFileSystem, type FileSystemHost } from "./files-binding.ts";
import {
  bindRealFileVersions,
  bringVersion,
  earlierVersions,
  takeOverVersions,
  versionsNotice,
} from "./real-file-versions.ts";
import type { RealFileVersionStore } from "./version-store.ts";

const HOUR = 60 * 60 * 1000;

let root = "";
let docs = "";
let fs: FileSystemHost;
let stop: () => Promise<void>;
/** Says that the disk reported a change of `name` in the watched folder. */
let heard: (name: string) => void = () => {};

interface Program {
  readonly app?: string;
  readonly cap?: number;
  readonly store?: RealFileVersionStore;
  /** What clones large files; without it none can be. */
  readonly clones?: RealFileClones;
  /** Free bytes of a disk of 100 GB. */
  readonly free?: number;
  /** The kernel finds only the files the program holds open (Linux). */
  readonly held?: boolean;
  readonly foreign?: (path: string) => boolean;
  /** Whether the volume says when a file was made. */
  readonly born?: boolean;
  /** When the look after all files begins, and how long it reads. */
  readonly sweep?: { readonly afterMs?: number; readonly lookMs?: number };
}

const GB = 1024 ** 3;
const DATABASE = () => join(root, "history/versions.sqlite3");
const onLinux = process.platform === "linux";
/** What the programs told the user. */
let told: string[] = [];

/** Where an inode is, by looking at every file there is. */
async function findInode(device: number, inode: number): Promise<string | null> {
  for (const name of await readdir(root, { recursive: true })) {
    const path = join(root, name);
    const info = await stat(path).catch(() => null);
    if (info?.dev === device && info.ino === inode) return path;
  }
  return null;
}

/** When the disk says the files with these inodes were made. */
const made = new Map<number, number>();

/** The folders the program listed. */
const listed: string[] = [];

/** What the program read of files, by path. */
const reads = new Map<string, { starts: number; wholes: number }>();
/** That the look after all files is done. */
let swept: Promise<unknown> = Promise.resolve();

/** The inodes the program opened to hold them. */
const opened = new Set<number>();

/** Where a file it holds is, as Linux says (elsewhere: as it would). */
const findHeld = onLinux
  ? linuxInodePath
  : (device: number, inode: number) =>
      opened.has(inode) ? findInode(device, inode) : Promise.resolve(null);

/** A Yore program begins, over the files and stores of every other. */
function start({
  app = "text",
  cap,
  store,
  clones,
  free = 50 * GB,
  held = onLinux,
  foreign,
  born = true,
  sweep,
}: Program = {}): void {
  const sweeping = Promise.withResolvers<undefined>();
  swept = sweeping.promise;
  const records = createSqliteRealFileRecords(join(root, "files.sqlite3"), bunSqliteFileHost);
  const release = bindRealFileVersions(
    createRealFileVersions({
      store: store ?? createSqliteVersionStore(DATABASE(), bunSqliteFileHost, clones),
      ...(clones ? { clones } : {}),
      source: app,
      ...(cap === undefined ? {} : { cap }),
      ...(foreign ? { foreign } : {}),
      tell: (message) => told.push(message),
      sweep: {
        ...sweep,
        done: () => {
          sweeping.resolve(undefined);
        },
      },
    }),
  );
  const count = (path: string, what: "starts" | "wholes") => {
    const of = reads.get(path) ?? { starts: 0, wholes: 0 };
    of[what]++;
    reads.set(path, of);
  };
  opened.clear();
  const operations = bunRealFileOperations(held ? findHeld : findInode, {
    attributes: bunRealFileAttributes(),
    ...(held ? { inodePathNeedsHold: true } : {}),
    openHeld: async (path) => {
      opened.add((await stat(path)).ino);
      return openHeld(path);
    },
    watchPath: (_path, _options, listener) => {
      heard = (name) => {
        listener("change", name);
      };
      return { close() {}, on() {} };
    },
  });
  fs = createRealFileSystem({
    closed: { yore: [] },
    ops: {
      ...operations,
      stat: async (path) => {
        const found = await operations.stat(path);
        const at = found && made.get(found.inode);
        if (at) return { ...found, createdAt: at };
        if (!found || born) return found;
        const { createdAt: _none, ...rest } = found;
        return rest;
      },
      names: (path) => {
        listed.push(path);
        return operations.names(path);
      },
      list: (path) => {
        listed.push(path);
        return operations.list(path);
      },
      read: (path) => {
        count(path, "wholes");
        return operations.read(path);
      },
      readAt: (path, at, length) => {
        count(path, "starts");
        return operations.readAt(path, at, length);
      },
      homeDirectory: () => root,
      space: () => Promise.resolve({ free, total: 100 * GB }),
    },
    appDataRoot: join(root, "data"),
    records,
    folders: { trash: join(root, "Trash") },
    trash: {
      restore: () => Promise.reject(new Error("not here")),
      elsewhere: () => Promise.resolve([join(root, "Volume/Trash/b.txt")]),
      empty: async () => {
        await rm(join(root, "Trash"), { recursive: true, force: true });
        await rm(join(root, "Volume"), { recursive: true, force: true });
      },
    },
  });
  const unbind = bindFileSystem(fs);
  stop = async () => {
    unbind();
    await release();
    records.close();
  };
}

async function restart(program?: Program): Promise<void> {
  await stop();
  start(program);
}

// The tests are the desktop's own work.
afterAll(bindCallingContext(createWorkContext()));
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "yore-history-")));
  docs = join(root, "Documents");
  await mkdir(docs);
  told = [];
  made.clear();
  start();
});
afterEach(async () => {
  setSystemTime();
  await stop();
  await rm(root, { recursive: true, force: true });
});

const idOf = async (path: string) => (await fs.stat(path))?.id ?? "";

/** The code of the error `asked` fails with. */
const refusal = (asked: Promise<unknown>) =>
  asked.then(
    () => null,
    (error: unknown) => (error as { code?: unknown }).code,
  );

/** The texts of a file's versions, the newest first. */
async function kept(path: string): Promise<string[]> {
  const id = await idOf(path);
  const texts: string[] = [];
  for (const { vid } of await fs.listVersionsById(id)) {
    const snapshot = (await fs.readVersionById(id, vid))?.snapshot;
    texts.push(typeof snapshot?.body === "string" ? snapshot.body : "(no text)");
  }
  return texts;
}

test("a file as it was before Yore first saved it is a version", async () => {
  const path = join(docs, "a.txt");
  await writeFile(path, "from elsewhere");
  await fs.writeText(path, "mine");
  expect(await kept(path)).toEqual(["from elsewhere"]);
  expect(await readFile(path, "utf8")).toBe("mine");
});

test("saves one after another are one burst; an hour apart they are not", async () => {
  const path = join(docs, "a.txt");
  const begun = Date.now();
  await fs.writeText(path, "1");
  await fs.writeText(path, "2");
  await fs.writeText(path, "3");
  expect(await kept(path)).toEqual([]);
  setSystemTime(begun + HOUR);
  await fs.writeText(path, "4");
  expect(await kept(path)).toEqual(["3"]);
  // The same again is no change.
  setSystemTime(begun + 2 * HOUR);
  await fs.writeText(path, "4");
  expect(await kept(path)).toEqual(["3"]);
});

test("a session keeps the file as it found it and as it left it, and a rename keeps both", async () => {
  const path = join(docs, "a.txt");
  await fs.writeText(path, "before");
  const session = await fs.beginSession(path, { app: "page" });
  await fs.writeById(session.fileId, { type: "note", body: "after" }, { session: session.id });
  await session.end();
  const moved = join(docs, "b.txt");
  await fs.rename(path, moved);
  await restart();
  expect(await idOf(moved)).toBe(session.fileId);
  expect(await kept(moved)).toEqual(["after", "before"]);
  const sessions = await fs.listSessionsById(session.fileId);
  const row = sessions.find(({ app }) => app === "page");
  const versions = await fs.listVersionsById(session.fileId);
  expect(row).toMatchObject({ writes: 1, endReason: "close" });
  expect([row?.closeVid, row?.openVid]).toEqual(versions.map(({ vid }) => vid));
});

test("a version put back is a save, and can be undone", async () => {
  const path = join(docs, "a.txt");
  await writeFile(path, "old");
  await fs.writeText(path, "new");
  const id = await idOf(path);
  const [old] = await fs.listVersionsById(id);
  await fs.restoreVersionById(id, old?.vid ?? 0);
  expect(await readFile(path, "utf8")).toBe("old");
  expect(await idOf(path)).toBe(id);
  expect(await kept(path)).toEqual(["new", "old"]);
});

test("a file that is only put in another form keeps no version of the old one", async () => {
  const path = join(docs, "a.txt");
  await writeFile(path, "plain");
  const file = await fs.stat(path);
  const id = await idOf(path);
  const read = { modifiedAt: Number(file?.modifiedAt), size: file?.size };
  await rewordById(id, { type: "note", body: "sealed" }, read);
  expect(await readFile(path, "utf8")).toBe("sealed");
  expect(await idOf(path)).toBe(id);
  await fs.writeText(path, "changed");
  expect(await kept(path)).not.toContain("plain");
  // Not over what the writer has not read.
  const refused = await rewordById(id, { type: "note", body: "old" }, read).then(
    () => null,
    (error: unknown) => (error as { code?: unknown }).code,
  );
  expect(refused).toBe("ECHANGED");
  expect(await readFile(path, "utf8")).toBe("changed");
});

/** A window that shows the file at `path`, as it is on the disk. */
async function showing(path: string) {
  const win = new Window({ frame: { name: path } });
  const id = await idOf(path);
  const session = await fs.beginSessionById(id, { app: "text", window: win });
  let base = await fs.statById(id);
  const save = async (body: string, answer?: AskedSave) => {
    const options = { window: win, ...(base ? { base } : {}) };
    base = await fs.writeById(
      id,
      { type: "note", body },
      answer ? answered(options, answer) : options,
    );
  };
  return { id, save, close: () => session.end() };
}

test("a window's save over another program's change is kept, and waits for an answer", async () => {
  const path = join(docs, "a.txt");
  await fs.writeText(path, "start");
  const { save, close } = await showing(path);
  await save("mine 1");
  await writeFile(path, "theirs 1");
  expect(await refusal(save("mine 2"))).toBe("ECHANGED");
  await save("mine 3", "open");
  expect(await readFile(path, "utf8")).toBe("theirs 1");
  expect(await kept(path)).toContain("mine 3");
  expect(await kept(path)).not.toContain("mine 2");

  await save("mine 4", "theirs");
  expect(await readFile(path, "utf8")).toBe("theirs 1");
  const versions = await kept(path);
  expect(versions).toContain("mine 4");
  expect(versions).not.toContain("mine 3");
  await save("both");

  await writeFile(path, "theirs, once more");
  expect(await refusal(save("wanted"))).toBe("ECHANGED");
  await save("wanted", "mine");
  expect(await readFile(path, "utf8")).toBe("wanted");
  expect(await kept(path)).toContain("theirs, once more");
  expect(await readdir(docs)).toEqual(["a.txt"]);
  await close();
});

test("another window's save of the same file is no other program's change", async () => {
  const path = join(docs, "a.txt");
  await fs.writeText(path, "start");
  const first = await showing(path);
  const second = await showing(path);
  await first.save("from the first");
  await second.save("from the second one");
  await first.save("from the first again");
  expect(await readFile(path, "utf8")).toBe("from the first again");
  await first.close();
  await second.close();
});

test("a program's late save is refused over what the user saved in a window", async () => {
  const path = join(docs, "a.txt");
  await fs.writeText(path, "start");
  const window = await showing(path);
  const base = await fs.readById(window.id);
  await window.save("from the window");
  expect(await refusal(fs.patchById(window.id, { body: "too late" }, { base }))).toBe("ECHANGED");
  expect(await readFile(path, "utf8")).toBe("from the window");
  expect(await readdir(docs)).toEqual(["a.txt"]);
  await window.close();
});

test("a window that has not seen what another program wrote asks, whatever another window did", async () => {
  const path = join(docs, "a.txt");
  await fs.writeText(path, "start");
  const [first, second] = [await showing(path), await showing(path)];
  await first.save("from the first");
  await writeFile(path, "theirs");
  await first.close();
  // This one has read it, and goes on with it.
  const third = await showing(path);
  await third.save("theirs, and more");
  expect(await refusal(second.save("without theirs"))).toBe("ECHANGED");
  await second.save("without theirs", "mine");
  await second.save("without theirs, still");
  expect(await readFile(path, "utf8")).toBe("without theirs, still");
  expect(await kept(path)).toEqual<unknown>(expect.arrayContaining(["theirs", "theirs, and more"]));

  // The same where theirs looks as the file did.
  const fourth = await showing(path);
  await disguise(path, "without them, really.");
  await fs.readById(fourth.id);
  const fifth = await showing(path);
  await fifth.save("theirs again, and more");
  expect(await refusal(fourth.save("unseen"))).toBe("ECHANGED");
  for (const { close } of [second, third, fourth, fifth]) await close();
});

test("where no version can be kept, the one that loses is a file beside it", async () => {
  const path = join(docs, "a.txt");
  await fs.writeText(path, "start");
  // Too little room for versions.
  await restart({ free: 1 });
  const { save, close } = await showing(path);
  await writeFile(path, "theirs 1");
  expect(await refusal(save("mine 1"))).toBe("ECHANGED");
  await save("mine 2", "open");
  const beside = join(docs, "a (your version).txt");
  expect([await readFile(path, "utf8"), await readFile(beside, "utf8")]).toEqual([
    "theirs 1",
    "mine 2",
  ]);
  await save("mine 3", "mine");
  expect((await readdir(docs)).sort()).toEqual(["a (other version).txt", "a.txt"]);
  expect(await readFile(path, "utf8")).toBe("mine 3");
  expect(await readFile(join(docs, "a (other version).txt"), "utf8")).toBe("theirs 1");
  await close();
});

/** How a program saves `text` to `path`: a new file in the old one's place, or
 *  one that keeps the old one beside it. */
const REPLACED = {
  "in one step": saveElsewhere,
  "with a backup": async (path: string, text: string) => {
    await rename(path, `${path}~`);
    await writeFile(path, text);
  },
};

for (const [how, replace] of Object.entries(REPLACED))
  test(`an open document that a program replaces ${how} is still the same one`, async () => {
    const path = join(docs, "a.txt");
    await fs.writeText(path, "start");
    const { id, save, close } = await showing(path);
    await save("mine 1");
    await replace(path, "theirs");
    expect(await refusal(save("mine 2"))).toBe("ECHANGED");
    expect(await readFile(path, "utf8")).toBe("theirs");
    expect([await idOf(path), await fs.pathFor(id)]).toEqual([id, path]);
    expect(await kept(path)).toContain("mine 2");
    await save("mine 3", "mine");
    expect(await readFile(path, "utf8")).toBe("mine 3");
    expect(await kept(path)).toEqual<unknown>(expect.arrayContaining(["theirs", "mine 1"]));
    await save("mine 4");
    await close();
    // It is known by that id from now on.
    await restart();
    expect(await idOf(path)).toBe(id);
  });

test("a window is told of the file that takes its document's place, not that it went", async () => {
  const path = join(docs, "a.txt");
  await fs.writeText(path, "start");
  const { id, close } = await showing(path);
  const events: unknown[] = [];
  const watching = fs.watch(docs, (event) => {
    if (event.id === id || event.fromId === id) events.push(event.kind ?? "change");
  });
  try {
    await rename(path, `${path}~`);
    heard("a.txt");
    await Bun.sleep(100);
    expect(events).toEqual([]);
    await writeFile(path, "theirs");
    heard("a.txt");
    await Bun.sleep(100);
    expect(events).toEqual(["change"]);
    await rm(path);
    heard("a.txt");
    const until = Date.now() + 10_000;
    while (events.length < 2 && Date.now() < until) await Bun.sleep(50);
    expect(events).toEqual(["change", "remove"]);
  } finally {
    watching.cancel();
    await close();
  }
}, 15_000);

test("an open document that was moved is not the new file under its old name", async () => {
  const [path, moved] = [join(docs, "a.txt"), join(docs, "moved.txt")];
  await fs.writeText(path, "start");
  const { save, close } = await showing(path);
  await rename(path, moved);
  await writeFile(path, "new");
  await save("mine");
  expect([await readFile(path, "utf8"), await readFile(moved, "utf8")]).toEqual(["new", "mine"]);
  await close();
});

test("an open document whose place a link takes is not what that leads to", async () => {
  const [path, target] = [join(docs, "a.txt"), join(docs, "target.txt")];
  await fs.writeText(path, "start");
  await writeFile(target, "nobody opened this");
  const known = await idOf(target);
  const { id, save, close } = await showing(path);
  await rm(path);
  await symlink(target, path);
  const moves: unknown[] = [];
  const watching = fs.watch(docs, (event) => {
    if (event.kind === "move") moves.push(event);
  });
  try {
    for (const isTold of [false, true]) {
      if (isTold) {
        heard("a.txt");
        await Bun.sleep(100);
      }
      expect(await refusal(save("mine"))).toBe("ENOENT");
      expect(await refusal(save("mine", "mine"))).toBe("ENOENT");
      expect(await refusal(fs.renameById(id, { name: "b.txt" }))).toBe("ENOENT");
      await fs.removeById(id);
      expect((await readdir(docs)).sort()).toEqual(["a.txt", "target.txt"]);
      expect(await readlink(path)).toBe(target);
      expect(await readFile(target, "utf8")).toBe("nobody opened this");
      expect(await idOf(target)).toBe(known);
    }
    expect(moves).toEqual([]);
  } finally {
    watching.cancel();
    await close();
  }
});

test("nor is what a link in the place of its folder leads to", async () => {
  const [folder, foreign] = [join(docs, "mine"), join(docs, "foreign")];
  for (const at of [folder, foreign]) await mkdir(at);
  await writeFile(join(foreign, "a.txt"), "nobody opened this");
  const path = join(folder, "a.txt");
  await fs.writeText(path, "start");
  const { save, close } = await showing(path);
  await rm(folder, { recursive: true });
  await symlink(foreign, folder);
  expect(await refusal(save("mine"))).toBe("ENOENT");
  expect(await readFile(path, "utf8")).toBe("nobody opened this");
  await close();
});

test("a document opened by a link is still the file there when a program replaces that", async () => {
  const [path, target] = [join(docs, "link.txt"), join(docs, "target.txt")];
  await writeFile(target, "start");
  await symlink(target, path);
  const { save, close } = await showing(path);
  await saveElsewhere(target, "theirs");
  expect(await refusal(save("mine 1"))).toBe("ECHANGED");
  await save("mine 2", "mine");
  expect([await readlink(path), await readFile(target, "utf8")]).toEqual([target, "mine 2"]);
  // The same link to another file is another matter.
  const other = join(docs, "other.txt");
  await writeFile(other, "nobody opened this");
  await rm(target);
  await rm(path);
  await symlink(other, path);
  expect(await refusal(save("mine 3"))).toBe("ENOENT");
  expect(await readFile(other, "utf8")).toBe("nobody opened this");
  await close();
});

/** Another program puts a file in the place of the one at `path` that is as
 *  long, and was changed at the same time. */
async function disguise(path: string, text: string): Promise<void> {
  const { atime, mtime, size } = await stat(path);
  expect(text.length).toBe(size);
  await writeFile(`${path}.new`, text);
  await utimes(`${path}.new`, atime, mtime);
  await rename(`${path}.new`, path);
}

test("a file that looks the same is asked about too, and kept", async () => {
  const path = join(docs, "a.txt");
  await fs.writeText(path, "mine 1");
  const { save, close } = await showing(path);
  await disguise(path, "theirs");
  expect(await refusal(save("mine 2"))).toBe("ECHANGED");
  await save("mine 3", "mine");
  expect(await readFile(path, "utf8")).toBe("mine 3");
  expect(await kept(path)).toContain("theirs");
  await save("mine 4");
  expect(await readdir(docs)).toEqual(["a.txt"]);
  await close();
});

test("who has read the file that looks the same may write it, and nobody else", async () => {
  const path = join(docs, "a.txt");
  await fs.writeText(path, "mine 1");
  const first = await showing(path);
  await disguise(path, "theirs");
  // Read by others meanwhile.
  await fs.readById(first.id);
  await fs.readText(path);
  const second = await showing(path);
  expect(await refusal(first.save("mine 2"))).toBe("ECHANGED");
  expect(await readFile(path, "utf8")).toBe("theirs");
  await second.save("theirs, and more");
  expect(await kept(path)).toContain("theirs");
  await disguise(path, "their new text !");
  expect(await refusal(second.save("again"))).toBe("ECHANGED");
  await first.close();
  await second.close();
});

test("putting a version back keeps what another program put there, however alike", async () => {
  const path = join(docs, "a.txt");
  await fs.writeText(path, "first");
  await fs.checkpoint(path, { label: "First" });
  await fs.writeText(path, "mine 1");
  await fs.checkpoint(path);
  const { id, close } = await showing(path);
  const version = (await fs.listVersionsById(id)).find(({ label }) => label === "First");
  await disguise(path, "theirs");
  await fs.restoreVersionById(id, version?.vid ?? 0);
  expect(await readFile(path, "utf8")).toBe("first");
  expect(await kept(path)).toEqual<unknown>(expect.arrayContaining(["theirs", "mine 1"]));
  await close();
});

test("a document that got another name is not what a link in the way leads to", async () => {
  const [folder, foreign] = [join(docs, "mine"), join(docs, "foreign")];
  for (const at of [folder, foreign]) await mkdir(at);
  await writeFile(join(foreign, "b.txt"), "nobody opened this");
  await fs.writeText(join(folder, "a.txt"), "start");
  const { id, save, close } = await showing(join(folder, "a.txt"));
  await fs.renameById(id, { name: "b.txt" });
  // It goes on by its new name …
  const path = join(folder, "b.txt");
  await saveElsewhere(path, "theirs");
  expect(await refusal(save("mine 1"))).toBe("ECHANGED");
  await save("mine 2", "mine");
  // … and not through a link.
  await rm(folder, { recursive: true });
  await symlink(foreign, folder);
  expect(await refusal(save("mine 3"))).toBe("ENOENT");
  expect(await readFile(path, "utf8")).toBe("nobody opened this");
  await close();
});

test("a window that opens a document whose place is a link by now does not make it that", async () => {
  const [folder, foreign] = [join(docs, "mine"), join(docs, "foreign")];
  for (const at of [folder, foreign]) await mkdir(at);
  await writeFile(join(foreign, "a.txt"), "nobody opened this");
  const path = join(folder, "a.txt");
  await fs.writeText(path, "start");
  const { id, save, close } = await showing(path);
  await rm(folder, { recursive: true });
  await symlink(foreign, folder);
  const late = new Window({ frame: { name: "late" } });
  expect(await refusal(fs.beginSessionById(id, { app: "text", window: late }))).toBe("ENOENT");
  expect(await refusal(save("mine"))).toBe("ENOENT");
  expect(await readFile(path, "utf8")).toBe("nobody opened this");
  await close();
});

test("the file beside a private one is as private", async () => {
  const path = join(docs, "a.txt");
  await fs.writeText(path, "start");
  await chmod(path, 0o600);
  // Too little room for versions.
  await restart({ free: 1 });
  const { save, close } = await showing(path);
  await writeFile(path, "theirs");
  expect(await refusal(save("mine 1"))).toBe("ECHANGED");
  const modeOf = async (name: string) => (await stat(join(docs, name))).mode & 0o777;
  expect(await modeOf("a (your version).txt")).toBe(0o600);
  await save("mine 2", "open");
  expect(await modeOf("a (your version).txt")).toBe(0o600);
  await save("mine 3", "mine");
  expect(await modeOf("a (other version).txt")).toBe(0o600);
  expect(await modeOf("a.txt")).toBe(0o600);
  await close();
});

test("a document that was away for a moment gets a second look the next time too", async () => {
  const path = join(docs, "a.txt");
  await fs.writeText(path, "start");
  const { id, close } = await showing(path);
  const events: unknown[] = [];
  const watching = fs.watch(docs, (event) => {
    if (event.id === id && event.kind) events.push(event.kind);
  });
  try {
    for (const [from, to] of [
      [path, `${path}~`],
      [`${path}~`, path],
    ] as const) {
      await rename(from, to);
      heard("a.txt");
      await Bun.sleep(100);
    }
    await Bun.sleep(1200);
    await rename(path, `${path}~`);
    heard("a.txt");
    await Bun.sleep(100);
    expect(events).toEqual([]);
  } finally {
    watching.cancel();
    await close();
  }
}, 15_000);

test("a named version stays when the others go", async () => {
  const path = join(docs, "a.txt");
  await fs.writeText(path, "draft");
  const named = await fs.checkpoint(path, { label: "Sent to Ada" });
  expect(named).toMatchObject({ label: "Sent to Ada", reason: "checkpoint" });
  const again = await fs.checkpoint(path);
  expect(again?.vid).toBe(named?.vid);
  await fs.labelVersion(path, named?.vid ?? 0, "Sent");
  expect((await fs.listVersions(path)).map(({ label }) => label)).toEqual(["Sent"]);
  await fs.deleteVersionById(await idOf(path), named?.vid ?? 0);
  expect(await fs.listVersions(path)).toEqual([]);
  // The same content can be kept again.
  await fs.checkpoint(path);
  expect(await kept(path)).toEqual(["draft"]);
});

test("a version that comes from elsewhere is kept once, with its time and name", async () => {
  const path = join(docs, "letter.txt");
  await writeFile(path, "now");
  const id = await idOf(path);
  const version = {
    ts: Date.now() - HOUR,
    name: "draft.txt",
    reason: "checkpoint",
    label: "Sent",
    bytes: new TextEncoder().encode("then"),
  };
  expect(await bringVersion(id, version)).toBe(true);
  expect(await bringVersion(id, version)).toBe(true);
  const rows = await fs.listVersionsById(id);
  expect(rows.map(({ ts, label }) => ({ ts, label }))).toEqual([{ ts: version.ts, label: "Sent" }]);
  expect(await kept(path)).toEqual(["then"]);
  expect(await readFile(path, "utf8")).toBe("now");
});

test("what comes from elsewhere takes the place of nothing that was kept here", async () => {
  const cap = 70_000;
  await restart({ cap });
  const path = join(docs, "own.txt");
  await writeFile(path, "first");
  await fs.checkpoint(path);
  const before = await kept(path);
  const id = await idOf(path);
  const versions = Array.from({ length: 5 }, (_, nth) => ({
    ts: Date.now() + (nth + 1) * 1000 * HOUR,
    name: "own.txt",
    reason: "checkpoint",
    label: nth % 2 ? "Named" : null,
    bytes: randomBytes(12_000),
  }));
  const brought: boolean[] = [];
  for (const version of versions) brought.push(await bringVersion(id, version));
  // They fill the store to its half, one with a name like any other.
  expect(brought.filter(Boolean).length).toBeLessThan(3);
  expect(brought.at(-1)).toBe(false);
  for (const one of before) expect(await kept(path)).toContain(one);
  for (const { ts } of await fs.listVersionsById(id)) expect(ts).toBeLessThanOrEqual(Date.now());
});

test("a large file is kept too, and one that never changes much takes little more", async () => {
  const path = join(docs, "big.bin");
  const bytes = new Uint8Array(3 * 1024 * 1024);
  for (let i = 0; i < bytes.length; i += 65_536)
    crypto.getRandomValues(bytes.subarray(i, i + 65_536));
  await writeFile(path, bytes);
  await fs.checkpoint(path, { label: "one" });
  bytes[5] = (bytes[5] ?? 0) + 1;
  await fs.writeBlob(path, bytes);
  await fs.checkpoint(path, { label: "two" });
  const id = await idOf(path);
  const [two] = await fs.listVersionsById(id);
  const blob = (await fs.readVersionById(id, two?.vid ?? 0))?.snapshot.blob;
  expect(blob).toBeInstanceOf(Blob);
  if (blob instanceof Blob) expect(new Uint8Array(await blob.arrayBuffer())).toEqual(bytes);
  await stop();
  expect(Bun.file(DATABASE()).size).toBeLessThan(4 * 1024 * 1024);
  start();
});

test("deleting a file deletes its versions; moving it does not", async () => {
  const path = join(docs, "a.txt");
  await fs.writeText(path, "x");
  await fs.checkpoint(path);
  await fs.mkdir(join(docs, "In"));
  await fs.move(path, join(docs, "In/a.txt"));
  await fs.move(join(docs, "In"), join(docs, "Out"));
  expect(await kept(join(docs, "Out/a.txt"))).toEqual(["x"]);
  await fs.remove(join(docs, "Out"));
  await fs.mkdir(join(docs, "Out"));
  await fs.writeText(join(docs, "Out/a.txt"), "another");
  expect(await kept(join(docs, "Out/a.txt"))).toEqual([]);
});

test("what asks not to be kept is not", async () => {
  const path = join(docs, "state.json");
  await fs.write(path, { type: "note", body: "1" });
  await fs.checkpoint(path);
  await fs.write(path, { type: "note", body: "2", versioning: false });
  expect(await kept(path)).toEqual(["1"]);
});

// ── Other programs ───────────────────────────────────────────────────
/** As most editors save: a new file in the old one's place. */
async function saveElsewhere(path: string, text: string): Promise<void> {
  await writeFile(`${path}.new`, text);
  await rename(`${path}.new`, path);
}

test("a change of another program is kept once Yore sees it, and named as such", async () => {
  const path = join(docs, "a.txt");
  await fs.writeText(path, "mine");
  await fs.checkpoint(path);
  const watching = fs.watch(docs, () => {});
  try {
    await appendFile(path, " and theirs");
    heard("a.txt");
    const until = Date.now() + 10_000;
    while ((await kept(path)).length < 2 && Date.now() < until) await Bun.sleep(100);
  } finally {
    watching.cancel();
  }
  expect(await kept(path)).toEqual(["mine and theirs", "mine"]);
  const apps = (await fs.listSessions(path)).map(({ app }) => app);
  expect(apps).toContain("outside");
}, 15_000);

// ── Whose versions they are ──────────────────────────────────────────
/** What another file's history has to give the file at `path`. */
const offered = async (path: string) => earlierVersions(await idOf(path));
const takeOver = async (path: string) => takeOverVersions(await idOf(path));
const gone = async () =>
  (await historyUsage())?.files.filter(({ state }) => state === "gone").map(({ path }) => path);

for (const held of onLinux ? [true] : [true, false]) {
  const finds = held ? "only held files are found" : "every file is found";

  test(`a new file at an old name has nothing of the one that was there (${finds})`, async () => {
    await restart({ held });
    const path = join(docs, "a.txt");
    await fs.writeText(path, "the salary list");
    await fs.checkpoint(path);
    await stop();
    await rm(path);
    start({ held });
    await writeFile(path, "a shopping list");
    expect(await kept(path)).toEqual([]);
    await fs.writeText(path, "a longer shopping list");
    expect(await kept(path)).toEqual(["a shopping list"]);
    expect(await gone()).toEqual([path]);
  });

  test(`a file another program replaced while no Yore ran is offered the versions (${finds})`, async () => {
    await restart({ held });
    const path = join(docs, "a.txt");
    const text = "The same form, filled in by somebody. ".repeat(4);
    await fs.writeText(path, text);
    await fs.checkpoint(path, { label: "Handed in" });
    await stop();
    await saveElsewhere(path, `${text}And more.`);
    start({ held });
    // Not by likeness: nobody knows whether it is the same document.
    await fs.writeText(path, "and on");
    expect(await kept(path)).toEqual([`${text}And more.`]);
    expect(await offered(path)).toBe(1);
    await takeOver(path);
    expect(await kept(path)).toEqual([`${text}And more.`, text]);
    expect(await offered(path)).toBe(0);
    expect(await gone()).toEqual([]);
    // It goes on from there, in the next program too.
    await fs.checkpoint(path);
    await restart({ held });
    expect(await kept(path)).toEqual(["and on", `${text}And more.`, text]);
  });

  for (const seen of [true, false])
    test(`the backup an editor makes leaves the versions to the document (${finds}, ${seen ? "" : "not "}seen)`, async () => {
      await restart({ held });
      const path = join(docs, "notes.txt");
      await fs.writeText(path, "one");
      await fs.checkpoint(path, { label: "First" });
      const watching = seen ? fs.watch(docs, () => {}) : null;
      if (!seen) await stop();
      await rename(path, `${path}~`);
      await writeFile(path, "two");
      if (!seen) start({ held });
      if (seen) {
        for (const name of ["notes.txt~", "notes.txt"]) heard(name);
        await Bun.sleep(300);
      }
      watching?.cancel();
      await fs.checkpoint(path);
      expect(await kept(path)).toEqual(["two", "one"]);
      expect(await kept(`${path}~`)).toEqual([]);
    });

  test(`a file another program moved away keeps its versions (${finds})`, async () => {
    await restart({ held });
    const [path, moved] = [join(docs, "a.txt"), join(docs, "b.txt")];
    await fs.writeText(path, "one");
    await fs.checkpoint(path);
    await stop();
    await rename(path, moved);
    await writeFile(path, "another");
    start({ held });
    await fs.writeText(path, "another, saved");
    expect(await kept(path)).toEqual(["another"]);
    expect(await kept(moved)).toEqual(["one"]);
    expect(await gone()).toEqual([]);
    expect(await offered(path)).toBe(0);
  });

  test(`deleting a folder forgets what was in it then, and no more (${finds})`, async () => {
    await restart({ held });
    const box = join(docs, "Box");
    await fs.mkdir(box);
    const [taken, left] = [join(box, "taken.txt"), join(box, "left.txt")];
    for (const path of [taken, left]) {
      await fs.writeText(path, path);
      await fs.checkpoint(path);
    }
    const out = join(docs, "taken.txt");
    await rename(taken, out);
    await fs.remove(box);
    expect(await kept(out)).toEqual([taken]);
    expect((await historyUsage())?.files).toHaveLength(1);
  });
}

test("a file held while another takes its place gives that one its versions; one made later has none", async () => {
  await restart({ held: true });
  const [saved, made] = [join(docs, "a.txt"), join(docs, "b.txt")];
  for (const path of [saved, made]) {
    await fs.writeText(path, "one");
    await fs.checkpoint(path);
  }
  await saveElsewhere(saved, "nothing like it");
  await rm(made);
  await Bun.sleep(50);
  await writeFile(made, "nothing like it");
  for (const path of [saved, made]) await fs.writeText(path, "and on");
  expect(await kept(saved)).toEqual(["nothing like it", "one"]);
  expect(await kept(made)).toEqual(["nothing like it"]);
  expect(await gone()).toEqual([made]);
});

test("another document moved over a held file does not take its versions", async () => {
  await restart({ held: true });
  const [path, other] = [join(docs, "budget.txt"), join(docs, "older.txt")];
  await fs.writeText(path, "one");
  await fs.checkpoint(path);
  // Made a minute before: the file's birth is the disk's to say.
  await writeFile(other, "nothing like it");
  made.set((await stat(other)).ino, Date.now() - 60_000);
  await rename(other, path);
  await fs.writeText(path, "and on");
  expect(await kept(path)).toEqual(["nothing like it"]);
  expect(await gone()).toEqual([path]);
});

test("one name of a file deleted leaves the other its versions", async () => {
  const [path, other] = [join(docs, "a.txt"), join(docs, "b.txt")];
  await fs.writeText(path, "one");
  await fs.checkpoint(path);
  await link(path, other);
  await fs.remove(path);
  expect(await kept(other)).toEqual(["one"]);
  await fs.remove(other);
  expect((await historyUsage())?.files).toEqual([]);
});

test("emptying the Trash deletes the versions of what was in it, on every volume", async () => {
  const path = join(docs, "a.txt");
  const [folder, other] = [join(root, "Trash/In"), join(root, "Volume/Trash")];
  for (const at of [folder, other]) await fs.mkdir(at);
  const trashed = [join(folder, "a.txt"), join(other, "b.txt")];
  for (const at of [path, ...trashed]) {
    await fs.writeText(at, "one");
    await fs.checkpoint(at, { label: "Named" });
  }
  await fs.emptyTrash();
  expect((await historyUsage())?.files.map((file) => file.path)).toEqual([path]);
});

test("a file that a move replaces is deleted, and its versions with it", async () => {
  const [path, other] = [join(docs, "a.txt"), join(docs, "b.txt")];
  for (const [at, text] of [
    [path, "one"],
    [other, "two"],
  ] as const) {
    await fs.writeText(at, text);
    await fs.checkpoint(at);
  }
  await fs.move(path, other, { overwrite: true });
  expect(await kept(other)).toEqual(["one"]);
  expect((await historyUsage())?.files).toHaveLength(1);
});

test("a file that is gone can be had again, with its versions", async () => {
  const path = join(docs, "a.txt");
  await fs.writeText(path, "one");
  await fs.checkpoint(path, { label: "First" });
  await fs.writeText(path, "two");
  await fs.checkpoint(path);
  const id = await idOf(path);
  expect(await refusal(restoreGoneFile(id, join(docs, "b.txt")))).toBe("EEXIST");
  await stop();
  await rm(path);
  await writeFile(path, "in its place");
  start();
  expect(await refusal(restoreGoneFile(id, path))).toBe("EEXIST");
  const again = join(docs, "again.txt");
  await restoreGoneFile(id, again);
  expect(await readFile(again, "utf8")).toBe("two");
  expect(await kept(again)).toEqual(["two", "one"]);
  await fs.checkpoint(again);
  expect(await kept(again)).toEqual(["two", "one"]);
  expect(await gone()).toEqual([]);
});

/** A program begins `days` later, and looks after the files (`sweep`). Yore
 *  ran on some days between, or not (`idle`). */
async function later(
  days: number,
  held = false,
  idle = false,
  { lookMs }: { lookMs?: number } = {},
): Promise<void> {
  const runs = idle ? 1 : Math.max(1, Math.min(days, 4));
  for (let run = runs; run > 0; run--) {
    setSystemTime(Date.now() + (run === runs ? days - runs + 1 : 1) * 24 * HOUR);
    const last = run === 1;
    start({
      held,
      ...(last ? { sweep: { afterMs: 50, ...(lookMs === undefined ? {} : { lookMs }) } } : {}),
    });
    await historyUsage();
    if (!last) await stop();
  }
  await swept;
  await restart({ held });
}

/** When the store's file at `path` was found to be deleted for certain; `at`
 *  notes that first. */
async function goneAt(path: string, at?: number): Promise<number | null> {
  const store = createSqliteVersionStore(DATABASE(), bunSqliteFileHost);
  const found = await store.run((tx) => {
    const [file] = tx.filesAt(path);
    if (file && at !== undefined) tx.setGone(file.id, at);
    return file ? (at ?? file.goneAt) : null;
  });
  await store.dispose();
  return found;
}

/** Another Yore program, a process of its own, saves the file. */
async function saveInProcess(path: string, text: string): Promise<void> {
  const from = (module: string) => JSON.stringify(import.meta.resolve(module));
  const program = `
    const { createSqliteRealFileRecords } = await import(${from("./real-file-records.ts")});
    const { createSqliteVersionStore } = await import(${from("./backends/sqlite-versions.ts")});
    const { bunSqliteFileHost } = await import(${from("./backends/bun-sqlite-host.ts")});
    const { bunRealFileOperations } = await import(${from("../../../platform/native/real-files.ts")});
    const { createRealFileVersions } = await import(${from("./real-file-history.ts")});
    const { bindRealFileVersions } = await import(${from("./real-file-versions.ts")});
    const { createRealFileSystem } = await import(${from("./real-file-system.ts")});
    const root = ${JSON.stringify(root)};
    const store = createSqliteVersionStore(${JSON.stringify(DATABASE())}, bunSqliteFileHost);
    const release = bindRealFileVersions(createRealFileVersions({ store, source: "page" }));
    const records = createSqliteRealFileRecords(root + "/files.sqlite3", bunSqliteFileHost);
    const ops = bunRealFileOperations(() => Promise.resolve(null));
    const fs = createRealFileSystem({ closed: { yore: [] }, ops: {
        ...ops,
        homeDirectory: () => root,
        space: () => Promise.resolve({ free: ${String(50 * GB)}, total: ${String(100 * GB)} }),
      },
      appDataRoot: root + "/data",
      records,
      folders: { trash: root + "/Trash" },
    });
    await fs.writeText(${JSON.stringify(path)}, ${JSON.stringify(text)});
    await release();
    records.close();
    process.exit(0);
  `;
  const child = Bun.spawn([process.execPath, "--eval", program], { stderr: "pipe" });
  const said = await new Response(child.stderr).text();
  expect([await child.exited, said]).toEqual([0, ""]);
}

test("a month after a file was found to be deleted only its named versions are left", async () => {
  const [path, named] = [join(docs, "a.txt"), join(docs, "b.txt")];
  for (const at of [path, named]) {
    await fs.writeText(at, "one");
    await fs.checkpoint(at);
  }
  await fs.writeText(named, "two");
  await fs.checkpoint(named, { label: "Sent" });
  await stop();
  const left = async () =>
    (await historyUsage())?.files
      .map(({ path, versions, named }) => [path, versions, named])
      .sort();
  await rm(path);
  await rm(named);
  // Its last version is older than a month; that it is gone is news.
  await later(40);
  expect(await left()).toEqual([
    [path, 1, 0],
    [named, 2, 1],
  ]);
  await stop();
  await later(26);
  expect(await left()).toHaveLength(2);
  await stop();
  await later(4);
  expect(await left()).toEqual([[named, 1, 1]]);
}, 30_000);

test("many deleted files with named versions are not in the way of the others", async () => {
  const names = Array.from({ length: 55 }, (_, i) => join(docs, `${String(i)}.txt`));
  const plain = join(docs, "plain.txt");
  for (const path of [...names, plain]) {
    await fs.writeText(path, "one");
    await fs.checkpoint(path, path === plain ? {} : { label: "Sent" });
  }
  await stop();
  for (const path of [...names, plain]) await rm(path);
  // All are found to be gone at once, and a month passes.
  start({ held: false });
  expect(await gone()).toHaveLength(56);
  await stop();
  await later(31);
  expect((await gone())?.sort()).toEqual(names.sort());
}, 30_000);

test("that a file was deleted is known to the programs after the one that held it", async () => {
  await restart({ held: true });
  const [deleted, lost] = [join(docs, "a.txt"), join(docs, "b.txt")];
  for (const path of [deleted, lost]) {
    await fs.writeText(path, "one");
    await fs.checkpoint(path);
  }
  await rm(deleted);
  expect(await gone()).toEqual([deleted]);
  await stop();
  await rm(lost);
  await later(31, true);
  // The other is only not found: it may be anywhere.
  expect(await gone()).toEqual([lost]);
}, 15_000);

test("a file another Yore program saved, moved away since, is not taken for deleted", async () => {
  await restart({ held: true });
  const [path, moved] = [join(docs, "a.txt"), join(root, "Elsewhere/a.txt")];
  await fs.writeText(path, "one");
  await fs.checkpoint(path);
  const id = await idOf(path);
  // This program holds the file that was there before.
  await saveInProcess(path, "two");
  await mkdir(dirname(moved));
  await rename(path, moved);
  // (It is not found, which is no reason.)
  expect(await gone()).toEqual([path]);
  expect(await goneAt(path)).toBeNull();
  // Nor is it when a new file at its old place asks.
  await fs.writeText(path, "another");
  await fs.checkpoint(path);
  await stop();
  const store = createSqliteVersionStore(DATABASE(), bunSqliteFileHost);
  expect((await store.run((tx) => tx.files())).map((file) => file.goneAt)).toEqual([null, null]);
  await store.dispose();
  await later(31, true);
  expect((await historyUsage())?.files.map(({ versions }) => versions)).toEqual([1, 1]);
  expect(await idOf(moved)).toBe(id);
  expect(await kept(moved)).toEqual(["one"]);
}, 30_000);

test("a file that is worked on is not gone, whatever was found before", async () => {
  const path = join(docs, "a.txt");
  await fs.writeText(path, "one");
  await fs.checkpoint(path);
  await stop();
  await goneAt(path, 1);
  start();
  await fs.writeText(path, "two");
  await stop();
  expect(await goneAt(path)).toBeNull();
  // Opened in a window, not changed.
  await goneAt(path, 1);
  start();
  await (await fs.beginSession(path, { app: "text" })).end();
  await stop();
  expect(await goneAt(path)).toBeNull();
  start();
});

test("a session that ends as the program does keeps its last version", async () => {
  const path = join(docs, "a.txt");
  await fs.writeText(path, "one");
  const session = await fs.beginSession(path, { app: "text" });
  await fs.writeText(path, "two", { session: session.id });
  // The window closes, and nobody waits for that.
  const ended = session.end();
  await stop();
  await ended;
  start();
  expect(await kept(path)).toEqual(["two", "one"]);
  // (The saves before it are a session of their own, which has not ended.)
  const reasons = (await fs.listSessions(path)).map(({ endReason }) => endReason ?? "none");
  expect(reasons.sort()).toEqual(["close", "none"]);
});

test("a session ends whose window closes before it has begun", async () => {
  const path = join(docs, "a.txt");
  await fs.writeText(path, "one");
  const id = await idOf(path);
  // (As a document window does.)
  const ended = fs.beginSessionById(id, { app: "text" }).then((session) => session.end());
  await stop();
  await ended;
  start();
  // (The saves before it are a session of their own, which has not ended.)
  const reasons = (await fs.listSessions(path)).map(({ endReason }) => endReason ?? "none");
  expect(reasons.sort()).toEqual(["close", "none"]);
});

test("a session ends whose file is gone, or is one no versions are kept of now", async () => {
  const [draft, grown] = [join(docs, "draft.txt"), join(docs, "grown.txt")];
  for (const path of [draft, grown]) {
    await fs.writeText(path, "one");
    const session = await fs.beginSession(path, { app: "text" });
    if (path === draft) await rm(path);
    else await truncate(path, 65 * 1024 * 1024);
    await session.end();
  }
});

test("a clock that jumped a month ahead deletes nothing", async () => {
  const path = join(docs, "a.txt");
  await fs.writeText(path, "one");
  await fs.checkpoint(path);
  await rm(path);
  expect(await gone()).toEqual([path]);
  await stop();
  await later(400, false, true);
  expect(await gone()).toEqual([path]);
  // Yore ran on that day. Some more, and it is a month.
  await stop();
  await later(3);
  expect(await gone()).toEqual([]);
}, 30_000);

test("any doubt whether a file is gone, and its month starts anew", async () => {
  const names = ["a.txt", "In/b.txt", "c.txt"];
  const [copied, inFolder, sure] = names.map((name) => join(docs, name)) as [
    string,
    string,
    string,
  ];
  await fs.mkdir(dirname(inFolder));
  for (const path of [copied, inFolder, sure]) {
    await fs.writeText(path, path);
    await fs.checkpoint(path);
  }
  await stop();
  // One's content is there by another name; of one the folder is not there.
  await writeFile(join(docs, "same.txt"), copied);
  await rm(copied);
  await rm(sure);
  await rm(dirname(inFolder), { recursive: true });
  start({ held: false });
  expect(await gone()).toHaveLength(3);
  await stop();
  await later(31);
  expect((await gone())?.sort()).toEqual([inFolder, copied].sort());
  await stop();
  await rm(join(docs, "same.txt"));
  await mkdir(dirname(inFolder));
  await later(20);
  expect(await gone()).toHaveLength(2);
  await stop();
  await later(11);
  expect(await gone()).toEqual([]);
}, 45_000);

/** A program begins, and looks after the files at once. */
async function look(lookMs = 60_000): Promise<void> {
  start({ held: false, sweep: { afterMs: 0, lookMs } });
  await fs.stat(docs);
  await historyUsage();
}

/** Files that were deleted a month ago, beside others as large that begin the
 *  same way. */
async function manyAlike(deleted: number, others: number, size = 64 * 1024): Promise<string[]> {
  const content = (name: string) => {
    const bytes = new Uint8Array(size).fill(7);
    bytes.set(new TextEncoder().encode(name), size - 100);
    return bytes;
  };
  const names = Array.from({ length: deleted }, (_, i) => join(docs, `gone-${String(i)}.raw`));
  for (const path of names) {
    await fs.write(path, { type: "file", blob: new Blob([content(path)]) });
    await fs.checkpoint(path);
  }
  await stop();
  for (const path of names) await rm(path);
  for (let i = 0; i < others; i++) {
    const path = join(docs, `other-${String(i)}.raw`);
    await writeFile(path, content(path));
  }
  start({ held: false });
  expect(await gone()).toHaveLength(deleted);
  await stop();
  // On some days between Yore ran.
  for (const days of [28, 1, 1]) {
    setSystemTime(Date.now() + days * 24 * HOUR);
    start({ held: false });
    await historyUsage();
    await stop();
  }
  setSystemTime(Date.now() + 24 * HOUR);
  reads.clear();
  return names;
}

test("each file is read once for all that are gone, and nobody waits for it", async () => {
  await manyAlike(20, 400);
  await look();
  const path = join(docs, "a.txt");
  await fs.writeText(path, "one");
  const ended = { yes: false };
  const end = swept.then(() => {
    ended.yes = true;
  });
  const read = () => [...reads.values()].reduce((sum, { wholes }) => sum + wholes, 0);
  while (read() < 20 && !ended.yes) await Bun.sleep(1);
  await fs.checkpoint(path);
  // The version was made in the middle of it.
  expect(ended.yes).toBe(false);
  expect(read()).toBeLessThan(400);
  await end;
  const others = [...reads].filter(([at]) => at.includes("other-"));
  expect(others).toHaveLength(400);
  expect(others.every(([, { starts, wholes }]) => starts === 1 && wholes === 1)).toBe(true);
  expect(await gone()).toEqual([]);
}, 60_000);

test("a file that begins otherwise is not read to its end", async () => {
  await manyAlike(2, 3);
  for (let i = 0; i < 3; i++) {
    const path = join(docs, `other-${String(i)}.raw`);
    const bytes = await readFile(path);
    bytes[0] = i;
    await writeFile(path, bytes);
  }
  await look();
  await swept;
  const others = [...reads].filter(([at]) => at.includes("other-"));
  expect(others.map(([, count]) => count)).toEqual(
    Array.from({ length: 3 }, () => ({ starts: 1, wholes: 0 })),
  );
  expect(await gone()).toEqual([]);
}, 30_000);

test("the end of a program does not wait for that look, and keeps what was saved", async () => {
  const names = await manyAlike(20, 400);
  await look();
  const path = join(docs, "a.txt");
  await writeFile(path, "from elsewhere");
  while (![...reads.values()].some(({ wholes }) => wholes > 0)) await Bun.sleep(1);
  await fs.writeText(path, "one");
  await stop();
  // It read on for no more than the file it had begun.
  const read = [...reads].filter(([at]) => at.includes("other-")).length;
  expect(read).toBeLessThan(400);
  await swept;
  expect([...reads].filter(([at]) => at.includes("other-")).length).toBeLessThanOrEqual(read + 1);
  start({ held: false });
  expect(await gone()).toHaveLength(names.length);
  expect(await kept(path)).toEqual(["from elsewhere"]);
}, 60_000);

test("a look that takes too long lets nothing go, and is tried on another day", async () => {
  const [path] = await manyAlike(1, 2);
  if (path === undefined) throw new Error("no file");
  const since = await goneAt(path);
  await look(-1);
  await swept;
  expect(await gone()).toEqual([path]);
  // Not on this one again, though there is time now.
  await stop();
  await look();
  await swept;
  expect(await gone()).toEqual([path]);
  await stop();
  // Its month goes on.
  expect(await goneAt(path)).toBe(since);
  await later(3);
  expect(await gone()).toEqual([]);
}, 30_000);

test("a link left where a file was says that it may have been moved", async () => {
  const path = join(docs, "a.txt");
  await fs.writeText(path, "one");
  await fs.checkpoint(path);
  await stop();
  await rm(path);
  await symlink(join(root, "Elsewhere/a.txt"), path);
  await goneAt(path, Date.now());
  await later(31);
  expect(await gone()).toEqual([path]);
}, 15_000);

test("a day an older Yore did not note begins to count when a newer one runs", async () => {
  const path = join(docs, "a.txt");
  await fs.writeText(path, "one");
  await fs.checkpoint(path);
  await stop();
  await rm(path);
  await goneAt(path, Date.now());
  const older = (statement: string) => {
    const database = new Database(DATABASE());
    database.run(statement);
    database.close();
  };
  older("UPDATE files SET gone_day = NULL");
  await later(31);
  expect(await gone()).toEqual([]);
}, 15_000);

test("versions go to the file that was saved anew before any of them goes", async () => {
  const path = join(docs, "a.txt");
  await fs.writeText(path, "one");
  await fs.checkpoint(path);
  const born = (await stat(path)).birthtimeMs;
  await stop();
  // (A safe save on a Mac gives the new file the time the old one was made.)
  await saveElsewhere(path, "two");
  made.set((await stat(path)).ino, born);
  await later(40);
  expect(await kept(path)).toEqual(["one"]);
  expect(await gone()).toEqual([]);
}, 15_000);

test("what is on a disk that is not here, or cannot be found, is not let go", async () => {
  const path = join(docs, "a.txt");
  await fs.writeText(path, "one");
  await fs.checkpoint(path);
  await stop();
  const store = createSqliteVersionStore(DATABASE(), bunSqliteFileHost);
  await store.run((tx) => {
    const [file] = tx.filesAt(path);
    if (file) tx.putFile({ ...file, device: 1 });
  });
  await store.dispose();
  setSystemTime(Date.now() + 40 * 24 * HOUR);
  await rm(docs, { recursive: true });
  start({ held: false });
  await historyUsage();
  await Bun.sleep(6000);
  expect((await historyUsage())?.files).toMatchObject([{ state: "away", versions: 1 }]);
}, 15_000);

// ── What is not kept ─────────────────────────────────────────────────
test("keys, and files on volumes that are not the home's, have no versions", async () => {
  const other = join(root, "Stick");
  await restart({ foreign: (path) => path.startsWith(other) });
  const paths = [join(root, ".ssh"), other].map((folder) => join(folder, "a"));
  for (const path of paths) {
    await fs.mkdir(dirname(path));
    await fs.writeText(path, "1");
    expect(await refusal(fs.checkpoint(path))).toBe("ENOTSUP");
    await fs.writeText(path, "2");
  }
  // (Nor by a link from a folder that is, or in a linked folder.)
  await symlink("../.ssh/a", join(docs, "key"));
  await symlink("../.ssh", join(docs, "keys"));
  for (const link of ["key", "keys/a"])
    expect(await refusal(fs.checkpoint(join(docs, link)))).toBe("ENOTSUP");
  expect((await historyUsage())?.files).toEqual([]);
});

test("versions that are private keys go once these are known, not those with a name", async () => {
  await stop();
  const KEY = "-----BEGIN OPENSSH PRIVATE KEY-----\n";
  const store = createSqliteVersionStore(DATABASE(), bunSqliteFileHost);
  for (const [name, versions] of Object.entries({
    "server.txt": [[`${KEY}qzjxkvwpfy1`, null]],
    "both.txt": [
      [`${KEY}qzjxkvwpfy2`, null],
      ["a note", null],
      [`${KEY}bdghmnrtlc3`, "Old key"],
    ],
    // Only its name is a key's.
    "server.pem": [["bdghmnrtlc4", null]],
  } as Record<string, [string, string | null][]>)) {
    const path = join(docs, name);
    await writeFile(path, "now");
    await store.run((tx) => {
      tx.putFile({ id: name, path, device: 0, signature: "" });
    });
    for (const [text, label] of versions) {
      const chunks = await encodeStream(new TextEncoder().encode(text));
      await store.run(async (tx) => {
        const vid = await tx.addVersion({
          recordId: name,
          ts: Date.now(),
          size: text.length,
          snapshot: { id: name, type: "file", modifiedAt: 1 },
          label,
        });
        tx.putContent(vid, 0, chunks, true);
      });
    }
  }
  await store.dispose();
  await later(0);
  expect(
    (await historyUsage())?.files.map(({ id, versions, named }) => [id, versions, named]).sort(),
  ).toEqual([
    ["both.txt", 2, 1],
    ["server.pem", 1, 0],
  ]);
  expect(await stored("qzjxkvwpfy")).toBe(false);
}, 15_000);

test("a presentation named .key has versions, a key of that name has none", async () => {
  const [talk, key] = [join(docs, "talk.key"), join(docs, "server.key")];
  await fs.writeText(talk, "PK\x03\x04one");
  await fs.checkpoint(talk);
  await fs.writeText(talk, "PK\x03\x04two");
  expect(await kept(talk)).toEqual(["PK\x03\x04one"]);
  await fs.writeText(key, "MIIEpAIBAAKCAQEA");
  expect(await refusal(fs.checkpoint(key))).toBe("ENOTSUP");
});

test("a key's name, and back: no versions are made meanwhile, and none is lost", async () => {
  await mkdir(join(root, ".ssh"));
  const path = join(docs, "a.txt");
  const names = ["a.key", "a.pem", "logins.json"].map((name) => join(docs, name));
  names.push(join(root, ".ssh/a.txt"));
  await fs.writeText(path, "one");
  await fs.checkpoint(path, { label: "Sent" });
  await fs.writeText(path, "two");
  await fs.checkpoint(path);
  await fs.writeText(path, "three");
  let was = path;
  for (const secret of names) {
    await fs.rename(was, secret);
    await fs.writeText(secret, "three, a secret");
    expect(await kept(secret)).toEqual(["two", "one"]);
    expect(await refusal(fs.checkpoint(secret))).toBe("ENOTSUP");
    was = secret;
  }
  // Two clean-ups, more than a month apart.
  await stop();
  await later(0);
  await stop();
  await later(40);
  expect(await kept(was)).toEqual(["two", "one"]);
  // It is a file like any other again.
  await fs.rename(was, path);
  expect(await kept(path)).toEqual(["three, a secret", "two", "one"]);
  expect((await fs.listVersions(path)).map(({ label }) => label ?? null)).toEqual([
    null,
    null,
    "Sent",
  ]);
}, 30_000);

test("a file with a key's name that another program saves anew keeps its versions", async () => {
  const [path, secret] = [join(docs, "a.txt"), join(docs, "a.key")];
  await fs.writeText(path, "one");
  await fs.checkpoint(path);
  await fs.rename(path, secret);
  const born = (await stat(secret)).birthtimeMs;
  await stop();
  await saveElsewhere(secret, "two");
  made.set((await stat(secret)).ino, born);
  await later(0);
  await stop();
  await later(40);
  expect(await kept(secret)).toEqual(["one"]);
}, 30_000);

test("a volume that does not say when a file was made gets no versions, and keeps saving", async () => {
  await restart({ born: false });
  const path = join(docs, "a.txt");
  for (const text of ["1", "2"]) await fs.writeText(path, text);
  expect(await readFile(path, "utf8")).toBe("2");
  expect(await refusal(fs.checkpoint(path))).toBe("ENOTSUP");
  expect((await historyUsage())?.files).toEqual([]);
});

test("only the user can read the store", async () => {
  await fs.writeText(join(docs, "a.txt"), "1");
  await fs.checkpoint(join(docs, "a.txt"));
  const mode = async (path: string) => (await stat(path)).mode & 0o777;
  expect(await mode(dirname(DATABASE()))).toBe(0o700);
  for (const name of await readdir(dirname(DATABASE())))
    expect([name, await mode(join(dirname(DATABASE()), name))]).toEqual([name, 0o600]);
});

// ── Clearing ─────────────────────────────────────────────────────────
/** Whether the words are anywhere in the store's files. */
async function stored(words: string): Promise<boolean> {
  for (const name of await readdir(dirname(DATABASE())))
    if ((await readFile(join(dirname(DATABASE()), name))).includes(words)) return true;
  return false;
}

test("what is cleared is gone from the disk too: one file's, or all", async () => {
  // (Too little to be packed smaller, so it is there to be read.)
  const [a, b] = [join(docs, "a.txt"), join(docs, "b.txt")];
  for (const [path, text] of [
    [a, "qzjxkvwpfy1"],
    [b, "bdghmnrtlc2"],
  ] as const) {
    await fs.writeText(path, text);
    await fs.checkpoint(path, { label: "Named" });
  }
  await restart();
  await clearFileHistory(await idOf(a));
  expect(await kept(a)).toEqual([]);
  expect(await kept(b)).toHaveLength(1);
  expect(await readFile(a, "utf8")).toBe("qzjxkvwpfy1");
  expect(await stored("qzjxkvwpfy1")).toBe(false);
  // It goes on from here.
  await fs.checkpoint(a);
  expect(await kept(a)).toHaveLength(1);
  await clearAllHistory();
  expect(await historyUsage()).toMatchObject({ bytes: 0, namedBytes: 0, files: [] });
  expect(await stored("bdghmnrtlc2")).toBe(false);
});

test("one version deleted is gone from the disk too", async () => {
  const path = join(docs, "a.txt");
  await fs.writeText(path, "qzjxkvwpfy1");
  const { vid = 0 } = (await fs.checkpoint(path)) ?? {};
  await fs.writeText(path, "two");
  await fs.checkpoint(path);
  await fs.deleteVersionById(await idOf(path), vid);
  expect(await kept(path)).toEqual(["two"]);
  expect(await stored("qzjxkvwpfy1")).toBe(false);
});

test("many files that are gone are looked for together", async () => {
  await restart({ held: true });
  const names = Array.from({ length: 12 }, (_, i) => join(docs, `${String(i)}.txt`));
  for (const path of names) {
    await fs.writeText(path, "one");
    await fs.checkpoint(path);
  }
  await stop();
  for (const path of names) await rm(path);
  start({ held: true });
  listed.length = 0;
  expect(await gone()).toHaveLength(names.length);
  expect(listed.filter((path) => path === docs)).toHaveLength(1);
});

// ── Putting back ─────────────────────────────────────────────────────
test("a version is put back once what is there is safe, or when told to all the same", async () => {
  const path = join(docs, "a.txt");
  await fs.writeText(path, "one");
  const { vid = 0 } = (await fs.checkpoint(path)) ?? {};
  await restart({ free: GB / 2 });
  await fs.writeText(path, "two");
  const id = await idOf(path);
  expect(await refusal(fs.restoreVersionById(id, vid))).toBe("ENOTKEPT");
  expect(await readFile(path, "utf8")).toBe("two");
  await fs.restoreVersionById(id, vid, { anyway: true });
  expect(await readFile(path, "utf8")).toBe("one");
});

test("a file that grew too large has the versions there are, and gets no more", async () => {
  const path = join(docs, "a.txt");
  await fs.writeText(path, "one");
  const { vid = 0 } = (await fs.checkpoint(path, { label: "Small" })) ?? {};
  await truncate(path, 64 * 1024 * 1024);
  const id = await idOf(path);
  expect(await fs.listVersionsById(id)).toHaveLength(1);
  expect(await versionsNotice(id)).toContain("too large to keep versions");
  expect(await refusal(fs.checkpoint(path))).toBe("ENOTSUP");
  // What it holds now is not kept: that is asked.
  expect(await refusal(fs.restoreVersionById(id, vid))).toBe("ENOTKEPT");
  await fs.restoreVersionById(id, vid, { anyway: true });
  expect(await readFile(path, "utf8")).toBe("one");
});

const LARGE = 64 * 1024 * 1024;
const CLONES = () => join(root, "history/clones");
const cloned = () => readdir(CLONES()).catch(() => []);

/** Copies for clones, on any disk. Each has all of its bytes for itself, or
 *  `own` of them. */
const copying = (own = Infinity) =>
  realFileClones(CLONES(), {
    clone: (from, to) => copyFile(from, to),
    space: async (path) => {
      const { size } = await stat(path);
      return { size, own: Math.min(size, own) };
    },
  });

/** As on a disk without clones: the system refuses each. */
const refusing = () =>
  realFileClones(CLONES(), {
    clone: () => Promise.reject(new Error("ENOTSUP")),
    space: () => Promise.resolve(null),
  });

/** Copies for clones, as if on a disk that shares: what the file at `path` holds
 *  now takes nothing beside it, and anything else all of its size. */
const sharingWith = (path: () => string) =>
  realFileClones(CLONES(), {
    clone: (from, to) => copyFile(from, to),
    space: async (at) => {
      const [{ size }, one, other] = await Promise.all([stat(at), startOf(at), startOf(path())]);
      return { size, own: one === other ? 0 : size };
    },
  });
const startOf = async (path: string) => await Bun.file(path).slice(0, 3).text();

/** Saves a large file that begins with `text`. */
async function saveLarge(path: string, text: string): Promise<void> {
  const bytes = new Uint8Array(LARGE);
  bytes.set(new TextEncoder().encode(text));
  await fs.write(path, { type: "file", blob: new Blob([bytes]) });
}

/** How the versions of a large file begin, the newest first. */
async function startsOf(path: string): Promise<string[]> {
  const id = await idOf(path);
  const starts: string[] = [];
  for (const { vid } of await fs.listVersionsById(id)) {
    const blob = (await fs.readVersionById(id, vid))?.snapshot.blob;
    if (blob instanceof Blob) starts.push(await blob.slice(0, 3).text());
  }
  return starts;
}

/** Makes the file at `path` a large one, which begins with `text`. */
async function makeLarge(path: string, text: string): Promise<void> {
  await writeFile(path, text);
  await truncate(path, LARGE);
}

test("a large file is kept as a clone, read from it, and put back", async () => {
  await restart({ clones: copying() });
  const path = join(docs, "disk.img");
  await makeLarge(path, "large");
  await fs.writeText(path, "small");
  const id = await idOf(path);
  const [version] = await fs.listVersionsById(id);
  expect(version?.size).toBe(LARGE);
  expect(await cloned()).toHaveLength(1);
  const snapshot = (await fs.readVersionById(id, version?.vid ?? 0))?.snapshot;
  const blob = snapshot?.blob;
  expect(blob instanceof Blob && (await blob.slice(0, 5).text())).toBe("large");
  // (What the file holds now is kept first, and may push out what is put back.)
  await fs.restoreVersionById(id, version?.vid ?? 0);
  expect((await stat(path)).size).toBe(LARGE);
  expect((await readFile(path)).subarray(0, 5).toString()).toBe("large");
  expect(await idOf(path)).toBe(id);
  expect((await fs.listVersionsById(id)).map(({ size }) => size)).toContain(5);
  await fs.clearVersionsById(id);
  await stop();
  expect(await cloned()).toEqual([]);
  expect(told).toEqual([]);
  start();
});

test("a large file that is only opened and closed leaves no clone behind", async () => {
  await restart({ clones: copying(0) });
  const path = join(docs, "disk.img");
  await makeLarge(path, "large");
  const session = await fs.beginSession(path, { app: "page" });
  await session.end();
  const versions = await fs.listVersions(path);
  await stop();
  expect(await cloned()).toHaveLength(versions.length);
  start();
});

test("a change another program made to a large file is kept", async () => {
  await restart({ clones: copying(0) });
  const path = join(docs, "disk.img");
  await makeLarge(path, "one");
  await fs.checkpoint(path);
  await makeLarge(path, "two");
  await fs.checkpoint(path);
  expect(await startsOf(path)).toEqual(["two", "one"]);
});

test("what a large file was before stays when its window closes, or it is renamed", async () => {
  const path = join(docs, "disk.img");
  await restart({ clones: sharingWith(() => path) });
  await makeLarge(path, "one");
  const session = await fs.beginSession(path, { app: "page" });
  await saveLarge(path, "two");
  await session.end();
  expect(await startsOf(path)).toEqual(["two", "one"]);
  // One earlier version is what there is room for.
  const next = await fs.beginSession(path, { app: "page" });
  await saveLarge(path, "six");
  await next.end();
  expect(await startsOf(path)).toEqual(["six", "two"]);
  expect(told).toEqual([]);

  const other = join(docs, "other.img");
  const renamed = join(docs, "renamed.img");
  let now = other;
  await restart({ clones: sharingWith(() => now) });
  await makeLarge(other, "one");
  await saveLarge(other, "two");
  await fs.rename(other, renamed);
  now = renamed;
  expect(await startsOf(renamed)).toEqual(["two", "one"]);
});

test("a clone is unlocked, and is none when that changes what it holds", async () => {
  const path = join(docs, "disk.img");
  await writeFile(path, "locked");
  const unlocked: string[] = [];
  const clonesWith = (unlock: (at: string) => void) =>
    realFileClones(CLONES(), {
      clone: (from, to) => copyFile(from, to),
      space: () => Promise.resolve(null),
      unlock,
    });
  const name = await clonesWith((at) => unlocked.push(at)).take(path);
  expect(unlocked).toEqual([join(CLONES(), name ?? "")]);
  expect(await cloned()).toEqual([name ?? ""]);
  expect(
    await clonesWith((at) => {
      truncateSync(at, 0);
    }).take(path),
  ).toBeNull();
  expect(await cloned()).toEqual([name ?? ""]);
});

test.if(process.platform === "darwin")(
  "the clone of a locked file is not locked, and keeps its other flags",
  async () => {
    // (Without the flag of a compressed file, its clone would be empty.)
    const path = join(docs, "a.txt");
    await writeFile(path, "text");
    const run = (...command: string[]) => Bun.spawnSync(command).stdout.toString().trim();
    const flags = (at: string) => run("stat", "-f", "%Sf", at);
    run("chflags", "uchg,hidden", path);
    try {
      expect(flags(path)).toBe("uchg,hidden");
      const clones = realFileClones(CLONES(), {
        clone: async (from, to) => {
          await copyFile(from, to);
          run("chflags", "uchg,hidden", to);
        },
        space: bunFileSpace(),
        unlock: bunFileUnlock(),
      });
      const name = (await clones.take(path)) ?? "";
      expect(flags(clones.pathOf(name))).toBe("hidden");
      expect(await readFile(clones.pathOf(name), "utf8")).toBe("text");
      await clones.remove(name);
      expect(await cloned()).toEqual([]);
    } finally {
      run("chflags", "nouchg", path);
    }
  },
);

test("a clone that cannot be deleted does not end the look after all files", async () => {
  const real = copying(0);
  const clones = {
    ...real,
    remove: (name: string) =>
      name === "locked" ? Promise.reject(new Error("EPERM")) : real.remove(name),
  };
  const program = { clones, sweep: { afterMs: 0 } };
  await restart(program);
  const path = join(docs, "disk.img");
  await makeLarge(path, "large");
  await fs.checkpoint(path);
  await writeFile(join(CLONES(), "locked"), "x");
  await writeFile(join(CLONES(), "open"), "x");
  setSystemTime(Date.now() + 2 * HOUR);
  await restart(program);
  await swept;
  const left = await cloned();
  expect(left).toContain("locked");
  expect(left).not.toContain("open");
  expect(await fs.listVersions(path)).toHaveLength(1);
});

test("a clone counts by what it holds, and nothing while the file has it all", async () => {
  await restart({ clones: copying(0) });
  const path = join(docs, "disk.img");
  await makeLarge(path, "large");
  await fs.checkpoint(path);
  expect(await historyUsage()).toMatchObject({ bytes: 0, files: [{ versions: 1 }] });
  // The file is another by now, and shares nothing.
  await writeFile(path, "small");
  expect((await historyUsage())?.bytes).toBeGreaterThan(LARGE - 10);
});

test("a clone over the limit goes, pushes no other out, and that is said once", async () => {
  const program = { clones: copying(), cap: 70_000 };
  await restart(program);
  const [path, other] = [join(docs, "disk.img"), join(docs, "a.txt")];
  await writeFile(other, "old");
  await fs.writeText(other, "new");
  for (const text of ["one", "two"]) {
    await makeLarge(path, "large");
    await fs.writeText(path, text);
    await restart(program);
  }
  expect(await readFile(path, "utf8")).toBe("two");
  expect((await fs.listVersions(path)).filter(({ size }) => size === LARGE)).toEqual([]);
  expect(await kept(other)).toEqual(["old"]);
  expect(await cloned()).toEqual([]);
  expect(told).toEqual(["“disk.img” is too large to keep its earlier version."]);
});

test.each([
  ["nothing clones", () => ({})],
  ["the disk refuses to clone", () => ({ clones: refusing() })],
])("where %s a large file is saved, and that nothing is kept is said once", async (_, make) => {
  const program = make();
  await restart(program);
  const [path, other] = [join(docs, "disk.img"), join(docs, "other.img")];
  for (const text of ["one", "two"]) {
    await makeLarge(path, "large");
    await fs.writeText(path, text);
    expect(await readFile(path, "utf8")).toBe(text);
    await restart(program);
  }
  expect((await fs.listVersions(path)).filter(({ size }) => size === LARGE)).toEqual([]);
  // A new file replaced nothing.
  await fs.writeText(join(docs, "new.txt"), "new");
  await makeLarge(other, "large");
  await fs.writeText(other, "small");
  await restart(program);
  expect(await cloned()).toEqual([]);
  const none = (name: string) => `“${name}” is too large to keep its earlier version.`;
  expect(told).toEqual([none("disk.img"), none("other.img")]);
});

test("a clone that a stopped program left goes, and those that are versions stay", async () => {
  const program = { clones: copying(0), sweep: { afterMs: 0 } };
  await restart(program);
  const path = join(docs, "disk.img");
  await makeLarge(path, "large");
  await fs.checkpoint(path);
  await writeFile(join(CLONES(), "left"), "x");
  await restart(program);
  await swept;
  // (It may be one that another program is making.)
  expect(await cloned()).toContain("left");
  setSystemTime(Date.now() + 2 * HOUR);
  await restart(program);
  await swept;
  expect(await cloned()).toHaveLength(1);
  expect(await fs.listVersions(path)).toHaveLength(1);
});

test("a save of another Yore program is not another program's change", async () => {
  const path = join(docs, "a.txt");
  await fs.writeText(path, "one");
  await restart({ app: "page" });
  await fs.writeText(path, "two");
  await restart({ app: "text" });
  await fs.checkpoint(path);
  expect(await kept(path)).toEqual(["two", "one"]);
  const apps = (await fs.listSessions(path)).map(({ app }) => app);
  expect(apps.sort()).toEqual(["page", "text"]);
});

// ── Room ─────────────────────────────────────────────────────────────
function noise(bytes: number): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(Math.ceil((bytes * 3) / 4)))).toString(
    "base64",
  );
}

test("when all versions are too large together the oldest go, and it is said", async () => {
  const cap = 70_000;
  await restart({ cap });
  const [a, b] = [join(docs, "a.txt"), join(docs, "b.txt")];
  const begun = Date.now();
  for (const [i, path] of [a, a, b].entries()) {
    setSystemTime(begun + i * 1000);
    await fs.writeText(path, noise(40_000));
    await fs.checkpoint(path);
    // The size is looked at now and then: the next program looks at once.
    await restart({ cap });
  }
  expect(await kept(a)).toHaveLength(1);
  expect(await kept(b)).toHaveLength(1);
  expect(await versionsNotice(await idOf(a))).toContain("Older versions were deleted");
  expect(await versionsNotice(await idOf(b))).toBeNull();
});

test("named versions are beside the limit, and push no others out", async () => {
  const cap = 70_000;
  await restart({ cap });
  const [a, b] = [join(docs, "a.txt"), join(docs, "b.txt")];
  await fs.writeText(b, noise(40_000));
  await fs.checkpoint(b);
  await fs.writeText(a, noise(120_000));
  await fs.checkpoint(a, { label: "Mine" });
  await restart({ cap });
  await fs.writeText(a, noise(1000));
  await fs.checkpoint(a);
  expect(await kept(a)).toHaveLength(2);
  expect(await kept(b)).toHaveLength(1);
  const usage = await historyUsage();
  expect(usage?.bytes).toBeLessThan(cap);
  expect(usage?.namedBytes).toBeGreaterThan(cap);
  expect(await versionsNotice(await idOf(b))).toBeNull();
});

test("the space that must stay free is 5 % of the disk, from 1 GB to 10 GB", () => {
  expect([8, 20, 100, 200, 926, 4000].map((total) => leastFree(total * GB) / GB)).toEqual([
    1, 1, 5, 10, 10, 10,
  ]);
});

test("an almost full disk gets no new versions, and that is said once", async () => {
  const path = join(docs, "a.txt");
  await fs.writeText(path, "one");
  await fs.checkpoint(path);
  // (Less than a twentieth.)
  for (let i = 0; i < 2; i++) {
    await restart({ free: 4 * GB });
    await fs.writeText(path, `two ${String(i)}`);
    expect(await refusal(fs.checkpoint(path))).toBe("ENOSPC");
  }
  expect(told).toHaveLength(1);
  expect(await versionsNotice(await idOf(path))).toBe(told[0] ?? "");
  expect(await kept(path)).toEqual(["one"]);
  await restart();
  await fs.checkpoint(path);
  expect(await kept(path)).toEqual(["two 1", "one"]);
  expect(await versionsNotice(await idOf(path))).toBeNull();
});

test("a disk at the limit is not said to be full again with every file", async () => {
  const path = join(docs, "a.txt");
  await fs.writeText(path, "one");
  // (5 GB must be free.)
  for (const [free, low, times] of [
    [4.9, true, 1],
    [5.1, true, 1],
    [4.9, true, 1],
    [6.3, false, 1],
    [5.1, false, 1],
    [4.9, true, 2],
  ] as const) {
    await restart({ free: free * GB });
    await fs.listVersions(path);
    const full = (await versionsNotice(await idOf(path))) !== null;
    expect([free, full, told.length]).toEqual([free, low, times]);
  }
});

// ── A save is a save ─────────────────────────────────────────────────
test("a store that is broken lets every save through, is left as it is, and says so", async () => {
  await stop();
  const database = DATABASE();
  await rm(database, { force: true });
  await mkdir(dirname(database), { recursive: true });
  await writeFile(
    database,
    "this is not a database, but somebody's bytes all the same ".repeat(20),
  );
  const before = await readFile(database);
  start();
  const path = join(docs, "a.txt");
  await fs.writeText(path, "1");
  await fs.writeText(path, "2");
  expect(await readFile(path, "utf8")).toBe("2");
  expect(await fs.listVersions(path)).toEqual([]);
  expect(await versionsNotice(await idOf(path))).toContain("No new versions are kept");
  expect(await refusal(fs.checkpoint(path))).toBe("EIO");
  await stop();
  expect(await readFile(database)).toEqual(before);
  await rm(database);
  start();
});

test("a store that never answers holds up no save", async () => {
  await stop();
  const never = new Promise<never>(() => {});
  start({
    store: {
      owner: "here",
      run: () => never,
      alive: () => never,
      dispose: () => Promise.resolve(),
    },
  });
  const path = join(docs, "a.txt");
  for (const text of ["1", "2", "3"]) await fs.writeText(path, text);
  expect(await fs.readText(path)).toBe("3");
  // Its end waits for the last versions, but not for ever.
  await stop();
  start();
}, 20_000);

for (const [version, older] of [
  [1, "ALTER TABLE files DROP COLUMN gone; ALTER TABLE files DROP COLUMN gone_day"],
  // (What it found to be gone may have been there.)
  [2, "UPDATE files SET gone = 1; ALTER TABLE files DROP COLUMN gone_day"],
  [3, "UPDATE files SET gone = NULL"],
] as const)
  test(`a store of version ${String(version)} is read, and goes on`, async () => {
    const path = join(docs, "a.txt");
    await fs.writeText(path, "one");
    await fs.checkpoint(path);
    await stop();
    const database = bunSqliteFileHost.open(DATABASE(), { create: false });
    if (version < 3) database.exec("DROP TABLE days");
    database.exec(
      `${older}; ALTER TABLE files DROP COLUMN told; ALTER TABLE versions DROP COLUMN clone;
       ALTER TABLE versions DROP COLUMN held; PRAGMA user_version=${String(version)}`,
    );
    database.close();
    const store = createSqliteVersionStore(DATABASE(), bunSqliteFileHost);
    expect(await store.run((tx) => tx.files())).toMatchObject([
      { path, goneAt: null, goneDays: 0 },
    ]);
    await store.dispose();
    start();
    expect(await kept(path)).toEqual(["one"]);
    expect((await historyUsage())?.files).toHaveLength(1);
  });

test("a program that ended in the middle leaves nothing half kept", async () => {
  const path = join(docs, "a.txt");
  await fs.writeText(path, "x");
  const id = await idOf(path);
  await stop();
  const database = DATABASE();
  const store = createSqliteVersionStore(database, bunSqliteFileHost);
  await store.run(async (tx) => {
    await tx.addVersion({
      recordId: id,
      ts: 1,
      size: 1,
      snapshot: { id, type: "file", modifiedAt: 1 },
    });
  });
  await store.dispose();
  start();
  expect(await fs.listVersions(path)).toEqual([]);
  // It looks after five seconds.
  await Bun.sleep(7500);
  await stop();
  const later = createSqliteVersionStore(database, bunSqliteFileHost);
  expect(await later.run((tx) => tx.unfinished())).toEqual([]);
  await later.dispose();
  start();
}, 15_000);
