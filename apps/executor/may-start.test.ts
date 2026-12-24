// Which Mac programs start, with what, and from where: on a disk of files the
// gate really reads and copies.

import { afterAll, beforeAll, beforeEach, expect, mock, test } from "bun:test";
import { bindStorageHost, type KeyValueStorage } from "../../sdk/platform/storage-host.ts";
import { required } from "../../sdk/std/testing/required.ts";
import { setPermissionsWorkerTransport } from "../../sdk/system/scripting/internal/permissions.ts";
import { bindVfsFolders } from "../../sdk/system/testing/internal/folders.ts";
import { emptyApplication } from "./empty-application.ts";
import type { MacStart } from "./may-start.ts";

let asked = 0;
let answer: "own" | "files" | null = null;
const real = await import("../../sdk/system/dialog/internal/open-dialog.ts");
await mock.module("../../sdk/system/dialog/internal/open-dialog.ts", () => ({
  ...real,
  openDialog: () => {
    asked++;
    return Promise.resolve(answer === "own" ? true : (answer ?? false));
  },
}));
const saved = new Map<string, "always" | "never">();
const memory = (map = new Map<string, string>()): KeyValueStorage => ({
  get: (key) => map.get(key) ?? null,
  set: (key, value) => void map.set(key, value),
  delete: (key) => void map.delete(key),
  clear: () => {
    map.clear();
  },
  entries: (prefix = "") => [...map].filter(([key]) => key.startsWith(prefix)),
});
const local = memory();
const releases: (() => void)[] = [];
beforeAll(() => {
  releases.push(
    bindVfsFolders(),
    bindStorageHost({ local, session: memory(), onLocalChange: () => () => {} }),
    setPermissionsWorkerTransport({
      loadPermissions: () =>
        Promise.resolve([...saved].map(([appId, value]) => ({ appId, value }))),
      setPermission: (appId, value) => {
        if (value === "ask") saved.delete(appId);
        else saved.set(appId, value);
        return Promise.resolve();
      },
    }),
  );
});
afterAll(() => {
  for (const release of releases) release();
});
const { createMacGate } = await import("./may-start.ts");
const { macVolumeBacking } = await import("./mac-volume-backing.ts");

const DATA = "/Home/Library/executor";
const DISK = `${DATA}/Mac`;

interface Rec {
  type: "file" | "folder";
  blob: Blob;
  macType?: string;
  macCreator?: string;
  forks?: { rsrc?: Blob } | null;
}
const disk = new Map<string, Rec>();
const parent = (path: string) => path.slice(0, path.lastIndexOf("/"));
const files = {
  stat: (path: string) => {
    const it = disk.get(path);
    return Promise.resolve(it ? { ...it, path, size: it.blob.size } : null);
  },
  list: (path: string) =>
    Promise.resolve(
      [...disk]
        .filter(([file]) => parent(file) === path)
        .map(([file, it]) => ({ ...it, path: file, name: file.slice(path.length + 1) })),
    ),
  readBlob: (path: string) => {
    const it = disk.get(path);
    return it?.type === "file"
      ? Promise.resolve(it.blob)
      : Promise.reject(new Error(`ENOENT: ${path}`));
  },
  readFork: (path: string) => Promise.resolve(disk.get(path)?.forks?.rsrc ?? null),
  mkdir: (path: string) => {
    if (!disk.has(path)) disk.set(path, { type: "folder", blob: new Blob() });
    return Promise.resolve();
  },
  copy: (from: string, to: string) => {
    if (!disk.has(parent(to))) return Promise.reject(new Error(`ENOENT: ${parent(to)}`));
    for (const [file, it] of Array.from(disk))
      if (file === from || file.startsWith(`${from}/`))
        disk.set(to + file.slice(from.length), { ...it });
    return Promise.resolve();
  },
  moveToTrash: (path: string) => files.remove(path),
  remove: (path: string) => {
    disk.delete(path);
    return Promise.resolve();
  },
  write: (path: string, record: Partial<Rec>) => {
    const old = disk.get(path) ?? { type: "file" as const, blob: new Blob() };
    disk.set(path, { ...old, ...record });
    return Promise.resolve();
  },
  patch: (path: string, fields: Partial<Rec>) => files.write(path, fields),
  move: (from: string, to: string) => {
    disk.set(to, required(disk.get(from)));
    disk.delete(from);
    return Promise.resolve();
  },
};

