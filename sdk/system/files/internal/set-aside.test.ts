// What becomes of files another program deleted or wrote over: on a real disk,
// with a Trash that is a folder and the store of versions the desktop has.
import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { bindFilePanelHost } from "../../../platform/file-panels.ts";
import { withinFolders } from "../../../platform/native/open-folders.ts";
import { bunRealFileOperations } from "../../../platform/native/real-files.ts";
import { createWorkContext } from "../../../platform/native/work-context.ts";
import { bindRealFileOperations } from "../../../platform/real-files.ts";
import { bindCallingContext } from "../../program/internal/calling.ts";
import { bunSqliteFileHost } from "./backends/bun-sqlite-host.ts";
import { createSqliteVersionStore } from "./backends/sqlite-versions.ts";
import { bindFileSystem, type FileSystemHost } from "./files-binding.ts";
import { createRealFileVersions } from "./real-file-history.ts";
import { createSqliteRealFileRecords } from "./real-file-records.ts";
import { createRealFileSystem } from "./real-file-system.ts";
import { bindRealFileVersions } from "./real-file-versions.ts";
import { ASIDE_PREFIX, createSettler, type SetAside } from "./set-aside.ts";

const HOUR = 60 * 60 * 1000;

let root = "";
let docs = "";
let fs: FileSystemHost;
let stop: () => Promise<void>;
let hasTrash = true;
/** Where what is in the Trash came from. */
let trashed = new Map<string, string>();

async function findInode(device: number, inode: number): Promise<string | null> {
  for (const name of await readdir(root, { recursive: true })) {
    const path = join(root, name);
    const info = await stat(path).catch(() => null);
    if (info?.dev === device && info.ino === inode) return path;
  }
  return null;
}

afterAll(bindCallingContext(createWorkContext()));
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "yore-aside-")));
  docs = join(root, "Documents");
  await mkdir(docs);
  await mkdir(join(root, "Trash"));
  hasTrash = true;
  trashed = new Map();
  const ops = {
    ...bunRealFileOperations(findInode, {
      within: withinFolders,
      watchPath: () => ({ close() {}, on() {} }),
    }),
    homeDirectory: () => root,
    space: () => Promise.resolve({ free: 50 * 1024 ** 3, total: 100 * 1024 ** 3 }),
  };
  const records = createSqliteRealFileRecords(join(root, "files.sqlite3"), bunSqliteFileHost);
  const releases = [
    bindRealFileOperations(ops),
    bindFilePanelHost({
      embeddable: false,
      pick: () => Promise.resolve(null),
      async trash(path, at = path) {
        if (!hasTrash) throw new Error("no Trash");
        const taken = await readdir(join(root, "Trash"));
        const name = taken.includes(basename(path)) ? `${basename(path)} 2` : basename(path);
        await rename(at, join(root, "Trash", name));
        trashed.set(name, path);
        return join(root, "Trash", name);
      },
    }),
  ];
  const closeVersions = bindRealFileVersions(
    createRealFileVersions({
      store: createSqliteVersionStore(join(root, "history/versions.sqlite3"), bunSqliteFileHost),
      source: "test",
      tell: () => {},
    }),
  );
  fs = createRealFileSystem({
    closed: { yore: [] },
    ops,
    appDataRoot: join(root, "data"),
    records,
    folders: { trash: join(root, "Trash") },
  });
  const unbind = bindFileSystem(fs);
  stop = async () => {
    unbind();
    await closeVersions();
    for (const release of releases) release();
    records.close();
  };
});
afterEach(async () => {
  await stop();
  await rm(root, { recursive: true, force: true });
});

/** A file last written `ago` milliseconds ago. */
async function put(path: string, text: string, ago = HOUR): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
  const then = new Date(Date.now() - ago);
  await utimes(path, then, then);
}

let made = 0;
/** What an engine does with a file, and the files that are part of it, instead
 *  of deleting them. */
