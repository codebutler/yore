// The tree storage behind the real dispatcher: what apps and Wren reach
// through Files must behave as it does over the IndexedDB and SQLite stores.
import { expect, test } from "bun:test";

import { fixturePromise } from "../../../../std/testing/promise.ts";
import { createFetchFileContentHost } from "../../../../platform/fetch-file-content.ts";
import { appVolumes } from "../../../apps/internal/app-volumes.ts";
import type { NativeFileCatalog } from "../../../apps/internal/native-file-volume.ts";
import { createVfsInstance } from "../vfs-instance.ts";
import { createMemoryByteTree, createMemoryMetaStore } from "./memory-tree-store.ts";
import { createTreeUserFs, createTreeUserFsStorage } from "./tree-user-fs.ts";

const catalog = Object.freeze({
  fixture: Object.freeze({
    label: "Fixture",
    kind: "app",
    category: "app",
    module: () => fixturePromise(() => ({})),
  }),
}) satisfies NativeFileCatalog;

function treeVfs() {
  const tree = createMemoryByteTree();
  const meta = createMemoryMetaStore();
  const userFs = createTreeUserFs(createTreeUserFsStorage({ tree, meta, name: "tree:vfs-test" }));
  const vfs = createVfsInstance({
    userFs,
    mountedVolumes: appVolumes(userFs, catalog),
    fileContent: createFetchFileContentHost(new URL("../../../../../", import.meta.url)),
  });
  return { vfs, tree, meta };
}

test("Files over the tree storage: reads, copies, Trash, writers and sessions", async () => {
  const { vfs, tree } = treeVfs();
  try {
    await vfs.init();
    await vfs.mkdir("/Home/Documents");
    await vfs.write("/Home/Documents/a.txt", { type: "note", body: "alpha" });
    await vfs.write("/Home/Documents/b.bin", { type: "file", blob: new Blob(["beta"]) });
    await tree.write("home/Documents/plain.txt", new Blob(["plain"]));

    // Ordered batch reads with duplicates, misses and a folder.
    expect(
      await vfs.readTexts([
        "/Home/Documents/b.bin",
        "/Home/Documents/a.txt",
        "/Home/Documents/missing.txt",
        "/Home/Documents/a.txt",
        "/Home/Documents",
        "/Home/Documents/plain.txt",
      ]),
    ).toEqual(["beta", "alpha", null, "alpha", null, "plain"]);

    // A copy is a new file with its own id; a folder copy keeps contents.
    const original = await vfs.stat("/Home/Documents/a.txt");
    const copied = await vfs.copy("/Home/Documents/a.txt", "/Home/Documents/a copy.txt");
    expect(copied.id).not.toBe(original?.id);
    expect(await vfs.readText("/Home/Documents/a copy.txt")).toBe("alpha");
    await vfs.copy("/Home/Documents", "/Home/Backup");
    expect(
      (await vfs.list("/Home/Backup")).map((e) => e.name).sort((a, b) => a.localeCompare(b)),
    ).toEqual(["a copy.txt", "a.txt", "b.bin", "plain.txt"]);
    expect(tree.paths().some((p) => p.includes(".copy-"))).toBe(false);

    // Trash keeps identity and history; restore puts it back.
    await vfs.checkpoint("/Home/Documents/a.txt", { label: "first" });
    await vfs.mkdir("/Home/Trash");
    const trashed = await vfs.moveToTrash("/Home/Documents/a.txt");
    expect((await vfs.stat(trashed))?.id).toBe(original?.id);
    expect(await vfs.stat("/Home/Documents/a.txt")).toBeNull();
    const restored = await vfs.restoreFromTrash(trashed);
    expect(restored).toBe("/Home/Documents/a.txt");
    expect((await vfs.stat(restored))?.id).toBe(original?.id);
    expect((await vfs.listVersions("/Home/Documents/a.txt")).map((v) => v.label)).toContain(
      "first",
    );

    // A progressive writer appends, aborts, and resumes where it stopped.
    const writer = await vfs.openWrite("/Home/Documents/dl.bin");
    await writer.write(new Uint8Array([1, 2]));
    await writer.write(new Uint8Array([3]));
    await writer.abort();
    const resumed = await vfs.openWrite("/Home/Documents/dl.bin", { append: true });
    expect(resumed.size).toBe(3);
    await resumed.write(new Uint8Array([4]));
    await resumed.close();
    expect([
      ...new Uint8Array(await (await vfs.readBlob("/Home/Documents/dl.bin")).arrayBuffer()),
    ]).toEqual([1, 2, 3, 4]);
    expect([
      ...new Uint8Array(await (await tree.read("home/Documents/dl.bin")).arrayBuffer()),
    ]).toEqual([1, 2, 3, 4]);

    // An explicit session brackets its writes and ends with a close version.
    const session = await vfs.beginSession("/Home/Documents/a.txt", { app: "text" });
    await vfs.writeText("/Home/Documents/a.txt", "alpha 2", { session: session.id });
    await session.end();
    const sessions = await vfs.listSessions("/Home/Documents/a.txt");
    const row = sessions.find((s) => s.sid === session.id);
    expect(row).toMatchObject({ app: "text", implicit: false, writes: 1 });
    expect(row?.endedAt).not.toBeNull();
    expect(await vfs.readText("/Home/Documents/a.txt")).toBe("alpha 2");

    // Rename through the dispatcher follows the id.
    await vfs.rename("/Home/Documents/b.bin", "/Home/Documents/renamed.bin");
    expect(await vfs.readText("/Home/Documents/renamed.bin")).toBe("beta");
  } finally {
    await vfs.dispose();
  }
});

test("Blobs a caller keeps outlive overwrite, rename, Trash and removal", async () => {
  const { vfs } = treeVfs();
  try {
    await vfs.init();
    await vfs.mkdir("/Home/Documents");
    await vfs.mkdir("/Home/Trash");
    const path = "/Home/Documents/big.bin";
    const original = new Uint8Array(200_000).map((_, i) => i % 251);
    await vfs.write(path, { type: "file", blob: new Blob([original]), mime: "application/x-test" });
    const bytes = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());

    const read = await vfs.readBlob(path);
    const stat = (await vfs.stat(path))?.blob;
    if (!(stat instanceof Blob)) throw new Error("stat has no Blob");
    const slice = read.slice(1000, 1010);
    // readURL's object URL serves a stable copy; the dispatcher revokes it
    // when the file changes, as it does for every backend.
    const url = await vfs.readURL(path);
    expect(new Uint8Array(await (await fetch(url)).arrayBuffer())).toEqual(original);
    // A listing is metadata: no tree Blob to die.
    const [listed] = await vfs.list("/Home/Documents");
    expect(listed?.blob).toBeUndefined();
    expect(listed?.size).toBe(200_000);

    await vfs.write(path, { type: "file", blob: new Blob([new Uint8Array(150_000).fill(7)]) });
    await vfs.rename(path, "/Home/Documents/moved.bin");
    const trashed = await vfs.moveToTrash("/Home/Documents/moved.bin");
    await vfs.remove(trashed);

    expect(await bytes(read)).toEqual(original);
    expect(await bytes(stat)).toEqual(original);
    expect(await bytes(slice)).toEqual(original.slice(1000, 1010));
    expect(read.type).toBe("application/x-test");
  } finally {
    await vfs.dispose();
  }
});
