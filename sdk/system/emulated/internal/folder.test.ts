// A program's folder as it was checked: whoever else writes there, the program
// has what was taken and what it wrote itself, and the disk has everything.

import { beforeEach, expect, test } from "bun:test";
import { required } from "../../../std/testing/required.ts";
import { takeFolder, TakenFolder, type DriveFiles, type DriveRecord } from "./folder.ts";

const disk = new Map<string, { record: DriveRecord; text: string }>();
const parent = (path: string) => path.slice(0, path.lastIndexOf("/"));
const put = (path: string, text: string, record: DriveRecord = { type: "file" }) =>
  disk.set(path, { record: { ...record, name: path.slice(parent(path).length + 1) }, text });
const files = {
  stat: (path) => Promise.resolve(disk.get(path)?.record ?? null),
  list: (path) =>
    Promise.resolve(
      [...disk].filter(([it]) => parent(it) === path).map(([, { record }]) => record),
    ),
  readBlob: (path) => {
    const it = disk.get(path);
    return it ? Promise.resolve(new Blob([it.text])) : Promise.reject(new Error(`ENOENT: ${path}`));
  },
  readFork: (path, name) => Promise.resolve(disk.get(path)?.record.forks?.[name] ?? null),
  write: async (path, record) => {
    const { blob, ...rest } = record as { blob: Blob };
    put(path, await blob.text(), { ...disk.get(path)?.record, ...rest });
  },
  patch: (path, fields) => {
    const it = required(disk.get(path));
    put(path, it.text, { ...it.record, ...fields });
    return Promise.resolve();
  },
  mkdir: (path) => {
    put(path, "", { type: "folder" });
    return Promise.resolve();
  },
  remove: (path) => {
    for (const it of disk.keys()) if (it === path || it.startsWith(`${path}/`)) disk.delete(it);
    return Promise.resolve();
  },
  move: async (from, to, opts) => {
    if (disk.has(to) && !opts?.overwrite) throw new Error(`EEXIST: ${to}`);
    disk.delete(to);
    for (const [it, { record, text }] of Array.from(disk))
      if (it === from || it.startsWith(`${from}/`)) {
        disk.delete(it);
        put(to + it.slice(from.length), text, record);
      }
    return Promise.resolve();
  },
} satisfies DriveFiles;
const write = (drive: DriveFiles, path: string, text: string) =>
  drive.write(path, { type: "file", blob: new Blob([text]) });
const read = async (drive: DriveFiles, path: string) => (await drive.readBlob(path)).text();
const names = async (drive: DriveFiles, path: string) =>
  (await drive.list(path)).map(({ name }) => name ?? "").sort((a, b) => (a < b ? -1 : 1));

beforeEach(() => {
  disk.clear();
  put("/Home/Game", "", { type: "folder" });
  put("/Home/Game/game", "code", { type: "file", forks: { rsrc: new Blob(["fork"]) } });
  put("/Home/Game/Levels", "", { type: "folder" });
  put("/Home/Game/Levels/one", "1");
  put("/Home/letter", "dear");
});

test("it is taken whole, with forks, by path", async () => {
  const taken = await takeFolder(files, "/Home/Game");
  expect([...taken.keys()].sort()).toEqual([
    "/Home/Game/Levels",
    "/Home/Game/Levels/one",
    "/Home/Game/game",
  ]);
  expect(taken.get("/Home/Game/Levels")?.bytes).toBeNull();
  expect(new TextDecoder().decode(required(taken.get("/Home/Game/game")?.bytes))).toBe("code");
});

test("of a folder with other things in it only the files there are read", async () => {
  put("/Home/Game/other", "other");
  const taken = await takeFolder(files, "/Home/Game", { deep: false });
  expect([...taken.keys()].sort()).toEqual(["/Home/Game/game", "/Home/Game/other"]);
});