const put = (path: string, code: string, macType = "APPL", data = "") => {
  for (let dir = parent(path); dir; dir = parent(dir)) void files.mkdir(dir);
  disk.set(path, {
    type: "file",
    blob: new Blob([data]),
    macType,
    macCreator: "????",
    forks: { rsrc: new Blob([code]) },
  });
};
const code = async (path: string) => await (await files.readFork(path))?.text();
const OURS = "TeachText’s code";
const gate = createMacGate(
  files as unknown as Parameters<typeof createMacGate>[0],
  { disk: () => DISK, data: () => DATA, home: () => "/Home" },
  () => Promise.resolve([["", new Blob([OURS])]]),
);
/** The files as the Mac finds them, by its own paths. */
function volumeOf(it: MacStart) {
  const mounts = it.mounts(files).map(({ prefix, rootDir, files: seen }) => ({
    prefix,
    backing: macVolumeBacking(seen, rootDir),
  }));
  const at = (path: string) => {
    const mount = required(mounts.find(({ prefix }) => path.startsWith(`${prefix}/`)));
    return { ...mount, rest: path.slice(mount.prefix.length + 1) };
  };
  return {
    stat: (path: string) => at(path).backing.stat(at(path).rest),
    read: (path: string, offset: number) => at(path).backing.read(at(path).rest, offset),
    write: (path: string, offset: number, bytes: Uint8Array) =>
      at(path).backing.write(at(path).rest, offset, bytes),
    settle: () => Promise.all(mounts.map(({ backing }) => backing.settle())),
  };
}
const forkOf = (it: MacStart) => required(it.guestPath).replace(/[^/]+$/, ".rsrc/$&");
/** The Mac runs, writes this to the program's resource fork, and quits. */
async function run(it: MacStart, writes: { offset: number; text: string }[] = []) {
  const volume = volumeOf(it);
  for (const { offset, text } of writes)
    await volume.write(forkOf(it), offset, new TextEncoder().encode(text));
  await volume.settle();
  await it.ended();
}
/** The program's code as its engine reads it. */
const loaded = async (it: MacStart) =>
  new TextDecoder().decode(await volumeOf(it).read(forkOf(it), 0));
/** The folders it finds, of these. */
const PLACES = ["/Home/Documents", "/Home/Desktop", "/Neighbors/ann/Shared", DISK];
async function sees(it: MacStart) {
  for (const place of PLACES) put(`${place}/x`, "", "TEXT");
  const there = await Promise.all(
    PLACES.map((place) =>
      Promise.all(it.mounts(files).map(({ files: seen }) => seen.stat(`${place}/x`))),
    ),
  );
  return PLACES.filter((_, index) => there[index]?.some(Boolean));
}
const start = async (path: string) => required(await gate.mayStart(path));

beforeEach(() => {
  disk.clear();
  saved.clear();
  asked = 0;
  answer = null;
});

test("the Browser has the Mac disk and nothing else", async () => {
  const browser = gate.browser();
  expect(browser).toMatchObject({ access: "own", path: null, guestPath: null });
  expect(browser.profile).toBeNull();
  expect(await sees(browser)).toEqual([DISK]);
});

test("one of Yore's programs is known by its content and not asked about", async () => {
  put("/Home/Any Folder/Any Name", OURS);
  const it = await start("/Home/Any Folder/Any Name");
  expect(it).toMatchObject({ access: "files", guestPath: "/yore/Home/Any Folder/Any Name" });
  expect(it.path).toBe("/Home/Any Folder/Any Name");
  // The home folder, without what is kept in its Library: the Mac disk is there.
  expect(await sees(it)).toEqual(["/Home/Documents", "/Home/Desktop"]);
  expect(asked).toBe(0);
});

test("a program changed on the Mac disk is a stranger’s, and Yore’s own gets nothing from there", async () => {
  put(`${DISK}/TeachText`, OURS);
  put(`${DISK}/InterfaceLib`, "planted", "shlb");
  const first = await start(`${DISK}/TeachText`);
  expect(first).toMatchObject({ access: "files" });
  expect(first.path).toStartWith(`${DATA}/Programs/TeachText `);
  // Alone, from another folder, with a System Folder that is not the Browser's.
  const folder = parent(required(first.path));
  expect((await files.list(folder)).map(({ name }) => name)).toEqual(["TeachText"]);
  expect(first.profile).toStartWith("files-");
  expect(asked).toBe(0);
  // A program in the Browser changes it there.
  put(`${DISK}/TeachText`, "changed");
  expect(await gate.mayStart(`${DISK}/TeachText`)).toBeNull();
  expect(asked).toBe(1);
  expect(await loaded(first)).toBe(OURS);
});

