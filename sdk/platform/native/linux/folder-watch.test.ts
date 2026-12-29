import { afterEach, expect, test } from "bun:test";
import {
  closeSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  renameSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IN, parseFolderEvents, watchFolder, type FolderEvent } from "./folder-watch.ts";

const ends: (() => void)[] = [];
afterEach(() => {
  for (const end of ends.splice(0).reverse()) end();
});
function folder(): string {
  const path = mkdtempSync(join(tmpdir(), "yore-folder-watch-"));
  ends.push(() => {
    rmSync(path, { recursive: true, force: true });
  });
  return path;
}

test("the kernel's events are read with and without a name", () => {
  const bytes = new Uint8Array(16 + 16 + 16);
  const view = new DataView(bytes.buffer);
  view.setInt32(0, 7, true);
  view.setUint32(4, IN.create | IN.isDir, true);
  view.setUint32(12, 16, true);
  bytes.set(new TextEncoder().encode("Trip"), 16);
  view.setInt32(32, -1, true);
  view.setUint32(36, IN.overflow, true);
  expect(parseFolderEvents(bytes)).toEqual([
    { folder: 7, mask: IN.create | IN.isDir, name: "Trip" },
    { folder: -1, mask: IN.overflow, name: "" },
  ]);
});

/** A kernel that says what the test has it say. */
function said() {
  const waiting: FolderEvent[] = [];
  const folders = new Map<string, number>();
  let last = 0;
  return {
    waiting,
    folders,
    open: () => ({
      add(path: string) {
        folders.set(path, ++last);
        return last;
      },
      remove(number: number) {
        for (const [path, of] of folders) if (of === number) folders.delete(path);
      },
      read: () => waiting.splice(0),
      close() {},
    }),
  };
}

test("when the kernel lost count everything is looked at, and watched anew", async () => {
  const root = folder();
  mkdirSync(join(root, "Trip"));
  const kernel = said();
  const heard: [string, string | null][] = [];
  const watch = watchFolder(root, { recursive: true }, (...news) => heard.push(news), {
    open: kernel.open,
    readMs: 5,
  });
  ends.push(() => {
    watch.close();
  });
  expect([...kernel.folders.values()]).toEqual([1, 2]);
  kernel.waiting.push({ folder: -1, mask: IN.overflow, name: "" });
  for (let i = 0; i < 500 && !heard.length; i++) await Bun.sleep(10);
  await Bun.sleep(30);
  expect(heard).toEqual([["lost", null]]);
  expect([...kernel.folders.values()]).toEqual([3, 4]);
});

test.skipIf(process.platform !== "linux")(
  "a file is told once it is written, and what comes with a folder too",
  async () => {
    const root = folder();
    const elsewhere = folder();
    const heard = new Set<string>();
    const watch = watchFolder(
      root,
      { recursive: true },
      (event, name) => heard.add(name ?? event),
      { readMs: 5 },
    );
    ends.push(() => {
      watch.close();
    });
    /** What was heard, once there is as much as `least`, and a while after. */
    const take = async (least = 1) => {
      for (let i = 0; i < 500 && heard.size < least; i++) await Bun.sleep(10);
      await Bun.sleep(60);
      const names = [...heard].sort();
      heard.clear();
      return names;
    };
    const fd = openSync(join(root, "long.txt"), "w");
    writeSync(fd, "half");
    expect(await take(0)).toEqual([]);
    closeSync(fd);
    expect(await take()).toEqual(["long.txt"]);
    linkSync(join(root, "long.txt"), join(root, "other.txt"));
    expect(await take()).toContain("other.txt");
    mkdirSync(join(elsewhere, "Trip/Day"), { recursive: true });
    writeFileSync(join(elsewhere, "Trip/Day/plan.txt"), "plan");
    renameSync(join(elsewhere, "Trip"), join(root, "Trip"));
    expect(await take(3)).toEqual(["Trip", "Trip/Day", "Trip/Day/plan.txt"]);
    renameSync(join(root, "Trip"), join(root, "Tour"));
    await take();
    writeFileSync(join(root, "Tour/Day/more.txt"), "more");
    expect(await take()).toEqual(["Tour/Day/more.txt"]);
    renameSync(root, join(elsewhere, "moved"));
    expect(await take(2)).toEqual(["lost", "rename"]);
  },
);
