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

test("a range reader keeps its generation through every change, then lets it go", async () => {
  const { vfs, tree } = treeVfs();
  try {
    await vfs.init();
    await vfs.mkdir("/Home/Documents");
    await vfs.mkdir("/Home/Trash");
    const path = "/Home/Documents/disk.img";
    const original = new Uint8Array(300_000).map((_, i) => (i * 7) % 256);
    const bytesAt = (offset: number, length: number) => original.slice(offset, offset + length);
    type Source = {
      size: number;
      read(o: number, n: number): Promise<Uint8Array>;
      close(): Promise<void>;
    };
    const open = async () => (await vfs.openReadSource(path)) as unknown as Source;

    await vfs.write(path, { type: "file", blob: new Blob([original]) });
    const changes: Array<[string, () => Promise<unknown>]> = [
      ["overwrite", () => vfs.write(path, { type: "file", blob: new Blob(["short"]) })],
      [
        "append in place",
        async () => {
          const writer = await vfs.openWrite(path, { append: true });
          await writer.write(new Uint8Array([1, 2, 3]));
          await writer.close();
        },
      ],
      [
        "truncate",
        async () => {
          const writer = await vfs.openWrite(path, { append: true });
          await writer.truncate(10);
          await writer.close();
        },
      ],
      ["rename", () => vfs.rename(path, "/Home/Documents/renamed.img")],
      ["Trash", () => vfs.moveToTrash(path)],
      ["remove", () => vfs.remove(path)],
    ];
    for (const [label, change] of changes) {
      await vfs.write(path, { type: "file", blobs: [new Blob([original])] });
      const source = await open();
      expect(source.size).toBe(original.length);
      expect(await source.read(1000, 16)).toEqual(bytesAt(1000, 16));
      await change();
      expect({ label, bytes: await source.read(250_000, 32) }).toEqual({
        label,
        bytes: bytesAt(250_000, 32),
      });
      await source.close();
      // Nothing a closed reader held stays in the private area.
      expect(tree.paths().filter((p) => /^private\/history\/r[^/]+\/\d+$/.test(p))).toEqual([]);
      for (const leftover of ["/Home/Documents/renamed.img", path])
        if (await vfs.stat(leftover)) await vfs.remove(leftover);
      for (const entry of await vfs.list("/Home/Trash")) await vfs.remove(entry.path ?? "");
    }
  } finally {
    await vfs.dispose();
  }
});

async function seedFolder(vfs: ReturnType<typeof treeVfs>["vfs"], root: string) {
  await vfs.mkdir(root);
  await vfs.mkdir(`${root}/Inner`);
  for (let i = 0; i < 10; i++)
    await vfs.write(`${root}/n${String(i)}.txt`, { type: "note", body: `note ${String(i)}` });
  for (let i = 0; i < 4; i++)
    await vfs.write(`${root}/Inner/m${String(i)}.txt`, {
      type: "note",
      body: `inner ${String(i)}`,
    });
}

/** Records home writes and their overlap; `fail` throws for matching paths. */
function instrument(tree: ReturnType<typeof treeVfs>["tree"], fail?: (path: string) => boolean) {
  const log: string[] = [];
  let writing = 0;
  let overlap = 0;
  const write = tree.write.bind(tree);
  tree.write = async (path, data, options) => {
    writing += 1;
    overlap = Math.max(overlap, writing);
    log.push(`start ${path}`);
    await new Promise((resolve) => setTimeout(resolve, 3));
    try {
      if (fail?.(path)) throw new Error(`injected failure at ${path}`);
      await write(path, data, options);
    } finally {
      writing -= 1;
      log.push(`end ${path}`);
    }
  };
  const remove = tree.remove.bind(tree);
  tree.remove = async (path, options) => {
    log.push(`remove ${path}`);
    await remove(path, options);
  };
  return { log, overlap: () => overlap };
}

test("a folder copy on the tree storage overlaps up to four file creates", async () => {
  const { vfs, tree } = treeVfs();
  try {
    await vfs.init();
    await seedFolder(vfs, "/Home/Src");
    const probe = instrument(tree);
    const copied = await vfs.copy("/Home/Src", "/Home/Dst");
    expect(copied.path).toBe("/Home/Dst");
    expect(probe.overlap()).toBeGreaterThan(1);
    expect(probe.overlap()).toBeLessThanOrEqual(4);
    const texts = await vfs.readTexts([
      ...Array.from({ length: 10 }, (_, i) => `/Home/Dst/n${String(i)}.txt`),
      ...Array.from({ length: 4 }, (_, i) => `/Home/Dst/Inner/m${String(i)}.txt`),
    ]);
    expect(texts).toEqual([
      ...Array.from({ length: 10 }, (_, i) => `note ${String(i)}`),
      ...Array.from({ length: 4 }, (_, i) => `inner ${String(i)}`),
    ]);
    expect(tree.paths().some((p) => p.includes(".copy-"))).toBe(false);
  } finally {
    await vfs.dispose();
  }
});