async function setAside(path: string, more: Partial<SetAside> = {}, parts: string[] = []) {
  const folder = join(dirname(path), `${ASIDE_PREFIX}${String(++made)}`);
  await mkdir(folder);
  for (const part of [basename(path), ...parts]) {
    await mkdir(dirname(join(folder, part)), { recursive: true });
    await rename(join(dirname(path), part), join(folder, part));
  }
  return { path, folder, ...more };
}

const settled = async (...items: SetAside[]) => {
  const failed: SetAside[] = [];
  const settler = createSettler({ waitMs: 20, failed: (item) => failed.push(item) });
  for (const item of items) settler.add(item);
  await settler.over();
  return failed;
};

async function versions(path: string): Promise<string[]> {
  const id = (await fs.stat(path))?.id ?? "";
  const texts: string[] = [];
  for (const { vid } of await fs.listVersionsById(id)) {
    const snapshot = (await fs.readVersionById(id, vid))?.snapshot;
    const blob = snapshot?.blob;
    const other = blob instanceof Blob ? await blob.text() : "?";
    texts.push(typeof snapshot?.body === "string" ? snapshot.body : other);
  }
  return texts;
}
const inTrash = async () => (await readdir(join(root, "Trash"))).sort();
const left = async (folder = docs) =>
  (await readdir(folder)).filter((name) => name.startsWith(ASIDE_PREFIX));

test("a file that comes back under its name was saved: the old one is a version", async () => {
  const path = join(docs, "Letter");
  await fs.writeText(path, "first");
  await fs.checkpoint(path, { label: "Sent" });
  await put(path, "old");
  const item = await setAside(path);
  await put(path, "new", 0);
  expect(await settled(item)).toEqual([]);
  expect(await readFile(path, "utf8")).toBe("new");
  // Those the old one had came with it.
  expect((await versions(path)).sort()).toEqual(["first", "old"]);
  expect(await inTrash()).toEqual([]);
  expect(await left()).toEqual([]);
});

test("one renamed before it was deleted is a version of what has its name now", async () => {
  const path = join(docs, "Letter");
  await put(join(docs, "Letter.bak"), "old");
  const item = await setAside(join(docs, "Letter.bak"), { formerly: [path] });
  await put(path, "new", 0);
  await settled(item);
  expect(await versions(path)).toEqual(["old"]);
  expect(await inTrash()).toEqual([]);
});

test("a name that stays free: the file and its parts go to the Trash", async () => {
  const path = join(docs, "Letter");
  await put(path, "text");
  await put(join(docs, "%Letter"), "resources");
  await put(join(docs, ".finf/Letter"), "info");
  await settled(await setAside(path, {}, ["%Letter", ".finf/Letter"]));
  expect(await inTrash()).toEqual(["%Letter", "Letter", "Letter 2"]);
  expect(trashed.get("Letter")).toBe(path);
  expect(trashed.get("%Letter")).toBe(join(docs, "%Letter"));
  expect(await left()).toEqual([]);
});

test("a file made a moment before was the program's own; one half written is not", async () => {
  const passing = join(docs, "Temp");
  await put(passing, "scratch");
  await settled(await setAside(passing, { madeAgoMs: 2000 }));
  expect(await inTrash()).toEqual([]);

  const path = join(docs, "Letter");
  await put(path, "whole");
  const item = await setAside(path, { madeAgoMs: 2000 });
  await put(path, "", 0);
  const settler = createSettler();
  settler.add(item);
  settler.cutShort(path);
  await settler.over();
  expect(await inTrash()).toEqual(["Letter"]);
});

test("a file is looked at once nothing changes it any more", async () => {
  const path = join(docs, "Letter");
  await put(path, "old");
  const item = await setAside(path);
  const settler = createSettler({ waitMs: 300 });
  settler.add(item);
  await Bun.sleep(150);
  await put(path, "half", 0);
  await Bun.sleep(200);
  expect(await left()).toHaveLength(1);
  settler.whole(path);
  await Bun.sleep(100);
  expect(await left()).toEqual([]);
  expect(await versions(path)).toEqual(["old"]);
  await settler.stop();
});

