// What a copy to this computer leaves when Yore ends in the middle of it, and
// what the next start makes of that.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bindTestStorage } from "../../../platform/storage-test-fixture.ts";
import { fixturePromise } from "../../../std/testing/promise.ts";
import { createNativeSqliteUserFs } from "./backends/native-sqlite-user-fs.ts";
import { createVfsInstance, type BackendFs, type VfsInstance } from "./vfs-instance.ts";
import type { endCopies } from "./unfinished-copies.ts";

const MB = 1024 * 1024;
const SIZE = 40 * MB;
const NOTES = "yore.files.copying";
const local = new Map<string, string>();
let root = "";
let vfs: VfsInstance;
let unbind = () => {};
/** The bytes there; past `until`, nothing comes any more. */
let until = Infinity;
let stopped = () => {};

const file = { id: "far:1", name: "a.bin", type: "file", path: "/a.bin", size: SIZE };
const far: BackendFs = {
  elsewhere: true,
  list: () => fixturePromise(() => [file]),
  stat: (sub) => fixturePromise(() => (sub === file.path ? file : null)),
  read: () => fixturePromise(() => file),
  readsRanges: () => true,
  openReadSource: () =>
    fixturePromise(() => ({
      size: SIZE,
      read(at: number, count: number) {
        if (at < until) return Promise.resolve(new Uint8Array(count).fill(7));
        stopped();
        return new Promise<Uint8Array>(() => {});
      },
      close: () => Promise.resolve(),
    })),
};

beforeEach(async () => {
  local.clear();
  unbind = bindTestStorage(local);
  until = Infinity;
  root = mkdtempSync(join(tmpdir(), "yore-copies-"));
  vfs = createVfsInstance({ userFs: createNativeSqliteUserFs({ rootDirectory: root }) });
  await vfs.init();
  vfs.mount("/Far", far, {});
});
afterEach(() => {
  unbind();
  rmSync(root, { recursive: true, force: true });
});

const names = async () =>
  (await vfs.list("/Home/Documents", { hidden: true }))
    .map((entry) => entry.name ?? "")
    .sort((a, b) => a.localeCompare(b));
const parts = async () => (await names()).filter((name) => name.startsWith(".copy-"));

/** The next start knows only what was noted. */
let starts = 0;
async function nextStart(): Promise<void> {
  const fresh = (await import(`./unfinished-copies.ts?start=${String(starts++)}`)) as {
    endCopies: typeof endCopies;
  };
  await fresh.endCopies(vfs);
}

test("the part of a copy that was cut off goes at the next start, and nothing else does", async () => {
  const before = await names();
  // Hidden, and named so, but nobody noted it here.
  const others = `.copy-${crypto.randomUUID()}`;
  await vfs.write(`/Home/Documents/${others}`, { type: "file", blob: new Blob(["the user's"]) });
  until = 36 * MB;
  const cut = new Promise<void>((resolve) => {
    stopped = resolve;
  });
  void vfs.copy("/Far/a.bin", "/Home/Documents/a.bin");
  await cut;
  // What has been stored by then is there, and is not touched while it is made.
  expect(await parts()).toHaveLength(2);
  const { endCopies: now } = await import("./unfinished-copies.ts");
  await now(vfs);
  expect(await parts()).toHaveLength(2);
  await nextStart();
  expect(await names()).toEqual([others, ...before]);
  expect(local.has(NOTES)).toBe(false);
});

test("a copy that is done, or that fails, leaves no note", async () => {
  await vfs.copy("/Far/a.bin", "/Home/Documents/a.bin");
  expect((await vfs.stat("/Home/Documents/a.bin"))?.size).toBe(SIZE);
  expect(local.has(NOTES)).toBe(false);
  const failing: BackendFs = {
    ...far,
    openReadSource: () =>
      fixturePromise(() => ({
        size: SIZE,
        read: () => Promise.reject(new Error("gone")),
        close: () => Promise.resolve(),
      })),
  };
  vfs.mount("/Gone", failing, {});
  const why = await vfs.copy("/Gone/a.bin", "/Home/Documents/b.bin").catch(String);
  expect(why).toContain("gone");
  expect(await parts()).toEqual([]);
  expect(local.has(NOTES)).toBe(false);
});

test("a copy that was whole gets its name, or one beside it", async () => {
  const note = async (path: string) => {
    const part = `/Home/Documents/.copy-${crypto.randomUUID()}`;
    await vfs.write(part, { type: "file", blob: new Blob(["whole"]), size: 5 });
    return { part, path, size: 5 };
  };
  const notes = [
    await note("/Home/Documents/w.txt"),
    await note("/Home/Documents/w.txt"),
    // Not one of ours, whatever it says, and one that is gone.
    { part: "/Home/Documents/w.txt", path: "/Home/Documents/x.txt", size: 1 },
    { ...(await note("/Home/y")), part: `/Home/.copy-${crypto.randomUUID()}` },
    "nonsense",
  ];
  local.set(NOTES, JSON.stringify(notes));
  await nextStart();
  expect((await names()).filter((name) => name.startsWith("w"))).toHaveLength(2);
  expect((await vfs.stat("/Home/Documents/w (2).txt"))?.size).toBe(5);
  expect(await (await vfs.readBlob("/Home/Documents/w.txt")).text()).toBe("whole");
  expect(local.has(NOTES)).toBe(false);
});