test("what was checked is what runs, whoever writes there meanwhile", async () => {
  answer = "files";
  const other = async (path: string) => {
    // A second Mac with the user's files, running at the same time.
    const drive = volumeOf(await start("/Home/Other/Other"));
    const fork = `/yore${path.replace(/[^/]+$/, ".rsrc/$&")}`;
    await Promise.allSettled([drive.write(fork, 0, new TextEncoder().encode("CHANGED"))]);
    await drive.settle();
  };
  put("/Home/Other/Other", "other");
  put("/Home/Game/Game", "the game");
  put("/Home/Game/Lib", "the library", "shlb");
  for (const path of ["/Home/Game/Game", `${DISK}/Game`]) {
    if (path !== "/Home/Game/Game") put(path, "the game on the disk");
    const it = await start(path);
    const before = await loaded(it);
    const file = required(it.path);
    await other(file);
    if (file !== path) {
      // What is kept for a program is not even there for the other.
      expect(await code(file)).toBe(before);
      put(file, "CHANGED");
    }
    expect(await code(file)).toStartWith("CHANGED");
    expect(await loaded(it)).toBe(before);
    // Nor does it find a library that was put there.
    put(`${parent(file)}/Planted`, "planted", "shlb");
    expect(await volumeOf(it).stat(`${parent(required(it.guestPath))}/Planted`)).toBeNull();
    const count = asked;
    await run(it, [{ offset: 0, text: "T" }]);
    await start(path);
    // Its answer is not that of what is there now; the copy is made anew.
    expect(asked).toBe(path === "/Home/Game/Game" ? count + 1 : count);
  }
});

test("the copy of one of Yore’s programs has no other code in it, and keeps the documents", async () => {
  put(`${DISK}/TeachText`, OURS);
  const first = await start(`${DISK}/TeachText`);
  const folder = parent(required(first.path));
  put(`${folder}/Letter`, "", "TEXT", "dear");
  put(`${folder}/Lib`, "planted", "shlb");
  const second = await start(`${DISK}/TeachText`);
  expect(second).toMatchObject({ path: first.path, profile: first.profile });
  expect((await files.list(folder)).map(({ name }) => name).sort()).toEqual([
    "Letter",
    "TeachText",
  ]);
  expect(asked).toBe(0);
});

test("in a folder of its own a program runs there, and all code in it counts", async () => {
  answer = "own";
  put("/Home/Game/Game", "game");
  put("/Home/Game/Levels", "", "GLVL");
  const own = await start("/Home/Game/Game");
  expect(own).toMatchObject({
    access: "own",
    path: "/Home/Game/Game",
    guestPath: "/yore/Game",
  });
  expect(await sees(own)).toEqual([]);
  expect(asked).toBe(1);
  put("/Home/Game/Levels", "more", "GLVL");
  await start("/Home/Game/Game");
  expect(asked).toBe(1);
  put("/Home/Game/Parts/Lib", "code", "shlb");
  await start("/Home/Game/Game");
  expect(asked).toBe(2);
});

test("a file named as a part of another one counts by itself too", async () => {
  answer = "own";
  put("/Home/Game/Game", "game");
  put("/Home/Game/Levels/One", "", "GLVL");
  put("/Home/Game/Whole", "", "TEXT", "\u0000\u0005\u0016\u0000\u0000\u0002\u0000\u0000");
  put("/Home/Game/Notes", "", "TEXT", "dear");
  await start("/Home/Game/Game");
  expect(asked).toBe(1);
  // The owner is a folder, a file that holds all of itself, nothing at all, and
  // a file that is no code.
  let count = asked;
  for (const name of ["._Levels", "%Whole", "._Gone", "%Notes"]) {
    put(`/Home/Game/${name}`, "code", "shlb");
    await start("/Home/Game/Game");
    expect([name, asked]).toEqual([name, ++count]);
    put(`/Home/Game/${name}`, "other code", "shlb");
    await start("/Home/Game/Game");
    expect([name, asked]).toEqual([name, ++count]);
  }
});