test("a copy is a version, and never comes to the Trash while its file is there", async () => {
  const path = join(docs, "Letter");
  await put(path, "old");
  const folder = join(docs, `${ASIDE_PREFIX}copy`);
  await put(join(folder, "Letter"), "old");
  await put(path, "new", 0);
  const settler = createSettler();
  settler.add({ path, folder, copy: true });
  // It was given another name before it was closed.
  const now = join(docs, "Letter to Ada");
  await rename(path, now);
  settler.closed(folder, now);
  await settler.over();
  expect(await versions(now)).toEqual(["old"]);
  expect(await inTrash()).toEqual([]);
  expect(await left()).toEqual([]);
});

test("a folder goes to the Trash with what was deleted from it just before", async () => {
  const folder = join(docs, "Trip");
  await put(join(folder, "Plan"), "plan");
  await put(join(folder, "Maps/North"), "north");
  const plan = await setAside(join(folder, "Plan"));
  const north = await setAside(join(folder, "Maps/North"));
  const maps = await setAside(join(folder, "Maps"));
  const trip = await setAside(folder);
  expect(await settled(plan, north, maps, trip)).toEqual([]);
  expect(await inTrash()).toEqual(["Trip"]);
  const names = await readdir(join(root, "Trash/Trip"), { recursive: true });
  expect(names.sort()).toEqual(["Maps", "Maps/North", "Plan"]);
  expect(await left()).toEqual([]);
});

test("what is set aside goes along with its folder, and is settled there", async () => {
  const folder = join(docs, "Trip");
  const [plan, note, list] = [join(folder, "Plan"), join(folder, "Note"), join(folder, "List")];
  await put(plan, "old plan");
  await put(note, "note");
  await put(list, "new list", 0);
  const copy = join(folder, `${ASIDE_PREFIX}copy`);
  await put(join(copy, "List"), "old list");
  const settler = createSettler();
  settler.add(await setAside(plan));
  settler.add(await setAside(note));
  settler.add({ path: list, folder: copy, copy: true });
  await put(plan, "new plan", 0);
  // The program tells it, and calls the copy by the folder it had.
  const now = join(docs, "Archive/Rome");
  await mkdir(dirname(now));
  await rename(folder, now);
  settler.moved(folder, now);
  settler.closed(copy, join(now, "List"));
  expect(await settler.over()).toBe(true);
  expect(await versions(join(now, "Plan"))).toEqual(["old plan"]);
  expect(await versions(join(now, "List"))).toEqual(["old list"]);
  expect(await inTrash()).toEqual(["Note"]);
  expect(trashed.get("Note")).toBe(join(now, "Note"));
  expect(await left(now)).toEqual([]);
});

test("a list of moves that lead nowhere does not make more and more of it", async () => {
  const path = join(docs, "a/Letter");
  await put(path, "letter");
  const item = await setAside(path);
  const settler = createSettler();
  settler.add(item);
  const [a, b] = [join(docs, "a"), join(docs, "b")];
  for (let n = 0; n < 40; n++) {
    settler.moved(a, `${b}/${String(n)}`);
    settler.moved(b, a);
    settler.moved(`${a}/${String(n)}`, a);
    settler.moved(a, `${a}/${String(n)}`);
  }
  expect(await settler.over()).toBe(true);
  expect(trashed.get("Letter")).toBe(path);
});

test("a folder around it that got another name, and nobody told, is found", async () => {
  const folder = join(docs, "Trip/Rome");
  await put(join(folder, "Plan"), "plan");
  await mkdir(join(docs, "Another"));
  const item = await setAside(join(folder, "Plan"));
  await rename(join(docs, "Trip"), join(docs, "Travels"));
  expect(await settled(item)).toEqual([]);
  expect(await inTrash()).toEqual(["Plan"]);
  expect(trashed.get("Plan")).toBe(join(docs, "Travels/Rome/Plan"));
  expect(await left(join(docs, "Travels/Rome"))).toEqual([]);
});

