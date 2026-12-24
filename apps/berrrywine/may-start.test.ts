// Which Windows programs start, with what, and from where.

import { afterAll, beforeAll, beforeEach, expect, mock, test } from "bun:test";
import { required } from "../../sdk/std/testing/required.ts";
import { setPermissionsWorkerTransport } from "../../sdk/system/scripting/internal/permissions.ts";
import { bindVfsFolders } from "../../sdk/system/testing/internal/folders.ts";
import { WINE_DEMOS } from "./catalog.ts";
import { demoDir } from "./demos-store.ts";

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
const { mayStart } = await import("./may-start.ts");

const saved = new Map<string, "always" | "never">();
const releases: (() => void)[] = [];
beforeAll(() => {
  releases.push(
    bindVfsFolders(),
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

const disk = new Map<string, Blob>();
/** What files are called that came in under another name. */
const called = new Map<string, string>();
const parent = (path: string) => path.slice(0, path.lastIndexOf("/"));
const files = {
  stat: (path: string) => Promise.resolve(disk.has(path) ? { path, type: "file" } : null),
  list: (path: string) => {
    const names = new Map<string, string>();
    for (const file of disk.keys())
      if (file.startsWith(`${path}/`)) {
        const [name = "", ...rest] = file.slice(path.length + 1).split("/");
        names.set(name, rest.length ? "folder" : "file");
      }
    return Promise.resolve(
      [...names].map(([name, type]) => ({
        name,
        type,
        path: `${path}/${name}`,
        origName: called.get(`${path}/${name}`),
      })),
    );
  },
  readBlob: (path: string) => Promise.resolve(required(disk.get(path))),
  mkdir: () => Promise.resolve(),
  write: (path: string, record: { blob?: Blob }) => {
    disk.set(path, required(record.blob));
    return Promise.resolve();
  },
};
const put = (path: string, text: string) => disk.set(path, new Blob([text]));
async function start(path: string) {
  const bytes = new Uint8Array(await required(disk.get(path)).arrayBuffer());
  return mayStart(
    files as unknown as Parameters<typeof mayStart>[0],
    { path, type: "file" },
    path.slice(path.lastIndexOf("/") + 1),
    bytes,
  );
}
const names = (it: Awaited<ReturnType<typeof start>>) =>
  required(it)
    .siblings.map(({ relPath }) => relPath)
    .sort();

beforeEach(() => {
  disk.clear();
  called.clear();
  saved.clear();
  asked = 0;
  answer = null;
});

test("Cancel starts nothing", async () => {
  put("/Home/Game/game.exe", "MZ game");
  expect(await start("/Home/Game/game.exe")).toBeNull();
  expect(asked).toBe(1);
});

test("in a folder of its own all code counts, whatever it is called, and data does not", async () => {
  answer = "own";
  put("/Home/Game/game.exe", "MZ game");
  put("/Home/Game/level.dat", "one");
  expect(await start("/Home/Game/game.exe")).toMatchObject({ access: "own", dir: "/Home/Game" });
  put("/Home/Game/level.dat", "two");
  await start("/Home/Game/game.exe");
  expect(asked).toBe(1);
  for (const [count, name] of [
    "a.dll",
    "b.ocx",
    "c.drv",
    "d.cpl",
    "e.scr",
    "bin/f.bin",
  ].entries()) {
    put(`/Home/Game/${name}`, "MZ more");
    await start("/Home/Game/game.exe");
    expect([name, asked]).toEqual([name, count + 2]);
  }
});

test("among other files, “Run” runs a copy with the libraries beside it", async () => {
  answer = "own";
  put("/Home/Desktop/game.exe", "MZ game");
  put("/Home/Desktop/lib.dll", "MZ lib");
  put("/Home/Desktop/other.exe", "MZ other");
  put("/Home/Desktop/letter.txt", "dear");
  const it = await start("/Home/Desktop/game.exe");
  expect(it?.dir).toStartWith("/Home/Library/berrrywine/Kept/game.exe (");
  expect(names(it)).toEqual(["lib.dll"]);
  put("/Home/Desktop/lib.dll", "MZ another");
  await start("/Home/Desktop/game.exe");
  expect(asked).toBe(2);
});

test("among other files, “Run with My Files” leaves out code nobody was asked about", async () => {
  answer = "files";
  put("/Home/Desktop/game.exe", "MZ game");
  put("/Home/Desktop/lib.dll", "MZ lib");
  put("/Home/Desktop/other.exe", "MZ other");
  put("/Home/Desktop/letter.txt", "dear");
  const it = await start("/Home/Desktop/game.exe");
  expect(it).toMatchObject({ access: "files", dir: "/Home/Desktop" });
  expect(names(it)).toEqual(["letter.txt", "lib.dll"]);
});

test.each(["own", "files"] as const)(
  "a program from another computer runs from a copy (%s)",
  async (access) => {
    answer = access;
    // Right in the share: with its libraries.
    put("/Neighbors/ann/Shared/game.exe", "MZ game");
    put("/Neighbors/ann/Shared/lib.dll", "MZ lib");
    put("/Neighbors/ann/Shared/letter.txt", "dear");
    const alone = await start("/Neighbors/ann/Shared/game.exe");
    expect(alone).toMatchObject({ access });
    expect(alone?.dir).toStartWith("/Home/Library/berrrywine/Kept/game.exe (");
    expect(names(alone)).toEqual(["lib.dll"]);
    // In a folder of its own there: with all of that.
    put("/Neighbors/ann/Shared/Game/game.exe", "MZ another game");
    put("/Neighbors/ann/Shared/Game/levels/one.dat", "one");
    const whole = await start("/Neighbors/ann/Shared/Game/game.exe");
    expect(whole?.dir).toStartWith("/Home/Library/berrrywine/Kept/game.exe (");
    expect(names(whole)).toEqual(["levels/one.dat"]);
  },
);

test("no name that a file came in under leads out of the copy", async () => {
  answer = "own";
  const game = "/Neighbors/ann/Shared/Game";
  put(`${game}/game.exe`, "MZ game");
  for (const [name, origName] of Object.entries({
    a1: "Level One.dat",
    a2: "../../planted.dll",
    a3: "..",
    a4: "data\\..\\..\\planted.dll",
  })) {
    put(`${game}/levels/${name}`, name);
    called.set(`${game}/levels/${name}`, origName);
  }
  const it = await start(`${game}/game.exe`);
  expect(names(it)).toEqual(["Level One.dat", "a2", "a3", "a4"].map((name) => `levels/${name}`));
  expect([...disk.keys()].filter((path) => path.includes("planted"))).toEqual([]);
});

test("a program that lies in the home folder itself gets nothing of the Library", async () => {
  answer = "files";
  put("/Home/game.exe", "MZ game");
  put("/Home/letter.txt", "dear");
  put("/Home/Library/executor/Profiles/x/System", "system");
  put("/Home/Library/lib.dll", "MZ lib");
  const it = await start("/Home/game.exe");
  expect(it).toMatchObject({ access: "files", dir: "/Home" });
  expect(names(it)).toEqual(["letter.txt"]);
  // One that lies in the Library has only what is its own from there.
  put("/Home/Library/notes/game.exe", "MZ other game");
  put("/Home/Library/notes/note", "note");
  const kept = await start("/Home/Library/notes/game.exe");
  expect(kept?.dir).toStartWith("/Home/Library/berrrywine/Kept/game.exe (");
  expect(names(kept)).toEqual([]);
});

test("a stranger’s program among a catalog program’s files is asked about and gets no place there", async () => {
  answer = "own";
  const dir = demoDir(required(WINE_DEMOS[0]));
  put(`${dir}/stranger.exe`, "MZ stranger");
  put(`${dir}/settings.ini`, "x=1");
  const it = await start(`${dir}/stranger.exe`);
  expect(asked).toBe(1);
  expect(it?.access).toBe("own");
  expect(parent(required(it).dir)).toBe("/Home/Library/berrrywine/Kept");
  saved.clear();
  answer = "files";
  const more = required(await start(`${dir}/stranger.exe`));
  expect(more).toMatchObject({ access: "files", dir: it?.dir });
  expect(more.registry).toHaveLength(64);
});

test.each(["own", "files"] as const)(
  "the user’s programs each have a registry (%s)",
  async (it) => {
    answer = it;
    put("/Home/A/a.exe", "MZ one");
    put("/Home/B/a.exe", "MZ two");
    const [a, b] = [await start("/Home/A/a.exe"), await start("/Home/B/a.exe")];
    expect(a?.registry).toHaveLength(64);
    expect(a?.registry).not.toBe(b?.registry);
  },
);

test("what was checked is what runs, whoever writes there meanwhile", async () => {
  answer = "files";
  put("/Home/Game/game.exe", "MZ game");
  put("/Home/Game/lib.dll", "MZ lib");
  const it = required(await start("/Home/Game/game.exe"));
  put("/Home/Game/lib.dll", "MZ changed");
  put("/Home/Game/planted.dll", "MZ planted");
  expect(names(it)).toEqual(["lib.dll"]);
  expect(new TextDecoder().decode(required(it.siblings[0]).bytes)).toBe("MZ lib");
  await start("/Home/Game/game.exe");
  expect(asked).toBe(2);
});
