import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRealFileSystem } from "./real-file-system.ts";
import { bunRealFileOperations } from "../../../platform/native/real-files.ts";
import type { RealFileOperations } from "../../../platform/real-files.ts";
import type { FileSystemHost } from "./files-binding.ts";

let root = "";
let home = "";
let appData = "";
let fs: FileSystemHost;

/** Where an inode is, found by walking the test's folder: portable, where
 *  macOS's `/.vol` is not (CI runs on Linux). */
function scanInodePath(base: string) {
  return async (device: number, inode: number): Promise<string | null> => {
    const walk = async (dir: string): Promise<string | null> => {
      for (const name of await readdir(dir)) {
        const path = join(dir, name);
        const info = await stat(path).catch(() => null);
        if (!info) continue;
        if (info.dev === device && info.ino === inode) return path;
        if (info.isDirectory()) {
          const found = await walk(path);
          if (found) return found;
        }
      }
      return null;
    };
    return walk(base);
  };
}

function testOps(base: string, homeDir: string): RealFileOperations {
  return { ...bunRealFileOperations(scanInodePath(base)), homeDirectory: () => homeDir };
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "yore-real-fs-")));
  home = join(root, "home");
  appData = join(root, "app-support");
  await mkdir(join(home, "Documents"), { recursive: true });
  fs = createRealFileSystem({ ops: testOps(root, home), appDataRoot: appData });
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function failure(call: () => unknown): Promise<{ code?: unknown; message: string } | null> {
  try {
    await call();
    return null;
  } catch (error) {
    return error as { code?: unknown; message: string };
  }
}

test("named folders are the Mac's; Yore-only ones are unsupported", async () => {
  expect(fs.folder("home")).toBe(home);
  expect(fs.folder("documents")).toBe(`${home}/Documents`);
  expect(fs.folder("pictures")).toBe(`${home}/Pictures`);
  expect(fs.folder("games")).toBe(`${home}/Documents/Games`);
  expect(fs.folder("trash")).toBe(`${home}/.Trash`);
  expect((await failure(() => fs.folder("shared")))?.code).toBe("ENOTSUP");
  expect((await failure(() => fs.folder("sync")))?.code).toBe("ENOTSUP");
  expect(fs.appDataFolder("text")).toBe(`${appData}/text`);
  expect(fs.appDataRoot()).toBe(appData);
  expect((await failure(() => fs.appDataFolder("../x")))?.code).toBe("EINVAL");
});

test("text written is UTF-8 on disk and reads back", async () => {
  const path = `${home}/Documents/a.txt`;
  await fs.writeText(path, "hé");
  expect(await fs.readText(path)).toBe("hé");
  expect([...(await readFile(path))]).toEqual([0x68, 0xc3, 0xa9]);
});

test("a note record becomes a plain file", async () => {
  const path = `${home}/Documents/n.txt`;
  await fs.write(path, { type: "note", body: "x" });
  const entry = await fs.read(path);
  expect(entry).toMatchObject({ type: "file", mime: "text/plain", name: "n.txt", path, size: 1 });
  expect(await readFile(path, "utf8")).toBe("x");
});

test("an image record's data URL is written as its bytes", async () => {
  const path = `${home}/Pictures/dot.png`;
  await fs.mkdir(`${home}/Pictures`);
  await fs.write(path, { type: "image", body: "data:image/png;base64,AAEC" });
  expect([...(await readFile(path))]).toEqual([0, 1, 2]);
  expect((await fs.read(path)).mime).toBe("image/png");
  await fs.writeBlob(path, new Uint8Array([9, 8]));
  expect([...new Uint8Array(await (await fs.readBlob(path)).arrayBuffer())]).toEqual([9, 8]);
});

test("a folder is a folder record; list sorts by name", async () => {
  const docs = `${home}/Documents`;
  await fs.writeText(`${docs}/b.txt`, "b");
  await fs.writeText(`${docs}/a.txt`, "a");
  await fs.mkdir(`${docs}/C`);
  expect((await fs.stat(docs))?.type).toBe("folder");
  const listed = await fs.list(docs);
  expect(listed.map((e) => e.name)).toEqual(["a.txt", "b.txt", "C"]);
  expect(listed.map((e) => e.type)).toEqual(["file", "file", "folder"]);
  expect(listed[0]?.path).toBe(`${docs}/a.txt`);
});

test("uniqueName numbers the way Finder does", async () => {
  const docs = `${home}/Documents`;
  expect(await fs.uniqueName(docs, "a.txt")).toBe("a.txt");
  await fs.writeText(`${docs}/a.txt`, "a");
  expect(await fs.uniqueName(docs, "a.txt")).toBe("a 2.txt");
  await fs.writeText(`${docs}/a 2.txt`, "a");
  expect(await fs.uniqueName(docs, "a.txt")).toBe("a 3.txt");
  await fs.mkdir(`${docs}/Folder`);
  expect(await fs.uniqueName(docs, "Folder")).toBe("Folder 2");
});

test("an id survives the backend's own saves, which replace the inode", async () => {
  const path = `${home}/Documents/doc.txt`;
  const id = (await fs.writeText(path, "one")).id;
  if (!id) throw new Error("no id");
  expect(id).toMatch(/^real:\d+:\d+$/);
  await fs.writeById(id, { type: "note", body: "two" });
  await fs.writeText(path, "three");
  expect((await fs.stat(path))?.id).toBe(id);
  expect(await fs.pathFor(id)).toBe(path);
  expect(await fs.readText(path)).toBe("three");
  expect((await fs.readById(id)).path).toBe(path);
  await fs.patchById(id, { body: "four" });
  expect(await fs.readText(path)).toBe("four");
});