test("it is found among folders that cannot be looked into", async () => {
  const folder = join(docs, "Trip/Rome");
  await put(join(folder, "Plan"), "plan");
  // A file in each, where the way to what is looked for goes on. (Nothing says in
  // which order they come.)
  for (const name of ["Alps", "Berlin", "Lisbon", "Uppsala", "Vienna", "York"])
    await put(join(docs, name, "Rome"), "no folder");
  const item = await setAside(join(folder, "Plan"));
  await rename(join(docs, "Trip"), join(docs, "Travels"));
  expect(await settled(item)).toEqual([]);
  expect(await inTrash()).toEqual(["Plan"]);
  expect(await left(join(docs, "Travels/Rome"))).toEqual([]);
});

test("it is not looked for where the program may not write", async () => {
  const path = join(docs, "Trip/Plan");
  await put(path, "plan");
  const item = await setAside(path);
  await rename(join(docs, "Trip"), join(docs, "Private"));
  const settler = createSettler({ allows: (at) => !at.startsWith(join(docs, "Private")) });
  settler.add(item);
  await settler.over();
  expect(await inTrash()).toEqual([]);
  expect(await left(join(docs, "Private"))).toHaveLength(1);
});

test("without a Trash the file stays where it is, and that is told", async () => {
  hasTrash = false;
  const path = join(docs, "Letter");
  await put(path, "text");
  const item = await setAside(path);
  expect(await settled(item)).toEqual([item]);
  expect(await readFile(join(item.folder, "Letter"), "utf8")).toBe("text");
});

test("a link leads nowhere, and only a folder for this is looked into", async () => {
  const secret = join(root, "secret");
  await put(join(secret, "Letter"), "secret");
  const folder = join(docs, `${ASIDE_PREFIX}link`);
  await symlink(secret, folder);
  const path = join(docs, "Letter");
  await settled({ path, folder }, { path: join(secret, "Letter"), folder: secret });
  expect(await readFile(join(secret, "Letter"), "utf8")).toBe("secret");
  expect(await inTrash()).toEqual([]);

  // A link that has the name is not the file that was saved.
  await put(path, "text");
  const item = await setAside(path);
  await symlink(join(secret, "Letter"), path);
  await settled(item);
  expect(await inTrash()).toEqual(["Letter"]);
  expect(await versions(join(secret, "Letter"))).toEqual([]);
});

test("what the program put with the file reaches no place it may not write to", async () => {
  const kept = join(docs, "private");
  await put(join(kept, "Key"), "key");
  await put(join(docs, "._Letter"), "not for it");
  const path = join(docs, "Letter");
  await put(path, "old");
  const item = await setAside(path);
  for (const [part, text] of [
    ["private/Key", "made up"],
    ["private/New", "made up too"],
    ["private/Letter", "and this"],
    ["._Letter", "nor this"],
  ] as const)
    await put(join(item.folder, part), text);
  // The file is there again, so what is a part of it would be a version.
  await put(path, "new", 0);

  const settler = createSettler({
    allows: (at) => at !== join(docs, "._Letter") && !at.startsWith(kept),
  });
  settler.add(item);
  await settler.over();
  expect(await versions(path)).toEqual(["old"]);
  for (const [at, text] of [
    [join(kept, "Key"), "key"],
    [join(docs, "._Letter"), "not for it"],
  ] as const) {
    expect(await readFile(at, "utf8")).toBe(text);
    expect(await versions(at)).toEqual([]);
  }
  // All of it is in the Trash, and Put Back leads beside the file or to it.
  expect([...trashed.values()].sort()).toEqual(
    [join(docs, "Key"), join(docs, "New"), path, path].sort(),
  );
  expect(await left()).toEqual([]);
});

test("a file the program may not write to is neither moved nor given a version", async () => {
  const path = join(docs, "Letter");
  const now = join(docs, "Now");
  await put(path, "old");
  const item = await setAside(path, { formerly: [now] });
  await put(now, "another", 0);
  const settler = createSettler({ allows: (at) => at !== now });
  settler.add(item);
  await settler.over();
  expect(await versions(now)).toEqual([]);
  expect(await inTrash()).toEqual(["Letter"]);

  await put(path, "again");
  const refused = await setAside(path);
  const failed: SetAside[] = [];
  const other = createSettler({ allows: () => false, failed: (one) => failed.push(one) });
  other.add(refused);
  await other.over();
  expect(failed).toEqual([refused]);
  expect(await readFile(join(refused.folder, "Letter"), "utf8")).toBe("again");
});

