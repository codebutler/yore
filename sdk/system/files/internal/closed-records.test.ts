import { rejection } from "../../../std/testing/promise.ts";
import { required } from "../../../std/testing/required.ts";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  bindCallingContext,
  byDesktop,
  caller,
  callContextUntilWait,
  callingProgram,
  forDesktop,
  forProgram,
  keepCaller,
  noteStranger,
} from "../../program/internal/calling.ts";
import { makeProgram, type Program } from "../../program/internal/program.ts";
import { createFetchFileContentHost } from "../../../platform/fetch-file-content.ts";
import * as files from "../../files.ts";
import { clearAllHistory, clearFileHistory, restoreGoneFile } from "../history.ts";
import { trashLeftovers } from "../leftovers.ts";
import { open as openArchive } from "../../../lib/archive.ts";
import { recordingEnvironment } from "../../../gui/test-environment.ts";
import { widgetKernel } from "../../../gui/internal/widget-kernel-access.ts";
import { FileList } from "../../../gui/internal/widgets/file-list.ts";
import { Image } from "../../../gui/internal/widgets/image.ts";
import * as mail from "../../mail/internal/store.ts";
import { deleteShare } from "../../sync/internal/store.ts";
import { bindHost, defineService, implement, method, t } from "../../../wren/bindings/index.ts";
import {
  createNativeSqliteUserFs,
  createNativeSqliteUserFsStorage,
} from "./backends/native-sqlite-user-fs.ts";
import { closeRecords } from "./closed-records.ts";
import {
  bindFileSystem,
  checkMayGive,
  checkMayOpen,
  type FileSystemHost,
} from "./files-binding.ts";
import { createVfsInstance, type VfsInstance } from "./vfs-instance.ts";

const FOLDER = "/Home/Library/sync/abc";
const RECORD = `${FOLDER}/share.json`;
const KEY = '{"secret":"the key"}';