test("a folder copy says what it copied, and leaves nothing once it is stopped", async () => {
  const { vfs, tree } = treeVfs();
  try {
    await vfs.init();
    await seedFolder(vfs, "/Home/Src");
    // (A note's text is in its record: only a file of bytes has a size to tell.)
    for (const name of ["film.bin", "Inner/reel.bin"])
      await vfs.write(`/Home/Src/${name}`, { type: "file", blob: new Blob(["some bytes"]) });
    const said: { name: string; done: number }[] = [];
    await vfs.copy("/Home/Src", "/Home/Dst", { onProgress: (progress) => said.push(progress) });
    const files = [...(await vfs.list("/Home/Src")), ...(await vfs.list("/Home/Src/Inner"))];
    const bytes = files.reduce(
      (sum, { type, size }) => sum + (type === "folder" ? 0 : (size ?? 0)),
      0,
    );
    expect(said.at(-1)?.done).toBe(bytes);
    expect(said.map(({ name }) => name)).toContain("m3.txt");
    // Stopped with some of it copied, and with all of it.
    for (const last of [1, bytes]) {
      const stop = new AbortController();
      const copying = vfs.copy("/Home/Src", "/Home/Stopped", {
        signal: stop.signal,
        onProgress: ({ done }) => {
          if (done >= last) stop.abort();
        },
      });
      expect(await copying.catch((error: unknown) => error === stop.signal.reason)).toBe(true);
      expect(await vfs.stat("/Home/Stopped")).toBeNull();
      expect(tree.paths().some((path) => path.includes(".copy-"))).toBe(false);
    }
    expect((await vfs.list("/Home/Src")).length).toBe((await vfs.list("/Home/Dst")).length);
  } finally {
    await vfs.dispose();
  }
});

test("a folder copy that meets a new destination or a failure leaves no stage and no late write", async () => {
  for (const scenario of ["collision", "failure"] as const) {
    const { vfs, tree } = treeVfs();
    try {
      await vfs.init();
      await seedFolder(vfs, "/Home/Src");
      let raced = false;
      const probe = instrument(tree, (path) => scenario === "failure" && path.endsWith("/n5.txt"));
      if (scenario === "collision") {
        // Someone else creates the destination while the copy is staging.
        const write = tree.write.bind(tree);
        tree.write = async (path, data, options) => {
          if (!raced && path.includes(".copy-")) {
            raced = true;
            await vfs.mkdir("/Home/Dst");
            await vfs.write("/Home/Dst/theirs.txt", { type: "note", body: "theirs" });
          }
          await write(path, data, options);
        };
      }
      const outcome = await vfs.copy("/Home/Src", "/Home/Dst").then(
        () => "copied",
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
      );
      expect(outcome).not.toBe("copied");
      const settledAt = probe.log.length;
      await new Promise((resolve) => setTimeout(resolve, 30));
      // Nothing was written after the copy gave up.
      expect(probe.log.slice(settledAt).filter((line) => line.startsWith("start"))).toEqual([]);
      // The stage went only once every write into it had ended. (A failed
      // create also removes its own file inside it, earlier.)
      const removal = probe.log.findIndex((line) => /^remove home\/\.copy-[^/]+$/.test(line));
      expect(removal).toBeGreaterThan(-1);
      let lastEnd = -1;
      probe.log.forEach((line, at) => {
        if (line.startsWith("end home/.copy-")) lastEnd = at;
      });
      expect(removal).toBeGreaterThan(lastEnd);
      expect(tree.paths().some((p) => p.includes(".copy-"))).toBe(false);
      if (scenario === "collision") {
        expect(outcome).toContain("EEXIST");
        expect(await vfs.readText("/Home/Dst/theirs.txt")).toBe("theirs");
        expect((await vfs.list("/Home/Dst")).map((e) => e.name)).toEqual(["theirs.txt"]);
      } else expect(outcome).toContain("injected failure");
    } finally {
      await vfs.dispose();
    }
  }
});

test("the Trash takes an item as what it was, or leaves it where it is", async () => {
  const tree = createMemoryByteTree();
  const meta = createMemoryMetaStore();
  const userFs = createTreeUserFs(createTreeUserFsStorage({ tree, meta, name: "tree:trash-test" }));
  let isFull = false;
  const patch = userFs.patch.bind(userFs);
  const vfs = createVfsInstance({
    userFs: {
      ...userFs,
      patch: (...args: Parameters<typeof patch>) =>
        isFull ? Promise.reject(new Error("no room")) : patch(...args),
    },
    mountedVolumes: appVolumes(userFs, catalog),
    fileContent: createFetchFileContentHost(new URL("../../../../../", import.meta.url)),
  });
  try {
    await vfs.init();
    await vfs.mkdir("/Home/Trash");
    await vfs.mkdir("/Home/Documents");
    await vfs.write("/Home/Documents/tmp-1", { type: "file", blob: new Blob(["letter"]) });

    isFull = true;
    const refused = await vfs
      .moveToTrash("/Home/Documents/tmp-1", "/Home/Documents/Letter.txt")
      .then(
        () => false,
        () => true,
      );
    expect(refused).toBe(true);
    expect(await vfs.readText("/Home/Documents/tmp-1")).toBe("letter");
    expect(await vfs.list("/Home/Trash")).toEqual([]);

    isFull = false;
    const trashed = await vfs.moveToTrash("/Home/Documents/tmp-1", "/Home/Documents/Letter.txt");
    expect(trashed).toBe("/Home/Trash/Letter.txt");
    expect(await vfs.restoreFromTrash(trashed)).toBe("/Home/Documents/Letter.txt");

    // For one item only: another one that has its path stays.
    const letter = "/Home/Documents/Letter.txt";
    const id = (await vfs.stat(letter))?.id ?? "";
    for (const call of [
      () => vfs.remove(letter, { id: "another" }),
      () => vfs.moveToTrash(letter, letter, { id: "another" }),
      () => vfs.copy(letter, "/Home/Documents/Copy.txt", { id: "another" }),
    ])
      expect(
        await call().then(
          () => null,
          (error: unknown) => (error as { code?: unknown }).code,
        ),
      ).toBe("EBUSY");
    expect(await vfs.readText(letter)).toBe("letter");
    await vfs.remove(letter, { id });
    expect(await vfs.stat(letter)).toBeNull();
  } finally {
    await vfs.dispose();
  }
});