test("a link that leads back up is left out, one that leads aside is followed", async () => {
  const links: Record<string, string> = {
    "/Home/Game/again": "/Home/Game",
    "/Home/Game/Levels/up": "/Home/Game",
    "/Home/Game/Levels/more": "/Home/Game/Extra",
    "/Home/Game/Extra/back": "/Home/Game/Levels",
    "/Home/Game/gone": "",
  };
  put("/Home/Game/Extra", "", { type: "folder" });
  put("/Home/Game/Extra/two", "2");
  for (const [path, linkTarget] of Object.entries(links))
    put(path, "", { type: "folder", linkTarget });
  /** Every link on the way followed, as a disk does. */
  const real = (path: string): string => {
    const link = Object.keys(links).find((it) => path === it || path.startsWith(`${it}/`));
    return link ? real(required(links[link]) + path.slice(link.length)) : path;
  };
  const taken = await takeFolder(
    {
      realPath: (path) => Promise.resolve(real(path) || null),
      list: (path) => files.list(real(path)),
      readBlob: (path) => files.readBlob(real(path)),
    },
    "/Home/Game",
  );
  expect([...taken.keys()].sort()).toEqual([
    "/Home/Game/Extra",
    "/Home/Game/Extra/back",
    "/Home/Game/Extra/back/one",
    "/Home/Game/Extra/two",
    "/Home/Game/Levels",
    "/Home/Game/Levels/more",
    "/Home/Game/Levels/more/two",
    "/Home/Game/Levels/one",
    "/Home/Game/game",
  ]);
});

test("a large file is not opened, and the program and the small ones come first", async () => {
  const GB = 1024 ** 3;
  const sizes = { film: 50 * GB, photo: 300, "game.exe": 200, "lib.dll": 100 };
  const opened = new Set<string>();
  const taken = await takeFolder(
    {
      list: () =>
        Promise.resolve(
          Object.entries(sizes).map(([name, size]) => ({ name, type: "file", size })),
        ),
      readBlob: (path) => {
        opened.add(path);
        return Promise.resolve(new Blob(["x"]));
      },
    },
    "/G",
    { program: "/G/game.exe" },
  );
  expect([...taken.keys()]).toEqual(["/G/game.exe", "/G/lib.dll", "/G/photo"]);
  expect([...opened]).toEqual(["/G/game.exe", "/G/lib.dll", "/G/photo"]);
});

test("what others change there is not seen, and elsewhere it is", async () => {
  const drive = (await TakenFolder.take(files, "/Home/Game")).over(files);
  put("/Home/Game/game", "other code", { type: "file", forks: { rsrc: new Blob(["other"]) } });
  put("/Home/Game/lib", "planted");
  disk.delete("/Home/Game/Levels/one");
  put("/Home/letter", "changed");
  expect(await read(drive, "/Home/Game/game")).toBe("code");
  expect(await (await drive.readFork("/Home/Game/game", "rsrc"))?.text()).toBe("fork");
  expect((await drive.stat("/Home/Game/game"))?.size).toBe(4);
  expect(await names(drive, "/Home/Game")).toEqual(["Levels", "game"]);
  expect(await drive.stat("/Home/Game/lib")).toBeNull();
  const missing = await Promise.allSettled([drive.readBlob("/Home/Game/lib")]);
  expect(missing[0].status).toBe("rejected");
  expect(await read(drive, "/Home/Game/Levels/one")).toBe("1");
  expect(await read(drive, "/Home/letter")).toBe("changed");
});

test("what the program writes is there for it, and on the disk", async () => {
  const drive = (await TakenFolder.take(files, "/Home/Game")).over(files);
  await write(drive, "/Home/Game/game", "own code");
  await drive.patch("/Home/Game/game", { forks: { rsrc: new Blob(["own fork"]) } });
  await write(drive, "/Home/Game/saved", "game 1");
  await drive.mkdir("/Home/Game/New");
  await write(drive, "/Home/letter", "to you");
  for (const it of [drive, files]) {
    expect(await read(it, "/Home/Game/game")).toBe("own code");
    expect(await (await it.readFork("/Home/Game/game", "rsrc"))?.text()).toBe("own fork");
    expect(await names(it, "/Home/Game")).toEqual(["Levels", "New", "game", "saved"]);
    expect(await read(it, "/Home/letter")).toBe("to you");
  }
  await drive.move("/Home/Game/saved", "/Home/Game/New/saved");
  await drive.move("/Home/Game/Levels", "/Home/Game/Old");
  await drive.remove("/Home/Game/game");
  for (const it of [drive, files]) {
    expect(await names(it, "/Home/Game")).toEqual(["New", "Old"]);
    expect(await names(it, "/Home/Game/New")).toEqual(["saved"]);
    expect(await read(it, "/Home/Game/Old/one")).toBe("1");
  }
});