test("a link among the parts is not followed, and what it leads to stays", async () => {
  const secret = join(root, "secret");
  await put(join(secret, "Letter"), "secret");
  const path = join(docs, "Letter");
  await put(path, "text");
  const item = await setAside(path);
  await symlink(join(secret, "Letter"), join(item.folder, "%Letter"));
  await symlink(secret, join(item.folder, ".rsrc"));
  // They stay where they are, and that is told.
  expect(await settled(item)).toEqual([item]);
  expect(await inTrash()).toEqual(["Letter"]);
  expect(await readdir(secret)).toEqual(["Letter"]);
  expect(await readFile(join(secret, "Letter"), "utf8")).toBe("secret");
});

test("half a copy is no version, and goes", async () => {
  const path = join(docs, "Letter");
  await put(path, "new");
  const folder = join(docs, `${ASIDE_PREFIX}half`);
  await put(join(folder, `${ASIDE_PREFIX}part`), "ha");
  await settled({ path, folder, copy: true });
  expect(await versions(path)).toEqual([]);
  expect(await inTrash()).toEqual([]);
  expect(await left()).toEqual([]);
});

test("a file that was saved a moment ago is the user's, and goes to the Trash", async () => {
  const path = join(docs, "Letter");
  await put(path, "old");
  const old = await setAside(path);
  await put(path, "new", 0);
  const settler = createSettler({ waitMs: 20 });
  settler.add(old);
  settler.whole(path);
  await Bun.sleep(200);
  expect(await versions(path)).toEqual(["old"]);
  settler.add(await setAside(path, { madeAgoMs: 30_000 }));
  expect(await settler.over()).toBe(true);
  expect(await inTrash()).toEqual(["Letter"]);
  expect(await readFile(join(root, "Trash/Letter"), "utf8")).toBe("new");
});

test("of a file that was never closed the copy is kept, as a version or in the Trash", async () => {
  // Of this one no version is ever kept.
  const key = "-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----\n";
  const path = join(docs, "Letter");
  for (const isClosed of [true, false]) {
    await put(path, "half", 0);
    const folder = join(docs, `${ASIDE_PREFIX}copy ${String(isClosed)}`);
    await put(join(folder, "Letter"), key);
    const settler = createSettler();
    settler.add({ path, folder, copy: true });
    if (isClosed) settler.closed(folder, path);
    await settler.over();
    expect(await inTrash()).toEqual(isClosed ? [] : ["Letter"]);
    expect(await left()).toEqual([]);
  }
});

test("what lies beside a deleted folder and is no part of it goes to the Trash too", async () => {
  const path = join(docs, "Trip");
  await put(join(path, "Plan"), "plan");
  const item = await setAside(path);
  await put(join(item.folder, "Other"), "other");
  await put(join(item.folder, ".finf/Trip"), "info");
  expect(await settled(item)).toEqual([]);
  expect(await inTrash()).toEqual(["Other", "Trip"]);
});

test("what is not settled when it is stopped is said to be left", async () => {
  const path = join(docs, "Letter");
  await put(path, "text");
  const item = await setAside(path);
  const settler = createSettler();
  settler.add(item);
  await settler.stop();
  expect(await settler.over()).toBe(false);
  expect(await readFile(join(item.folder, "Letter"), "utf8")).toBe("text");
});

test("two versions of one time and size are both kept, and none twice", async () => {
  const path = join(docs, "Letter");
  const then = new Date(Date.now() - HOUR);
  for (const text of ["aaa", "bbb", "bbb"]) {
    await put(path, text);
    await utimes(path, then, then);
    const item = await setAside(path);
    await put(path, "the new one", 0);
    await settled(item);
  }
  expect((await versions(path)).sort()).toEqual(["aaa", "bbb"]);
});