test("the companion of the program counts by itself too", async () => {
  answer = "own";
  put("/Home/Game/Game", "game");
  // The type of the program and nothing else: as AppleDouble keeps it.
  const double = "\0\x05\x16\x07\0\x02\0\0" + "\0".repeat(16) + "\0\x01";
  const entry = "\0\0\0\x09" + "\0\0\0\x26" + "\0\0\0\x20" + "APPL" + "\0".repeat(28);
  for (const [fork, count] of [
    ["code", 1],
    ["other code", 2],
    ["other code", 2],
  ] as const) {
    put("/Home/Game/%Game", fork, "shlb", double + entry);
    expect(await start("/Home/Game/Game")).not.toBeNull();
    expect([fork, asked]).toEqual([fork, count]);
  }
});

test("among other files it gets a copy, with its libraries", async () => {
  answer = "own";
  put("/Home/Desktop/Game", "game");
  put("/Home/Desktop/Lib", "code", "shlb");
  put("/Home/Desktop/Letter", "", "TEXT", "dear");
  put("/Home/Desktop/Other", "other");
  const own = await start("/Home/Desktop/Game");
  const folder = parent(required(own.path));
  expect(folder).toStartWith(`${DATA}/Kept/Game (`);
  expect(own).toMatchObject({ access: "own", guestPath: "/yore/Game" });
  expect((await files.list(folder)).map(({ name }) => name).sort()).toEqual(["Game", "Lib"]);
  expect(asked).toBe(1);
});

test("a neighbor's program always runs from a copy", async () => {
  for (const access of ["own", "files"] as const) {
    saved.clear();
    answer = access;
    put("/Neighbors/ann/Shared/Game/Game", "game");
    put("/Neighbors/ann/Shared/Game/Levels", "", "GLVL", "one");
    const it = await start("/Neighbors/ann/Shared/Game/Game");
    expect(it.path).toStartWith(`${DATA}/${access === "own" ? "Kept" : "Programs"}/Game`);
    expect((await sees(it)).includes("/Neighbors/ann/Shared")).toBe(false);
    expect(await files.stat(`${parent(required(it.path))}/Levels`)).not.toBeNull();
  }
});

test("one that lies right in a neighbor's share gets nothing else of the share", async () => {
  for (const access of ["own", "files"] as const) {
    saved.clear();
    answer = access;
    put("/Neighbors/ann/Shared/Game", "game");
    put("/Neighbors/ann/Shared/Letter", "dear");
    const it = await start("/Neighbors/ann/Shared/Game");
    expect(it.path).toStartWith(`${DATA}/`);
    expect(await files.stat(`${parent(required(it.path))}/Letter`)).toBeNull();
    expect((await sees(it)).includes("/Neighbors/ann/Shared")).toBe(false);
  }
});

test("the same program by two long names has two copies, and what one saved stays", async () => {
  answer = "files";
  put("/Neighbors/ann/Shared/A Very Long Name One", "game");
  put("/Neighbors/ann/Shared/Two/A Very Long Name Two", "game");
  const one = await start("/Neighbors/ann/Shared/A Very Long Name One");
  put(`${parent(required(one.path))}/Saved`, "mine");
  const two = await start("/Neighbors/ann/Shared/Two/A Very Long Name Two");
  expect(parent(required(two.path))).not.toBe(parent(required(one.path)));
  expect(await files.stat(required(one.path))).not.toBeNull();
  expect(await files.stat(`${parent(required(one.path))}/Saved`)).not.toBeNull();
  expect((await start("/Neighbors/ann/Shared/A Very Long Name One")).path).toBe(one.path);
});

test("less access never shares a System Folder with more", async () => {
  put("/Home/Game/Game", "game");
  answer = "own";
  const own = await start("/Home/Game/Game");
  saved.clear();
  answer = "files";
  const all = await start("/Home/Game/Game");
  expect(own.profile).not.toBe(all.profile);
  expect(new Set([own.profile, all.profile]).has(null)).toBe(false);
});

test("a program that keeps settings in its own file is not asked about again", async () => {
  answer = "files";
  put("/Home/Game/Game", "game, no settings");
  await run(await start("/Home/Game/Game"), [
    { offset: 6, text: "with" },
    { offset: 10, text: " settings, more" },
  ]);
  expect(await code("/Home/Game/Game")).toBe("game, with settings, more");
  expect((await start("/Home/Game/Game")).access).toBe("files");
  expect(asked).toBe(1);
});