test("what it moves in and out goes along", async () => {
  const drive = (await TakenFolder.take(files, "/Home/Game")).over(files);
  await drive.move("/Home/letter", "/Home/Game/letter");
  await drive.move("/Home/Game/Levels", "/Home/Levels");
  put("/Home/Game/letter", "changed");
  expect(await read(drive, "/Home/Game/letter")).toBe("dear");
  expect(await drive.stat("/Home/letter")).toBeNull();
  expect(await names(drive, "/Home/Game")).toEqual(["game", "letter"]);
  expect(await read(drive, "/Home/Levels/one")).toBe("1");
});

test("a program puts a finished file in the place of the old one, as the disk lets it", async () => {
  const drive = (await TakenFolder.take(files, "/Home/Game")).over(files);
  await write(drive, "/Home/Game/new", "new code");
  const [refused] = await Promise.allSettled([drive.move("/Home/Game/new", "/Home/Game/game")]);
  expect(refused.status).toBe("rejected");
  expect(await read(drive, "/Home/Game/game")).toBe("code");
  await drive.move("/Home/Game/new", "/Home/Game/game", { overwrite: true });
  for (const it of [drive, files]) {
    expect(await read(it, "/Home/Game/game")).toBe("new code");
    expect(await names(it, "/Home/Game")).toEqual(["Levels", "game"]);
  }
});

test("a move goes over no folder that has something in it, whoever put it there", async () => {
  const drive = (await TakenFolder.take(files, "/Home/Game")).over(files);
  const over = { overwrite: true };
  await drive.remove("/Home/Game/Levels/one");
  put("/Home/Game/Levels/two", "2");
  await drive.mkdir("/Home/Game/New");
  const code = async (from: string, to: string) =>
    drive.move(from, to, over).then(
      () => "moved",
      (error: unknown) => (error as { code?: string }).code,
    );
  expect(await code("/Home/Game/New", "/Home/Game/Levels")).toBe("ENOTEMPTY");
  expect(await code("/Home/Game/game", "/Home/Game/Levels")).toBe("EISDIR");
  expect(await code("/Home/Game/New", "/Home/Game/game")).toBe("ENOTDIR");
  expect(await read(files, "/Home/Game/Levels/two")).toBe("2");
  await files.remove("/Home/Game/Levels/two");
  expect(await code("/Home/Game/New", "/Home/Game/Levels")).toBe("moved");
  // A link to a folder is a file: another takes its place, and the folder stays.
  put("/Home/Game/link", "", { type: "folder", linkTarget: "/Home/Game/Levels" });
  const again = (await TakenFolder.take(files, "/Home/Game")).over(files);
  await again.move("/Home/Game/game", "/Home/Game/link", over);
  expect(await names(files, "/Home/Game")).toEqual(["Levels", "link"]);
});

test("a folder that somebody else put something in stays", async () => {
  const drive = (await TakenFolder.take(files, "/Home/Game")).over(files);
  await drive.remove("/Home/Game/Levels/one");
  put("/Home/Game/Levels/two", "2");
  expect(await names(drive, "/Home/Game/Levels")).toEqual([]);
  const done = await Promise.allSettled([drive.remove("/Home/Game/Levels")]);
  expect(done[0].status).toBe("rejected");
  expect(await read(files, "/Home/Game/Levels/two")).toBe("2");
  // What is gone from the disk can go here too.
  disk.delete("/Home/Game/game");
  await drive.remove("/Home/Game/game");
  expect(await names(drive, "/Home/Game")).toEqual(["Levels"]);
});

test("a write that failed changes nothing", async () => {
  const drive = (await TakenFolder.take(files, "/Home/Game")).over({
    ...files,
    write: () => Promise.reject(new Error("EROFS")),
  });
  const done = await Promise.allSettled([write(drive, "/Home/Game/game", "own")]);
  expect(done[0].status).toBe("rejected");
  expect(await read(drive, "/Home/Game/game")).toBe("code");
});
