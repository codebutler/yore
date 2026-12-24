// What an old program deletes or saves over, on Yore's own disk with its history
// and its Trash.
import { expect, test } from "bun:test";
import { createFetchFileContentHost } from "../../../platform/fetch-file-content.ts";
import { appVolumes } from "../../apps/internal/app-volumes.ts";
import {
  createMemoryByteTree,
  createMemoryMetaStore,
} from "../../files/internal/backends/memory-tree-store.ts";
import {
  createTreeUserFs,
  createTreeUserFsStorage,
} from "../../files/internal/backends/tree-user-fs.ts";
import { createVfsInstance } from "../../files/internal/vfs-instance.ts";
import { JUST_MADE_MS, NAME_BACK_MS } from "../../files/internal/save-times.ts";
import { keptFiles, type Trash } from "./kept.ts";

const DIR = "/Home/Letters";
const LETTER = `${DIR}/Letter`;
const MAC = { macType: "ttro", macCreator: "ttxt", finderFlags: 0 };

async function program(change: Partial<Trash> = {}) {
  const userFs = createTreeUserFs(
    createTreeUserFsStorage({
      tree: createMemoryByteTree(),
      meta: createMemoryMetaStore(),
      name: "tree:kept-files",
    }),
  );
  const vfs = createVfsInstance({
    userFs,
    mountedVolumes: appVolumes(userFs, {}),
    fileContent: createFetchFileContentHost(new URL("../../../../", import.meta.url)),
  });
  await vfs.init();
  await vfs.mkdir("/Home/Trash");
  await vfs.mkdir(DIR);
  await vfs.write(LETTER, {
    type: "file",
    ...MAC,
    x: 40,
    blob: new Blob(["old"]),
    forks: { rsrc: new Blob(["fork"]) },
  });
  await vfs.checkpoint(LETTER, { label: "first" });
  const id = (await vfs.stat(LETTER))?.id;

  let time = 0;
  const files = keptFiles(
    {
      stat: (path: string) => vfs.stat(path),
      readBlob: (path: string) => vfs.readBlob(path),
      write: (path: string, record: object) => vfs.write(path, record),
      remove: (path: string) => vfs.remove(path),
      move: (from: string, to: string, opts?: { readonly overwrite: boolean }) =>
        vfs.move(from, to, opts),
      patch: (path: string, fields: object) => vfs.patch(path, fields),
    },
    {
      folder: () => "/Home/Trash",
      put: (path) => vfs.moveToTrash(path),
      restore: (path) => vfs.restoreFromTrash(path),
      keepVersion: async (path) => (await vfs.checkpoint(path)) !== null,
      ...change,
    },
    () => time,
  );
  const wait = (ms: number) => {
    time += ms;
  };
  const save = (path: string, text: string) =>
    files.write(path, { type: "file", blob: new Blob([text]), size: text.length });
  const names = async (path: string) =>
    (await vfs.list(path)).map(({ name }) => String(name)).sort((a, b) => a.localeCompare(b));
  /** The user's letter is at `path`, with its history. */
  const isLetter = async (path: string, text: string) => {
    expect(await vfs.readText(path)).toBe(text);
    expect((await vfs.stat(path))?.id).toBe(id);
    expect((await vfs.listVersions(path)).map(({ label }) => label)).toContain("first");
  };
  return { vfs, files, save, names, isLetter, wait };
}

test("a file that is deleted is in the Trash, with its history", async () => {
  const { vfs, files, names, isLetter } = await program();
  await files.remove(LETTER);
  expect(await names(DIR)).toEqual([]);
  await isLetter("/Home/Trash/Letter", "old");
  await vfs.dispose();
});

test("what the program made itself goes for good, and so does what is in the Trash", async () => {
  const { vfs, files, save, names } = await program();
  await save(`${DIR}/Scratch`, "1");
  await files.move(`${DIR}/Scratch`, `${DIR}/Scratch 2`);
  await files.remove(`${DIR}/Scratch 2`);
  expect(await names("/Home/Trash")).toEqual([]);
  await files.remove(LETTER);
  await files.remove("/Home/Trash/Letter");
  expect(await names("/Home/Trash")).toEqual([]);
  await vfs.dispose();
});

