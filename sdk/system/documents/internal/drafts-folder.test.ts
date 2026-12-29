// Where drafts are kept, on a real filesystem: an app's own drafts in
// `<appDataFolder(app)>/Drafts`, and each of a program's document kinds in a
// folder of its own inside it, so two kinds of one program restore only their
// own drafts.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNativeVfs } from "../../apps/internal/native-app-vfs.ts";
import {
  applicationVfs,
  type AppVfs,
  type VfsInstance,
} from "../../files/internal/vfs-instance.ts";
import { vfsAppDataFolder } from "../../files/internal/vfs-folders.ts";
import { createDraft, draftsDir, isDraftPath, restoreDrafts, type DocumentCfg } from "../model.ts";

let instance: VfsInstance;

beforeAll(async () => {
  instance = createNativeVfs({
    rootDirectory: await mkdtemp(join(tmpdir(), "yore-drafts-")),
    catalog: {},
  });
  await instance.init();
});

afterAll(async () => {
  await instance.dispose();
});

function cfg(app: string, draftsFolder: string | undefined, opened: string[]): DocumentCfg {
  return {
    vfs: applicationVfs(instance),
    app,
    appLabel: draftsFolder ?? app,
    ...(draftsFolder ? { draftsFolder } : {}),
    draftBody: { type: "file", body: "" },
    open: (path) => void opened.push(path),
  };
}

test("an app's own drafts stay in its Drafts folder", async () => {
  const own = cfg("textish", undefined, []);
  const path = await createDraft(own);
  expect(path).toBe(`${vfsAppDataFolder("textish")}/Drafts/Draft`);
  expect(draftsDir(own, own.vfs ?? applicationVfs(instance))).toBe(
    `${vfsAppDataFolder("textish")}/Drafts`,
  );
  // One made from a file goes by its name.
  expect(await createDraft(own, "notes")).toBe(`${vfsAppDataFolder("textish")}/Drafts/notes`);
  expect(await createDraft(own, "notes")).toBe(`${vfsAppDataFolder("textish")}/Drafts/notes 2`);
});

/** A disk that compares names without capitals and accents' spellings, and
 *  writes over what has the name. */
function looseDisk(failsToList = false) {
  const files = new Map<string, { name: string; body: unknown }>();
  const key = (path: string) => path.normalize("NFC").toLowerCase();
  const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
  const vfs = {
    appDataFolder: vfsAppDataFolder,
    folder: () => "/Home",
    mkdir: () => Promise.resolve({}),
    list: () =>
      failsToList
        ? Promise.reject(new Error("EIO: i/o error, scandir"))
        : Promise.resolve([...files.values()].map(({ name }) => ({ name, type: "file" }))),
    write: (path: string, { body }: { body: unknown }) => {
      files.set(key(path), { name: nameOf(path), body });
      return Promise.resolve({});
    },
    move: async (from: string, to: string) => {
      await Promise.resolve();
      const moved = files.get(key(from));
      if (!moved) throw Object.assign(new Error(from), { code: "ENOENT" });
      if (files.has(key(to))) throw Object.assign(new Error(to), { code: "EEXIST" });
      files.delete(key(from));
      files.set(key(to), { ...moved, name: nameOf(to) });
    },
    remove: (path: string) => Promise.resolve(void files.delete(key(path))),
  } as unknown as AppVfs;
  const make = async (name: string | undefined, body: string) => {
    const path = await createDraft(
      { vfs, app: "textish", appLabel: "T", draftBody: { type: "file", body }, open: () => {} },
      name,
    );
    return nameOf(path);
  };
  return {
    make,
    kept: () => [...files.values()].map(({ name, body }) => `${name}: ${String(body)}`),
  };
}

test("a draft never replaces a file whose name the disk takes for the same", async () => {
  const { make, kept } = looseDisk();
  await make("Report", "one");
  expect(await make("report", "two")).toBe("report 2");
  await make("caf\u00e9", "three");
  expect(await make("cafe\u0301", "four")).toBe("cafe\u0301 2");
  // Two at once.
  expect((await Promise.all([make("a", "5"), make("a", "6")])).sort()).toEqual(["a", "a 2"]);
  expect(kept().sort()).toEqual(
    [
      "Report: one",
      "report 2: two",
      "caf\u00e9: three",
      "cafe\u0301 2: four",
      "a: 5",
      "a 2: 6",
    ].sort(),
  );
});

test("a draft replaces nothing where the folder cannot be listed", async () => {
  const { make, kept } = looseDisk(true);
  await make(undefined, "one");
  expect(await make(undefined, "two")).toBe("Draft 2");
  expect(kept()).toEqual(["Draft: one", "Draft 2: two"]);
});

test("a draft's name is one a file can have", async () => {
  const { make } = looseDisk();
  expect(await make("a/b\0c", "")).toBe("a-b-c");
  expect(await make(".bashrc", "")).toBe("bashrc");
  expect(await make("..", "")).toBe("Draft");
  expect(await make(" ", "")).toBe("Draft 2");
  const long = await make("\u{1f98a}".repeat(100), "");
  expect(long).toBe("\u{1f98a}".repeat(30));
});

test("two kinds of one program keep and restore only their own drafts", async () => {
  const jotsOpened: string[] = [];
  const sketchesOpened: string[] = [];
  const jots = cfg("droplet:pad", "Jots", jotsOpened);
  const sketches = cfg("droplet:pad", "Sketches", sketchesOpened);
  const jot = await createDraft(jots);
  const sketch = await createDraft(sketches);
  expect(jot).toBe(`${vfsAppDataFolder("droplet:pad")}/Drafts/Jots/Draft`);
  expect(sketch).toBe(`${vfsAppDataFolder("droplet:pad")}/Drafts/Sketches/Draft`);
  expect(isDraftPath(jots, jot)).toBe(true);
  expect(isDraftPath(jots, sketch)).toBe(false);

  expect(await restoreDrafts(jots)).toBe(1);
  expect(jotsOpened).toEqual([jot]);
  expect(await restoreDrafts(sketches)).toBe(1);
  expect(sketchesOpened).toEqual([sketch]);
});
