// Where drafts are kept, on a real filesystem: an app's own drafts in
// `<appDataFolder(app)>/Drafts`, and each of a program's document kinds in a
// folder of its own inside it, so two kinds of one program restore only their
// own drafts.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNativeVfs } from "../../apps/internal/native-app-vfs.ts";
import { applicationVfs, type VfsInstance } from "../../files/internal/vfs-instance.ts";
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