test("a save in place keeps what else is known of the file", async () => {
  const { vfs, save, isLetter } = await program();
  await save(LETTER, "new");
  await isLetter(LETTER, "new");
  expect(await vfs.stat(LETTER)).toMatchObject({ ...MAC, x: 40 });
  expect(await (await vfs.readFork(LETTER, "rsrc"))?.text()).toBe("fork");
  await vfs.dispose();
});

test("a save that deletes the file and writes a new one is a save of that file", async () => {
  const { vfs, files, save, names, isLetter } = await program();
  await files.remove(LETTER);
  await save(LETTER, "new");
  await isLetter(LETTER, "new");
  expect(await names("/Home/Trash")).toEqual([]);
  await vfs.dispose();
});

test("so is one that moves a new file over it, or deletes it first", async () => {
  for (const deletes of [false, true]) {
    const { vfs, files, save, names, isLetter } = await program();
    await save(`${DIR}/~temp`, "new");
    if (deletes) await files.remove(LETTER);
    await files.move(`${DIR}/~temp`, LETTER, { overwrite: true });
    await isLetter(LETTER, "new");
    expect(await names(DIR)).toEqual(["Letter"]);
    expect(await names("/Home/Trash")).toEqual([]);
    await vfs.dispose();
  }
});

test("so is one that renames it, writes a new one and deletes the old", async () => {
  for (const isMovedIn of [false, true]) {
    const { vfs, files, save, names, isLetter } = await program();
    await files.move(LETTER, `${DIR}/Letter.bak`);
    if (isMovedIn) {
      await save(`${DIR}/~temp`, "new");
      await files.move(`${DIR}/~temp`, LETTER);
    } else await save(LETTER, "new");
    await isLetter(`${DIR}/Letter.bak`, "old");
    await files.remove(`${DIR}/Letter.bak`);
    await isLetter(LETTER, "new");
    expect(await names(DIR)).toEqual(["Letter"]);
    expect(await names("/Home/Trash")).toEqual([]);
    await vfs.dispose();
  }
});

test("a file of the user's that another is moved onto is in the Trash", async () => {
  const { vfs, files, names, isLetter } = await program();
  await vfs.write(`${DIR}/Other`, { type: "file", blob: new Blob(["other"]) });
  await files.move(`${DIR}/Other`, LETTER, { overwrite: true });
  expect(await vfs.readText(LETTER)).toBe("other");
  expect(await names(DIR)).toEqual(["Letter"]);
  await isLetter("/Home/Trash/Letter", "old");
  await vfs.dispose();
});

test("a deleted file whose name another gets stays in the Trash", async () => {
  const { vfs, files, isLetter } = await program();
  await vfs.write(`${DIR}/Other`, { type: "file", blob: new Blob(["other"]) });
  await files.remove(LETTER);
  await files.move(`${DIR}/Other`, LETTER);
  expect(await vfs.readText(LETTER)).toBe("other");
  await isLetter("/Home/Trash/Letter", "old");
  await vfs.dispose();
});

test("a file the Trash doesn't take is not deleted", async () => {
  const { vfs, files, save, isLetter } = await program({
    put: () => Promise.reject(new Error("no")),
  });
  await vfs.write(`${DIR}/Other`, { type: "file", blob: new Blob(["other"]) });
  const failure = (work: Promise<unknown>) => work.then(String, String);
  expect(await failure(files.remove(LETTER))).toContain("no");
  expect(await failure(files.move(`${DIR}/Other`, LETTER, { overwrite: true }))).toContain("no");
  await isLetter(LETTER, "old");
  await save(LETTER, "new");
  await isLetter(LETTER, "new");
  await vfs.dispose();
});

test("a file of another computer is deleted there: it has no Trash here", async () => {
  const { vfs, files, names } = await program({
    put: () => Promise.reject(Object.assign(new Error("no"), { code: "EXDEV" })),
  });
  await files.remove(LETTER);
  expect(await names(DIR)).toEqual([]);
  await vfs.dispose();
});