test("rename, move, copy and remove act on the real files", async () => {
  const docs = `${home}/Documents`;
  const id = (await fs.writeText(`${docs}/a.txt`, "a")).id;
  if (!id) throw new Error("no id");
  await fs.renameById(id, { name: "b.txt" });
  expect(await fs.pathFor(id)).toBe(`${docs}/b.txt`);
  await fs.mkdir(`${docs}/Sub`);
  await fs.move(`${docs}/b.txt`, `${docs}/Sub/b.txt`);
  expect(await fs.pathFor(id)).toBe(`${docs}/Sub/b.txt`);
  await fs.copy(`${docs}/Sub`, `${docs}/Copy`);
  expect(await fs.readText(`${docs}/Copy/b.txt`)).toBe("a");
  await fs.remove(`${docs}/Sub`);
  expect(await fs.exists(`${docs}/Sub`)).toBe(false);
  expect(await fs.pathFor(id)).toBeNull();
  expect(await fs.statById(id)).toBeNull();
});

test("openWrite appends to the file", async () => {
  const path = `${home}/Documents/log.bin`;
  const writer = await fs.openWrite(path);
  await writer.write(new Uint8Array([1, 2]));
  await writer.write(new Blob([new Uint8Array([3])]));
  await writer.close();
  expect([...(await readFile(path))]).toEqual([1, 2, 3]);
  const more = await fs.openWrite(path, { append: true });
  expect(more.size).toBe(3);
  await more.write(new Uint8Array([4]));
  await more.close();
  expect([...(await readFile(path))]).toEqual([1, 2, 3, 4]);
});

test("mutations made through the backend notify its watchers", async () => {
  const docs = `${home}/Documents`;
  const events: { path: string; kind?: string; id?: string; to?: string }[] = [];
  const watch = fs.watch(docs, (event) => {
    events.push(event as { path: string; kind?: string; id?: string; to?: string });
  });
  const id = (await fs.writeText(`${docs}/a.txt`, "a")).id;
  await fs.rename(`${docs}/a.txt`, `${docs}/b.txt`);
  await fs.remove(`${docs}/b.txt`);
  watch.cancel();
  await fs.writeText(`${docs}/c.txt`, "c");
  expect(events).toContainEqual({ path: `${docs}/a.txt`, id });
  expect(events).toContainEqual(
    expect.objectContaining({ kind: "move", to: `${docs}/b.txt`, id }) as never,
  );
  expect(events).toContainEqual(expect.objectContaining({ kind: "remove", id }) as never);
  expect(events.some((e) => e.path.endsWith("c.txt"))).toBe(false);
});

test("history, sessions, aliases, mounts and the Trash are not this backend's", async () => {
  const path = `${home}/Documents/a.txt`;
  const id = (await fs.writeText(path, "a")).id ?? "";
  for (const call of [
    () => fs.listVersionsById(id),
    () => fs.listVersions(path),
    () => fs.readVersionById(id, 1),
    () => fs.restoreVersionById(id, 1),
    () => fs.deleteVersionById(id, 1),
    () => fs.checkpoint(path),
    () => fs.checkpointById(id),
    () => fs.labelVersion(path, 1, "x"),
    () => fs.labelVersionById(id, 1, "x"),
    () => fs.listSessions(path),
    () => fs.listSessionsById(id),
    () => fs.beginSession(path),
    () => fs.beginSessionById(id),
    () => fs.mkAlias(`${home}/Documents/al`, path),
    () => fs.emptyTrash(),
    () => fs.restoreFromTrash(`${home}/.Trash/a.txt`),
    // No file panels bound: nothing to hand the item to.
    () => fs.moveToTrash(path),
  ]) {
    expect((await failure(call))?.code).toBe("ENOTSUP");
  }
  // Unsupported async members reject rather than throw.
  const rejected = fs.listVersionsById(id).then(
    () => null,
    (error: unknown) => (error as { code?: unknown }).code,
  );
  expect(await rejected).toBe("ENOTSUP");
  expect(fs.isSharedPath(path)).toBe(false);
  expect(fs.isEjectable(home)).toBe(false);
  expect(fs.listMounts()).toEqual([]);
  expect(await fs.readFork(path, "rsrc")).toBeNull();
});

test("moveToTrash hands the item to the bound file panels", async () => {
  const { bindFilePanelHost } = await import("../../../platform/file-panels.ts");
  const path = `${home}/Documents/a.txt`;
  const id = (await fs.writeText(path, "a")).id;
  const trashed: string[] = [];
  const release = bindFilePanelHost({
    pick: () => Promise.resolve(null),
    trash: async (item) => {
      trashed.push(item);
      await rm(item);
      return `${home}/.Trash/a.txt`;
    },
  });
  const events: { kind?: string; id?: string }[] = [];
  const watch = fs.watch(home, (event) => {
    events.push(event as { kind?: string; id?: string });
  });
  try {
    expect(await fs.moveToTrash(path)).toBe(`${home}/.Trash/a.txt`);
  } finally {
    watch.cancel();
    release();
  }
  expect(trashed).toEqual([path]);
  expect(events).toContainEqual(expect.objectContaining({ kind: "remove", id }) as never);
});
