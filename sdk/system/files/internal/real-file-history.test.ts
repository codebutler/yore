// The versions of real files, on a real disk and over the store the desktop
// has: what is kept, whose it is, what another program does to it, and that a
// save is a save whatever becomes of its history.

import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import {
  appendFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bunRealFileAttributes } from "../../../platform/native/real-file-attributes.ts";
import { bunRealFileOperations } from "../../../platform/native/real-files.ts";
import { bunSqliteFileHost } from "./backends/bun-sqlite-host.ts";
import { createSqliteVersionStore } from "./backends/sqlite-versions.ts";
import type { FileSystemHost } from "./files-binding.ts";
import { createRealFileVersions } from "./real-file-history.ts";
import { createSqliteRealFileRecords } from "./real-file-records.ts";
import { createRealFileSystem } from "./real-file-system.ts";
import { bindRealFileVersions, versionsNotice } from "./real-file-versions.ts";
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
}

/** Where an inode is, by looking at every file there is. */
async function findInode(device: number, inode: number): Promise<string | null> {
  for (const name of await readdir(root, { recursive: true })) {
    const path = join(root, name);
    const info = await stat(path).catch(() => null);
    if (info?.dev === device && info.ino === inode) return path;
  }
  return null;
}

/** A Yore program begins, over the files and stores of every other. */
function start({ app = "text", cap, store }: Program = {}): void {
  const records = createSqliteRealFileRecords(join(root, "files.sqlite3"), bunSqliteFileHost);
  const release = bindRealFileVersions(
    createRealFileVersions({
      store: store ?? createSqliteVersionStore(join(root, "versions.sqlite3"), bunSqliteFileHost),
      source: app,
      ...(cap === undefined ? {} : { cap }),
    }),
  );
  fs = createRealFileSystem({
    ops: {
      ...bunRealFileOperations(findInode, {
        attributes: bunRealFileAttributes(),
        watchPath: (_path, _options, listener) => {
          heard = (name) => {
            listener("change", name);
          };
          return { close() {}, on() {} };
        },
      }),
      homeDirectory: () => root,
    },
    appDataRoot: join(root, "data"),
    records,
  });
  stop = async () => {
    await release();
    records.close();
  };
}

async function restart(program?: Program): Promise<void> {
  await stop();
  start(program);
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "yore-history-")));
  docs = join(root, "Documents");
  await mkdir(docs);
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
  expect(Bun.file(join(root, "versions.sqlite3")).size).toBeLessThan(4 * 1024 * 1024);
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

test("the history goes on when another program replaced the file while no Yore ran", async () => {
  const path = join(docs, "a.txt");
  await fs.writeText(path, "mine");
  const first = await idOf(path);
  await fs.checkpoint(path);
  await stop();
  await saveElsewhere(path, "theirs");
  start();
  expect(await idOf(path)).not.toBe(first);
  await fs.writeText(path, "mine again");
  expect(await kept(path)).toEqual(["theirs", "mine"]);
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
  expect(await versionsNotice(await idOf(a))).toContain("Older versions were let go");
  expect(await versionsNotice(await idOf(b))).toBeNull();
});

test("named versions are never let go: when they fill the space, nothing new is kept", async () => {
  await restart({ cap: 50_000 });
  const path = join(docs, "a.txt");
  await fs.writeText(path, noise(60_000));
  await fs.checkpoint(path, { label: "Mine" });
  await restart({ cap: 50_000 });
  await fs.writeText(path, noise(30_000));
  expect(await refusal(fs.checkpoint(path))).toBe("ENOSPC");
  const versions = await fs.listVersions(path);
  expect(versions.map(({ label }) => label)).toEqual(["Mine"]);
  expect(await versionsNotice(await idOf(path))).toContain("the named versions fill the space");
  await fs.labelVersion(path, versions[0]?.vid ?? 0, "");
  await fs.checkpoint(path);
  expect(await versionsNotice(await idOf(path))).toContain("Older versions were let go");
});

// ── A save is a save ─────────────────────────────────────────────────
test("a store that is broken lets every save through, is left as it is, and says so", async () => {
  await stop();
  const database = join(root, "versions.sqlite3");
  await rm(database, { force: true });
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

test("a program that ended in the middle leaves nothing half kept", async () => {
  const path = join(docs, "a.txt");
  await fs.writeText(path, "x");
  const id = await idOf(path);
  await stop();
  const database = join(root, "versions.sqlite3");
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
  await Bun.sleep(5500);
  await stop();
  const later = createSqliteVersionStore(database, bunSqliteFileHost);
  expect(await later.run((tx) => tx.unfinished())).toEqual([]);
  await later.dispose();
  start();
}, 15_000);
