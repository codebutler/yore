import { rejection } from "../../../std/testing/promise.ts";
import { required } from "../../../std/testing/required.ts";
import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  bindCallingContext,
  caller,
  callContextUntilWait,
  callingProgram,
  forDesktop,
  forProgram,
  keepCaller,
} from "../../program/internal/calling.ts";
import { makeProgram, type Program } from "../../program/internal/program.ts";
import * as files from "../../files.ts";
import { open as openArchive } from "../../../lib/archive.ts";
import { deleteShare } from "../../sync/internal/store.ts";
import { createNativeSqliteUserFs } from "./backends/native-sqlite-user-fs.ts";
import { closeRecords, isServiceRecord } from "./closed-records.ts";
import {
  bindFileSystem,
  checkMayGive,
  checkMayOpen,
  type FileSystemHost,
} from "./files-binding.ts";
import { createVfsInstance, type VfsInstance } from "./vfs-instance.ts";

// As in a browser: files of Yore's own, and a program known until it waits.
afterAll(bindCallingContext(callContextUntilWait()));

const FOLDER = "/Home/Library/sync/abc";
const RECORD = `${FOLDER}/share.json`;
const KEY = '{"secret":"the key"}';

let directory = "";
let vfs: VfsInstance;
let release = () => {};
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "yore-closed-records-"));
  vfs = createVfsInstance({ userFs: createNativeSqliteUserFs({ rootDirectory: directory }) });
  await vfs.init();
  release = bindFileSystem(vfs);
  for (const folder of ["/Home/Documents", FOLDER, "/Home/Library/gecko/Profile"])
    await files.mkdir(folder);
  await files.write(RECORD, { type: "file", mime: "application/json", body: KEY });
  await files.write("/Home/Library/gecko/Profile/cookies", { type: "file", body: "a login" });
  await files.write("/Home/Documents/letter.txt", { type: "txt", body: "a letter" });
});
afterEach(async () => {
  release();
  await vfs.dispose();
  await rm(directory, { recursive: true, force: true });
});

const script = (more: { shipped?: boolean; trusted?: boolean } = {}): Program =>
  makeProgram({ title: "Script", path: "/Home/Documents", end() {}, ...more });
/** `work` as a script does it. */
const asScript = <T>(work: () => Promise<T>): Promise<T> => forProgram(script(), work);
const refusal = async (work: () => Promise<unknown>): Promise<string> =>
  (await rejection(asScript(work))).message;
const closed = "is Yore's own, and not open to programs";

test("a stranger's program opens no record, however it names it", async () => {
  const { id } = await files.read(RECORD);
  const folderId = (await files.read(FOLDER)).id;
  const letter = await files.read("/Home/Documents/letter.txt");
  const ways: Record<string, () => Promise<unknown>> = {
    read: () => files.read(RECORD),
    readText: () => files.readText(RECORD),
    readBlob: () => files.readBlob(RECORD),
    readURL: () => files.readURL(RECORD),
    readById: () => files.readById(id),
    "among others": () => files.readTexts(["/Home/Documents/letter.txt", RECORD]),
    "with dots": () => files.readText("/Home/Documents/../Library/./sync//abc/share.json"),
    "in Surf's profile": () => files.readText("/Home/Library/gecko/Profile/cookies"),
    "its folder": () => files.list(FOLDER),
    copy: () => files.copy(RECORD, "/Home/Documents/mine.json"),
    "copy of the folder round it": () => files.copy("/Home/Library", "/Home/Documents/mine"),
    move: () => files.move(RECORD, "/Home/Documents/mine.json"),
    rename: () => files.renameById(id, { name: "mine.json" }),
    trash: () => files.moveToTrash("/Home/Library/sync"),
    remove: () => files.remove(FOLDER),
    removeById: () => files.removeById(folderId),
    versions: () => files.listVersions(RECORD),
    versionsById: () => files.listVersionsById(id),
    checkpoint: () => files.checkpoint(RECORD, { label: "mine" }),
    session: () => files.beginSession(RECORD),
    alias: () => files.mkAlias("/Home/Documents/way", RECORD),
    "alias to the folder round it": () => files.mkAlias("/Home/Documents/way", "/Home/Library"),
    "alias by a patch": () =>
      files.patch("/Home/Documents/letter.txt", { type: "alias", target: RECORD }),
    write: () => files.writeText(`${FOLDER}/other.json`, KEY),
    "write into it": () => files.writeText(RECORD, "{}"),
    openWrite: () => files.openWrite(RECORD),
    mkdir: () => files.mkdir("/Home/Library/sync/mine"),
    "move into it": () => files.move("/Home/Documents/letter.txt", `${FOLDER}/share2.json`),
    "move into it by id": () => files.renameById(letter.id, { parentId: folderId }),
    "patch into it": () => files.patchById(letter.id, { parentId: folderId } as never),
  };
  for (const [way, work] of Object.entries(ways))
    expect(`${way}: ${await refusal(work)}`).toContain(closed);
  expect(await files.readText(RECORD)).toBe(KEY);
  expect((await files.list(FOLDER)).map((entry) => entry.name)).toEqual(["share.json"]);
  expect(await files.readText("/Home/Documents/letter.txt")).toBe("a letter");
});