let directory = "";
let vfs: VfsInstance;
let release = () => {};
let forget = () => {};
beforeEach(async () => {
  // As in a browser: files of Yore's own, and a program known until it waits.
  forget = bindCallingContext(callContextUntilWait());
  directory = await mkdtemp(join(tmpdir(), "yore-closed-records-"));
  vfs = createVfsInstance({
    userFs: createNativeSqliteUserFs({ rootDirectory: directory }),
    fileContent: createFetchFileContentHost(new URL("../../../../", import.meta.url)),
  });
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
  forget();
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
  const homeId = (await files.read("/Home")).id;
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
    clearVersions: () => clearFileHistory(id),
    "clear every version": clearAllHistory,
    "a file that is gone, into it": () => restoreGoneFile(letter.id, `${FOLDER}/share2.json`),
    checkpoint: () => files.checkpoint(RECORD, { label: "mine" }),
    session: () => files.beginSession(RECORD),
    alias: () => files.mkAlias("/Home/Documents/way", RECORD),
    "alias to the folder round it": () => files.mkAlias("/Home/Documents/way", "/Home/Library"),
    "alias by a patch": () =>
      files.patch("/Home/Documents/letter.txt", { type: "alias", target: RECORD }),
    write: () => files.writeText(`${FOLDER}/other.json`, KEY),
    "write into it": () => files.writeText(RECORD, "{}"),
    "write over the folder round it": () => files.writeText("/Home/Library", "gone"),
    "move over the folder round it": () =>
      files.move("/Home/Documents/letter.txt", "/Home/Library", { overwrite: true }),
    "move over it by id": () =>
      files.renameById(letter.id, { name: "Library", parentId: homeId, overwrite: true }),
    "copy over the folder round it": () =>
      files.copy("/Home/Documents/letter.txt", "/Home/Library/gecko"),
    "make the folder round it another thing": () =>
      files.patch("/Home/Library/gecko", { type: "file" }),
    "say that the folder round it came from elsewhere": () =>
      files.patch("/Home/Library/gecko", { originalPath: "/Home/Documents/gecko" }),
    "say that an item came from there": () =>
      files.patch("/Home/Documents/letter.txt", { originalPath: `${FOLDER}/share2.json` }),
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

test("only what is in the Trash goes back, and never to a record's place", async () => {
  const planted = "/Home/Documents/planted.json";
  await files.write(planted, {
    type: "file",
    body: "{}",
    originalPath: `${FOLDER}/planted.json`,
  });
  expect(await refusal(() => files.restoreFromTrash(planted))).toContain("is not in the Trash");
  const thrown = await files.moveToTrash("/Home/Documents/letter.txt");
  await files.patch(thrown, { originalPath: `${FOLDER}/letter.txt` });
  expect(await refusal(() => files.restoreFromTrash(thrown))).toContain(closed);
  // An item in a folder that was thrown away has no place of its own there.
  await files.mkdir("/Home/Documents/a");
  await files.writeText("/Home/Documents/a/b.txt", "b");
  const folder = await files.moveToTrash("/Home/Documents/a");
  expect(await refusal(() => files.restoreFromTrash(`${folder}/b.txt`))).toContain(
    "is not in the Trash",
  );
  expect((await files.list(FOLDER)).map((entry) => entry.name)).toEqual(["share.json"]);
});

test("a record whose folder is gone is not found by its id", async () => {
  const { id } = await files.read(RECORD);
  // An older Yore deleted a folder alone, and left what was in it.
  release();
  await vfs.dispose();
  const storage = createNativeSqliteUserFsStorage({ rootDirectory: directory });
  await storage.ready();
  await storage.write(async (tx) => {
    const record = required(await tx.getRecord(id), "the record");
    await tx.putRecord({ ...record, parentId: "deleted" });
  });
  await storage.dispose();
  vfs = createVfsInstance({ userFs: createNativeSqliteUserFs({ rootDirectory: directory }) });
  await vfs.init();
  release = bindFileSystem(vfs);
  expect(await refusal(() => files.readById(id))).toContain(closed);
  expect(await refusal(() => files.renameById(id, { name: "mine" }))).toContain(closed);
  expect(await refusal(() => files.removeById(id))).toContain(closed);
  // An id nobody has is only that.
  expect(await refusal(() => files.readById("nobody"))).not.toContain(closed);
});

test("once a stranger's program has run, a record is closed to work of nobody's", async () => {
  expect(await files.readText(RECORD)).toBe(KEY);
  noteStranger();
  expect((await rejection(files.readText(RECORD))).message).toContain(closed);
  expect((await rejection(files.remove("/Home/Library"))).message).toContain(closed);
  expect(await files.readText("/Home/Documents/letter.txt")).toBe("a letter");
  // Who keeps the records says so, however long it has waited.
  const own = byDesktop(files.readText);
  await Promise.resolve();
  expect(await own(RECORD)).toBe(KEY);
});

test("a call that waits is refused after its program has ended too", async () => {
  const Reader = defineService("LateReader", {
    description: "Reads after a wait.",
    methods: { read: method({}, t.void, "Reads.") },
  });
  const read = async (program: Program): Promise<unknown> => {
    const waits = Promise.withResolvers<undefined>();
    let done: Promise<unknown> = Promise.resolve();
    const service = implement(Reader, {
      read: () => {
        done = waits.promise.then(() => files.readText(RECORD)).catch(String);
      },
    });
    const bindings = bindHost([service], { program });
    await required(bindings.methods[`${Reader.wire}.read`])("{}");
    bindings.dispose();
    waits.resolve(undefined);
    return done;
  };
  expect(await read(script({ shipped: true }))).toBe(KEY);
  expect(await read(script())).toContain(closed);
});

test("a picture and a list are read for the program that made them, whoever shows them", async () => {
  await files.writeText("/Home/Documents/dot.png", "a picture");
  const host = recordingEnvironment(320, true, {
    host: {
      files: {
        fileUrl: (path) => files.readURL(path),
        listFolder: async (path) =>
          (await files.list(path)).map((entry) => ({ name: entry.name ?? "", type: entry.type })),
        folder: (name) => files.folder(name as files.FolderName),
      },
    },
  });
  const until = async (there: () => boolean) => {
    for (let n = 0; n < 500 && !there(); n++) await Bun.sleep(5);
  };
  const own = new FileList(FOLDER);
  try {
    const made = forProgram(script(), () => ({
      record: new Image().file(RECORD),
      list: new FileList(FOLDER),
      picture: new Image().file("/Home/Documents/dot.png"),
    }));
    // Shown later, when nobody knows whose they are; the picture and the
    // desktop's own list after the others.
    await Promise.resolve();
    for (const [name, widget] of Object.entries({ ...made, own }))
      widgetKernel(widget).mount(host.renderer, name, host.environment);
    await until(() => made.picture.getSource() !== null && own.getFiles().length > 0);
    expect(own.getFiles()).toEqual(["share.json"]);
    expect(made.record.getSource()).toBeNull();
    expect(made.picture.getSource()).not.toBeNull();
    expect(made.list.getFiles()).toEqual([]);
  } finally {
    host.environment.dispose();
  }
});

test("mail takes only its own letters by their ids", async () => {
  const { id } = await files.read(RECORD);
  await mail.deleteMessage(id);
  expect(await mail.moveMessage(id, "Sent")).toBeNull();
  await rejection(mail.updateEnvelope(id, { subject: "mine" }));
  await rejection(mail.markRead(id));
  expect(await files.readText(RECORD)).toBe(KEY);
  const letter = await mail.writeMessage("Drafts", { msgId: "m1", subject: "Hello" });
  expect((await mail.readEnvelope(letter.id))?.subject).toBe("Hello");
  await mail.deleteMessage(letter.id);
  expect(await mail.letterPath(letter.id)).toBeNull();
});

test("a folder that is left keeps its key nowhere, the Trash included", async () => {
  const { id } = await files.read(RECORD);
  await deleteShare("abc");
  // Leaving it again finds nothing to delete.
  await deleteShare("abc");
  expect(await files.statById(id)).toBeNull();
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

test("a record's place is known in any spelling", async () => {
  for (const path of ["/Home/Library/sync", "/home/LIBRARY/Sync/x", "/Home/a/../Library/sync/"])
    expect(await refusal(() => checkMayOpen(path))).toContain(closed);
  for (const path of ["/Home/Library", "/Home/Library/syncs", "/Home/Library/gecko", "/"])
    await asScript(() => checkMayOpen(path));
});

type Home = ReturnType<typeof createNativeSqliteUserFs>;
/** The same files, with another way to take in what is left over. */
async function withAdoption(
  adopt: (home: Home, ids: readonly string[], subPath: string) => Promise<void>,
) {
  release();
  await vfs.dispose();
  const home = createNativeSqliteUserFs({ rootDirectory: directory });
  vfs = createVfsInstance({
    userFs: { ...home, adoptLeftovers: (ids, subPath) => adopt(home, ids, subPath) },
  });
  await vfs.init();
  release = bindFileSystem(vfs);
}

test("no empty folder stays in the Trash, and an error is the one that stopped it", async () => {
  await withAdoption(() => Promise.resolve());
  expect(await trashLeftovers(["1"])).toBeNull();
  expect(await files.list("/Home/Trash")).toEqual([]);
  await withAdoption(() => Promise.reject(new Error("the disk is full")));
  expect((await rejection(trashLeftovers(["1"]))).message).toBe("the disk is full");
  expect(await files.list("/Home/Trash")).toEqual([]);
});

test("what was left over and is in the Trash is closed until the user takes it out", async () => {
  // The storage gives a file that has a folder for one that has none.
  await withAdoption(async (home, ids, subPath) => {
    const folder = await home.stat(subPath);
    for (const id of ids) await home.renameById(id, { parentId: folder?.id ?? null });
  });
  const { id } = await files.read("/Home/Documents/letter.txt");
  const made = String(await trashLeftovers([id]));
  const path = `${made}/letter.txt`;
  const ways: Record<string, () => Promise<unknown>> = {
    read: () => files.readText(path),
    readById: () => files.readById(id),
    list: () => files.list(made),
    move: () => files.move(path, "/Home/Documents/mine.txt"),
    "copy of the folder": () => files.copy(made, "/Home/Documents/mine"),
    "copy of the whole Trash": () => files.copy("/Home/Trash", "/Home/Documents/mine"),
    "put back": () => files.restoreFromTrash(made),
    "say that it was not left over": () => files.patch(made, { leftOver: false } as never),
  };
  for (const [way, work] of Object.entries(ways))
    expect(`${way}: ${await refusal(work)}`).toContain(closed);
  expect(JSON.stringify(await asScript(() => files.stat(path)))).not.toContain("a letter");
  // The user, and what they take out.
  expect(await files.readText(path)).toBe("a letter");
  await files.move(path, "/Home/Documents/letter.txt");
  expect(await asScript(() => files.readText("/Home/Documents/letter.txt"))).toBe("a letter");
});