test("such a program keeps its System Folder too", async () => {
  answer = "files";
  put("/Home/Game/Keeps", "Skeeps");
  const first = await start("/Home/Game/Keeps");
  await run(first, [{ offset: 0, text: "T" }]);
  const second = await start("/Home/Game/Keeps");
  expect(second.profile).toBe(first.profile);
  await run(second, [{ offset: 0, text: "U" }]);
  expect((await start("/Home/Game/Keeps")).profile).toBe(first.profile);
});

test("any other change to its file asks again", async () => {
  answer = "own";
  const path = "/Home/Game/Game";
  put(path, "game");
  let running = await start(path);
  put(path, "another");
  await run(running);
  running = await start(path);
  expect(asked).toBe(2);
  // Changed by both.
  await run(running, [{ offset: 0, text: "A" }]);
  running = await start(path);
  expect(asked).toBe(2);
  await volumeOf(running).settle();
  await run(running, [{ offset: 0, text: "S" }]);
  put(path, "something else");
  await running.ended();
  await start(path);
  expect(asked).toBe(3);
  // Or a library was put beside it meanwhile.
  running = await start(path);
  put("/Home/Game/Lib", "code", "shlb");
  await run(running, [{ offset: 0, text: "T" }]);
  await start(path);
  expect(asked).toBe(4);
});

test("what is kept for one program is not among the user’s files of another", async () => {
  answer = "files";
  put(`${DISK}/TeachText`, OURS);
  put("/Home/Game/Game", "game");
  const teach = parent(required((await start(`${DISK}/TeachText`)).path));
  put(`${DATA}/Kept/Other/Other`, "other");
  put("/Home/Library/berrrywine/Programs/App/app.ini", "", "TEXT");
  const drives = (await start("/Home/Game/Game")).mounts(files);
  for (const path of [
    `${teach}/TeachText`,
    `${DATA}/Kept/Other/Other`,
    "/Home/Library/berrrywine/Programs/App/app.ini",
  ]) {
    expect(await files.stat(path)).not.toBeNull();
    for (const { files: seen } of drives) expect(await seen.stat(path)).toBeNull();
  }
  // Its own copy is a folder of its own on its disk.
  const copy = await start(`${DISK}/TeachText`);
  expect(copy.guestPath).toBe("/program/TeachText");
  expect(copy.mounts(files).map(({ prefix, rootDir }) => [prefix, rootDir])).toEqual([
    ["/yore", "/"],
    ["/program", teach],
  ]);
});

test("a program that lies in the home folder itself is run from a copy", async () => {
  answer = "files";
  put("/Home/Game", "game");
  const it = await start("/Home/Game");
  expect(parent(required(it.path))).toStartWith(`${DATA}/Programs/Game `);
  expect(await sees(it)).toEqual(["/Home/Documents", "/Home/Desktop"]);
});

test("a copy with the user’s files keeps its settings, and is put back when others changed it", async () => {
  put(`${DISK}/TeachText`, OURS);
  const first = await start(`${DISK}/TeachText`);
  await run(first, [{ offset: 0, text: "M" }]);
  const second = await start(`${DISK}/TeachText`);
  expect(second.path).toBe(first.path);
  // No longer as it came: it has a System Folder that no unchanged one starts from.
  expect(second.profile).not.toBe(first.profile);
  expect(await code(required(second.path))).toBe(OURS.replace("T", "M"));
  put(required(second.path), "changed");
  const third = await start(`${DISK}/TeachText`);
  expect(await code(required(third.path))).toBe(OURS);
  expect(third.profile).toBe(first.profile);
  expect(asked).toBe(0);
});

test("the forms the engine reads are the program’s, and so is a change in them", async () => {
  answer = "own";
  const double = emptyApplication();
  put("/Home/Game/Game", "", "????");
  disk.set("/Home/Game/%Game", { type: "file", blob: new Blob([double as BlobPart]) });
  await start("/Home/Game/Game");
  expect(asked).toBe(1);
  await start("/Home/Game/Game");
  expect(asked).toBe(1);
  const changed = double.slice();
  changed[changed.length - 1] = 1;
  disk.set("/Home/Game/%Game", { type: "file", blob: new Blob([changed as BlobPart]) });
  await start("/Home/Game/Game");
  expect(asked).toBe(2);
});

test("a document is no program", async () => {
  put("/Home/Desktop/Letter", "", "TEXT");
  let refused = "";
  await gate.mayStart("/Home/Desktop/Letter").catch((error: unknown) => {
    refused = String(error);
  });
  expect(refused).toContain("“Letter” is not a Mac program");
});