test("a new file of that name much later is another file", async () => {
  const { vfs, files, save, isLetter, wait } = await program();
  await files.remove(LETTER);
  wait(NAME_BACK_MS + 1);
  await save(LETTER, "another");
  expect(await vfs.readText(LETTER)).toBe("another");
  await isLetter("/Home/Trash/Letter", "old");
  await vfs.dispose();
});

test("what the program made a while ago goes to the Trash", async () => {
  const { vfs, files, save, names, isLetter, wait } = await program();
  await save(`${DIR}/Mine`, "an hour's work");
  wait(JUST_MADE_MS);
  await files.move(`${DIR}/Mine`, `${DIR}/Mine.bak`);
  await save(`${DIR}/Mine`, "more work");
  await files.remove(`${DIR}/Mine.bak`);
  expect(await names("/Home/Trash")).toEqual([]);
  expect(await vfs.readText(`${DIR}/Mine`)).toBe("more work");
  await files.remove(`${DIR}/Mine`);
  expect(await vfs.readText("/Home/Trash/Mine")).toBe("more work");
  await isLetter(LETTER, "old");
  await vfs.dispose();
});

test("what was worked on for a while stays a file of its own, with its versions", async () => {
  for (const isRename of [false, true]) {
    const { vfs, files, save, isLetter, wait } = await program();
    if (!isRename) await files.move(LETTER, `${DIR}/Letter old`);
    const mine = isRename ? `${DIR}/Mine` : LETTER;
    await save(mine, "an hour's work");
    await vfs.checkpoint(mine, { label: "mine" });
    wait(JUST_MADE_MS);
    if (isRename) await files.move(mine, LETTER, { overwrite: true });
    else await files.remove(`${DIR}/Letter old`);
    expect(await vfs.readText(LETTER)).toBe("an hour's work");
    expect((await vfs.listVersions(LETTER)).map(({ label }) => label)).toContain("mine");
    await isLetter(isRename ? "/Home/Trash/Letter" : "/Home/Trash/Letter old", "old");
    await vfs.dispose();
  }
});

test("where no version is kept, the old file is in the Trash after every kind of save", async () => {
  const refusals = [
    () => Promise.resolve(false),
    () => Promise.reject(new Error("the disk is nearly full")),
  ];
  type Kept = Awaited<ReturnType<typeof program>>;
  const saves: ((kept: Kept) => Promise<unknown>)[] = [
    async ({ files, save }) => {
      await files.remove(LETTER);
      await save(LETTER, "new");
    },
    async ({ files, save }) => {
      await save(`${DIR}/~temp`, "new");
      await files.move(`${DIR}/~temp`, LETTER, { overwrite: true });
    },
    async ({ files, save }) => {
      await save(`${DIR}/~temp`, "new");
      await files.remove(LETTER);
      await files.move(`${DIR}/~temp`, LETTER);
    },
  ];
  for (const keepVersion of refusals)
    for (const save of saves) {
      const kept = await program({ keepVersion });
      await save(kept);
      expect(await kept.vfs.readText(LETTER)).toBe("new");
      expect(await kept.names(DIR)).toEqual(["Letter"]);
      await kept.isLetter("/Home/Trash/Letter", "old");
      await kept.vfs.dispose();
    }
  const { vfs, files, save, names, isLetter } = await program({
    keepVersion: () => Promise.resolve(false),
  });
  await files.move(LETTER, `${DIR}/Letter.bak`);
  await save(LETTER, "new");
  await files.remove(`${DIR}/Letter.bak`);
  expect(await vfs.readText(LETTER)).toBe("new");
  expect(await names(DIR)).toEqual(["Letter"]);
  await isLetter("/Home/Trash/Letter.bak", "old");
  await vfs.dispose();
});

test("a Mac file saved through a new one that has no type keeps its type and its fork", async () => {
  for (const deletes of [false, true]) {
    const { vfs, files, save } = await program();
    if (deletes) {
      await files.remove(LETTER);
      await save(LETTER, "new");
    } else {
      await save(`${DIR}/~temp`, "new");
      await files.move(`${DIR}/~temp`, LETTER, { overwrite: true });
    }
    expect(await vfs.stat(LETTER)).toMatchObject(MAC);
    expect(await (await vfs.readFork(LETTER, "rsrc"))?.text()).toBe("fork");
    await vfs.dispose();
  }
});