test("what a program is told of a record leaves out what is in it", async () => {
  const { id } = await files.read(RECORD);
  for (const look of [() => files.stat(RECORD), () => files.statById(id)]) {
    const told = await asScript(look);
    expect(told).toMatchObject({ id, name: "share.json", type: "file" });
    expect(JSON.stringify(told)).not.toContain("the key");
  }
  // An alias the user made is followed no further.
  await files.mkAlias("/Home/Documents/way", RECORD);
  const led = await asScript(() => files.resolveAlias("/Home/Documents/way"));
  expect(JSON.stringify(led)).not.toContain("the key");
  // The folder round the records still shows that they are there.
  expect((await asScript(() => files.list("/Home/Library"))).map((entry) => entry.name)).toContain(
    "sync",
  );
});

test("the desktop, its own programs and those that come with it go on as before", async () => {
  expect(await files.readText(RECORD)).toBe(KEY);
  for (const program of [script({ trusted: true }), script({ shipped: true })]) {
    expect(await forProgram(program, () => files.readText(RECORD))).toBe(KEY);
    expect((await forProgram(program, () => files.list(FOLDER))).length).toBe(1);
  }
  // What the desktop does within a program's call is its own.
  expect(await asScript(() => forDesktop(() => files.readText(RECORD)))).toBe(KEY);
});

test("a program's other files are its own to use", async () => {
  await asScript(() => files.writeText("/Home/Documents/a.txt", "one"));
  await asScript(() => files.move("/Home/Documents/a.txt", "/Home/Documents/b.txt"));
  await asScript(() => files.copy("/Home/Documents/b.txt", "/Home/Documents/c.txt"));
  expect(await asScript(() => files.readText("/Home/Documents/c.txt"))).toBe("one");
  const trashed = await asScript(() => files.moveToTrash("/Home/Documents/c.txt"));
  expect(await asScript(() => files.restoreFromTrash(trashed))).toBe("/Home/Documents/c.txt");
  // An app folder whose name only begins like a service's.
  await asScript(() => files.mkdir("/Home/Library/sync-notes"));
  await asScript(() => files.writeText("/Home/Library/sync-notes/a.txt", "mine"));
});

test("in the Trash a record is judged by where it came from", async () => {
  for (const [thrown, inside] of [
    [FOLDER, "/share.json"],
    ["/Home/Library/sync", "/abc/share.json"],
  ] as const) {
    const trashed = await files.moveToTrash(thrown);
    expect(await refusal(() => files.readText(`${trashed}${inside}`))).toContain(closed);
    expect(await refusal(() => files.copy(trashed, "/Home/Documents/mine"))).toContain(closed);
    expect(await refusal(() => files.restoreFromTrash(trashed))).toContain(closed);
    expect(await refusal(() => files.copy(files.folder("trash"), "/Home/Documents/all"))).toContain(
      closed,
    );
    expect(await files.restoreFromTrash(trashed)).toBe(thrown);
  }
});

test("a folder that is left keeps its key nowhere, the Trash included", async () => {
  await deleteShare("abc");
  expect(await files.stat(FOLDER)).toBeNull();
  expect(await files.list(files.folder("trash"), { hidden: true })).toEqual([]);
});

test("the program is known until the call waits, and longer where it is taken along", async () => {
  const program = script();
  let taken: ReturnType<typeof keepCaller> | undefined;
  await forProgram(program, async () => {
    expect(callingProgram()).toBe(program);
    taken = keepCaller();
    await Promise.resolve();
    expect(callingProgram()).toBeNull();
    // Nobody known is not the desktop.
    expect(caller()).toBeUndefined();
  });
  const later = required(taken);
  expect((await rejection(later(() => files.readText(RECORD)))).message).toContain(closed);
  expect((await rejection(later(() => checkMayOpen(RECORD)))).message).toContain(closed);
  await later(() => checkMayOpen("/Home/Documents/letter.txt"));
  await checkMayOpen(RECORD);
});

test("an archive puts nothing among the records", async () => {
  const zip = new Blob([
    readFileSync(new URL("../../../../test-fixtures/archive/notes.zip", import.meta.url)),
  ]);
  const archive = await openArchive(zip);
  try {
    const into = await asScript(() => archive.extract(FOLDER));
    expect([into.extracted, into.failed]).toEqual([0, 2]);
    const beside = await asScript(() => archive.extract("/Home/Documents"));
    expect([beside.extracted, beside.failed]).toEqual([2, 0]);
  } finally {
    archive.close();
  }
  expect((await files.list(FOLDER)).map((entry) => entry.name)).toEqual(["share.json"]);
});

test("no folder with a record in it is given away, whoever asks", async () => {
  expect((await rejection(checkMayGive("/Home/Library/gecko"))).message).toContain(closed);
  await checkMayGive("/Home/Documents");
});

test("a host over the computer's own files judges by itself", () => {
  const host = {
    realPath: (path: string) => Promise.resolve(path),
  } as unknown as FileSystemHost;
  expect(closeRecords(host)).toBe(host);
});

test("a record's place is known in any spelling", () => {
  const at = (path: string) => isServiceRecord(files, path);
  for (const path of ["/Home/Library/sync", "/home/LIBRARY/Sync/x", "/Home/a/../Library/sync/"])
    expect(at(path)).toBe(true);
  for (const path of ["/Home/Library", "/Home/Library/syncs", "/Home/Library/gecko", "/"])
    expect(at(path)).toBe(false);
});
