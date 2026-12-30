import { describe, expect, test } from "bun:test";

import { defineUserFsConformance } from "../user-fs-conformance.test.ts";
import type { UserFsBackend } from "../user-fs-contract.ts";
import { createWriter, recordParts, storedPartsPayload } from "../open-write.ts";
import { QUIET_MS } from "../versions-policy.ts";
import { APPEND_NOT_UNDONE } from "./tree-store.ts";
import {
  createMemoryByteTree,
  createMemoryMetaStore,
  type FaultPoint,
  type Faults,
  type MemoryByteTree,
  type MemoryMetaStore,
} from "./memory-tree-store.ts";
import {
  createTreeUserFs,
  createTreeUserFsStorage,
  type TreeUserFsStorage,
} from "./tree-user-fs.ts";

interface Disk {
  tree: MemoryByteTree;
  meta: MemoryMetaStore;
  faults: Faults;
  clock: { now: number };
}

function newDisk(): Disk {
  const faults: Faults = {};
  const clock = { now: 1_000_000 };
  return {
    tree: createMemoryByteTree(faults, () => clock.now),
    meta: createMemoryMetaStore(faults),
    faults,
    clock,
  };
}

function open(disk: Disk): {
  fs: ReturnType<typeof createTreeUserFs>;
  storage: TreeUserFsStorage;
} {
  const storage = createTreeUserFsStorage({
    tree: disk.tree,
    meta: disk.meta,
    name: "tree:test",
    ownerId: "owner",
    now: () => disk.clock.now,
  });
  return { fs: createTreeUserFs(storage, { now: () => disk.clock.now }), storage };
}

async function text(tree: MemoryByteTree, path: string) {
  return (await tree.read(path)).text();
}

defineUserFsConformance(
  "tree storage (memory)",
  () => {
    const disk = newDisk();
    // (The contract tells one state of a file from another by its time.)
    Object.defineProperty(disk.clock, "now", { get: () => Date.now() });
    return open(disk).fs;
  },
  { preservesBlobParts: false },
);

describe("tree storage layout", () => {
  test("names and bytes are the literal tree; attributes are rows", async () => {
    const disk = newDisk();
    const { fs } = open(disk);
    await fs.init();
    await fs.mkdir("/Documents", { icon: "px-folder" });
    const note = await fs.write("/Documents/a.txt", {
      type: "note",
      body: "hello",
      icon: "px-note",
    });
    expect(disk.tree.paths().filter((p) => p.startsWith("home/") && p !== "home/")).toEqual([
      "home/Documents/",
      "home/Documents/a.txt",
    ]);
    expect(await text(disk.tree, "home/Documents/a.txt")).toBe("hello");
    const row = disk.meta.rows("entries").find((r) => r.id === note.id);
    expect(row?.attrs).toEqual({ type: "note", icon: "px-note" });
    expect(JSON.stringify(row)).not.toContain("hello");
    const listed = await fs.list("/Documents");
    expect(listed.map((r) => [r.name, r.type, r.body, r.icon])).toEqual([
      ["a.txt", "note", "hello", "px-note"],
    ]);
  });

  test("an ordinary file has a path id until identity is promised, then keeps it", async () => {
    const disk = newDisk();
    const { fs } = open(disk);
    await fs.init();
    await disk.tree.mkdir("home/Drop");
    await disk.tree.write("home/Drop/photo.png", new Blob([new Uint8Array([1, 2, 3])]));
    const [found] = await fs.list("/Drop");
    expect(found?.id).toBe("p:Drop/photo.png");
    expect(found?.type).toBe("file");
    expect(found?.mime).toBe("image/png");
    expect(found?.size).toBe(3);
    expect(disk.meta.rows("entries")).toEqual([]);
    const renamed = await fs.renameById(found?.id ?? "", { name: "renamed.png" });
    expect(renamed.id).toBe("p:Drop/photo.png");
    expect(await fs.pathFor("p:Drop/photo.png")).toBe("/Drop/renamed.png");
    expect(await fs.statById("p:Drop/photo.png")).toMatchObject({ name: "renamed.png", size: 3 });
    // A newcomer at the old path never inherits the id the renamed file took.
    await disk.tree.write("home/Drop/photo.png", new Blob(["new"]));
    const newcomer = await fs.stat("/Drop/photo.png");
    expect(newcomer?.id).toBe("p1:Drop/photo.png");
    await fs.writeById(newcomer?.id ?? "", { type: "file", blob: new Blob(["newer"]) });
    expect(await (await disk.tree.read("home/Drop/photo.png")).text()).toBe("newer");
    const kept = await fs.stat("/Drop/renamed.png");
    expect(kept?.id).toBe("p:Drop/photo.png");
    const keptBlob = kept?.blob;
    if (!(keptBlob instanceof Blob)) throw new Error("renamed file has no Blob");
    expect(new Uint8Array(await keptBlob.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
    // The same holds once the newcomer is removed and another arrives.
    await fs.remove("/Drop/photo.png");
    await disk.tree.write("home/Drop/photo.png", new Blob(["third"]));
    expect((await fs.stat("/Drop/photo.png"))?.id).toBe("p2:Drop/photo.png");
    expect(await fs.statById("p1:Drop/photo.png")).toBeNull();
  });

  test("data URL bodies are stored as their bytes and read back unchanged", async () => {
    const disk = newDisk();
    const { fs } = open(disk);
    await fs.init();
    const body = "data:image/png;base64,iVBORw0KGgo=";
    await fs.write("/pic.png", { type: "image", body });
    expect([...new Uint8Array(await (await disk.tree.read("home/pic.png")).arrayBuffer())]).toEqual(
      [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    );
    expect((await fs.stat("/pic.png"))?.body).toBe(body);
    const loose = "data:text/plain,hi%20there";
    await fs.write("/loose.txt", { type: "note", body: loose });
    expect((await fs.stat("/loose.txt"))?.body).toBe(loose);
  });

  test("autosaves in a burst replace live bytes directly; the pre-burst file moves to history", async () => {
    const disk = newDisk();
    const { fs } = open(disk);
    await fs.init();
    const doc = await fs.write("/doc.txt", { type: "note", body: "v0" }, { source: "editor" });
    disk.clock.now += QUIET_MS + 1;
    const commitsBefore = disk.meta.commits;
    await fs.writeById(doc.id, { type: "note", body: "v1" }, { source: "editor" });
    const firstSave = disk.meta.commits - commitsBefore;
    expect(firstSave).toBe(2); // intent, then metadata with the intent's removal
    for (const body of ["v2", "v3", "v4"]) {
      disk.clock.now += 1000;
      const before = disk.meta.commits;
      await fs.writeById(doc.id, { type: "note", body }, { source: "editor" });
      expect(disk.meta.commits - before).toBe(1);
    }
    expect(await text(disk.tree, "home/doc.txt")).toBe("v4");
    const versions = await fs.listVersionsById(doc.id);
    expect(versions).toHaveLength(1);
    const kept = await fs.readVersionById(doc.id, versions[0]?.vid ?? -1);
    expect(kept?.snapshot.body).toBe("v0");
    expect(disk.tree.paths().filter((p) => p.startsWith("private/history/r"))).toHaveLength(2);
    expect(disk.meta.rows("intents")).toEqual([]);
  });

  test("a checkpoint costs no copy; the next edit moves the file into history", async () => {
    const disk = newDisk();
    const { fs } = open(disk);
    await fs.init();
    const big = new Uint8Array(200_000).fill(7);
    const doc = await fs.write("/big.bin", { type: "file", blob: new Blob([big]) });
    const before = disk.tree.paths();
    const version = await fs.checkpointById(doc.id, "milestone");
    expect(disk.tree.paths()).toEqual(before);
    await fs.writeById(doc.id, { type: "file", blob: new Blob(["small"]) });
    const restored = await fs.readVersionById(doc.id, version?.vid ?? -1);
    const blob = restored?.snapshot.blob;
    if (!(blob instanceof Blob)) throw new Error("version has no Blob");
    const bytes = new Uint8Array(await blob.arrayBuffer());
    expect(bytes.length).toBe(200_000);
    expect(bytes.every((b) => b === 7)).toBe(true);
    expect(await text(disk.tree, "home/big.bin")).toBe("small");
  });

  test("progressive writes append in place", async () => {
    const disk = newDisk();
    const { fs } = open(disk);
    await fs.init();
    const writes: string[] = [];
    const write = disk.tree.write.bind(disk.tree);
    disk.tree.write = (path, data, options) => {
      if (path.startsWith("home/")) writes.push(options?.append ? "append" : "replace");
      return write(path, data, options);
    };
    const writer = await createWriter(
      "/dl.bin",
      {
        async load() {
          const rec = await fs.stat("/dl.bin");
          return rec ? { parts: recordParts(rec) } : null;
        },
        async save(parts, meta) {
          await fs.write("/dl.bin", {
            type: "file",
            ...storedPartsPayload(parts),
            mime: "application/octet-stream",
            size: meta.size,
            versioning: meta.versioning,
          });
        },
      },
      {},
      new Map(),
    );
    for (let i = 0; i < 5; i++) await writer.write(new Uint8Array(100_000).fill(i));
    await writer.close();
    // The empty file is created, then every chunk lands in place.
    expect(writes).toEqual(["replace", "append", "append", "append", "append", "append"]);
    const resumed = await createWriter(
      "/dl.bin",
      {
        async load() {
          const rec = await fs.stat("/dl.bin");
          return rec ? { parts: recordParts(rec) } : null;
        },
        async save(parts, meta) {
          await fs.write("/dl.bin", {
            type: "file",
            ...storedPartsPayload(parts),
            size: meta.size,
          });
        },
      },
      { append: true },
      new Map(),
    );
    await resumed.write(new Uint8Array([9]));
    await resumed.close();
    expect(writes.at(-1)).toBe("append");
    const blob = (await fs.stat("/dl.bin"))?.blobs as Blob[];
    expect(blob[0]?.size).toBe(500_001);
  });

  test("renaming a folder moves its files and keeps every id", async () => {
    const disk = newDisk();
    const { fs } = open(disk);
    await fs.init();
    await fs.mkdir("/A");
    await fs.mkdir("/A/B");
    const inner = await fs.write("/A/B/c.txt", { type: "note", body: "c" });
    await disk.tree.write("home/A/plain.bin", new Blob(["plain"]));
    await fs.move("/A", "/Z");
    expect(disk.tree.paths().filter((p) => p.startsWith("home/") && p !== "home/")).toEqual([
      "home/Z/",
      "home/Z/B/",
      "home/Z/B/c.txt",
      "home/Z/plain.bin",
    ]);
    expect(await fs.pathFor(inner.id)).toBe("/Z/B/c.txt");
    expect(await fs.pathFor("p:A/plain.bin")).toBe("/Z/plain.bin");
  });

  test("forks are private files that versions share until they change", async () => {
    const disk = newDisk();
    const { fs } = open(disk);
    await fs.init();
    const rec = await fs.write("/app", {
      type: "file",
      blob: new Blob(["data"]),
      forks: { rsrc: new Blob(["rsrc-1"], { type: "application/x-mac-resource-fork" }) },
    });
    const version = await fs.checkpointById(rec.id);
    await fs.patchById(rec.id, { forks: { rsrc: new Blob(["rsrc-2"]) } });
    const live = await fs.stat("/app");
    expect(await (live?.forks as Record<string, Blob> | undefined)?.rsrc?.text()).toBe("rsrc-2");
    const prior = await fs.readVersionById(rec.id, version?.vid ?? -1);
    const fork = (prior?.snapshot.forks as Record<string, Blob> | undefined)?.rsrc;
    expect(await fork?.text()).toBe("rsrc-1");
    expect(fork?.type).toBe("application/x-mac-resource-fork");
    expect(
      disk.tree.paths().filter((p) => p.startsWith("private/forks/") && !p.endsWith("/")),
    ).toHaveLength(2);
    await fs.deleteVersionById(rec.id, version?.vid ?? -1);
    expect(
      disk.tree.paths().filter((p) => p.startsWith("private/forks/") && !p.endsWith("/")),
    ).toHaveLength(1);
  });

  test("removing a folder removes its descendants' rows and history", async () => {
    const disk = newDisk();
    const { fs } = open(disk);
    await fs.init();
    await fs.mkdir("/F");
    const doc = await fs.write("/F/d.txt", { type: "note", body: "1" });
    await fs.checkpointById(doc.id);
    await fs.writeById(doc.id, { type: "note", body: "2" });
    await fs.remove("/F");
    expect(disk.tree.paths().filter((p) => !p.endsWith("/"))).toEqual([]);
    expect(disk.meta.rows("entries")).toEqual([]);
    expect(disk.meta.rows("versions")).toEqual([]);
  });

  test("a quota failure before the decision leaves the old file and no stage", async () => {
    const disk = newDisk();
    const { fs } = open(disk);
    await fs.init();
    const doc = await fs.write("/q.txt", { type: "note", body: "old" });
    disk.clock.now += QUIET_MS + 1;
    disk.tree.quota = 10;
    expect(fs.writeById(doc.id, { type: "note", body: "x".repeat(100) })).rejects.toMatchObject({
      code: "ENOSPC",
    });
    await Promise.resolve();
    disk.tree.quota = Number.POSITIVE_INFINITY;
    expect((await fs.stat("/q.txt"))?.body).toBe("old");
    expect(
      disk.tree.paths().filter((p) => p.startsWith("private/stage/") && p !== "private/stage/"),
    ).toEqual([]);
    expect(disk.meta.rows("intents")).toEqual([]);
  });
});

describe("tree storage when an append cannot be taken back", () => {
  // A binding that cannot cut a failed append back says so; the caller
  // hears an I/O error that says part of it may remain, not "out of space".
  test("the error says the file may end with part of the append", async () => {
    const disk = newDisk();
    const { fs } = open(disk);
    await fs.init();
    const store = {
      async load() {
        const rec = await fs.stat("/dl.bin");
        return rec ? { parts: recordParts(rec) } : null;
      },
      async save(parts: Blob[], meta: { size: number }) {
        await fs.write("/dl.bin", { type: "file", ...storedPartsPayload(parts), size: meta.size });
      },
    };
    const writer = await createWriter("/dl.bin", store, {}, new Map());
    await writer.write(new Uint8Array(10));
    const write = disk.tree.write.bind(disk.tree);
    disk.tree.write = (path, data, options) => {
      if (options?.append) {
        const error = new Error(
          "QuotaExceededError: no space; the part already appended could not be taken back",
        );
        error.name = APPEND_NOT_UNDONE;
        return Promise.reject(error);
      }
      return write(path, data, options);
    };
    const failed = await writer.write(new Uint8Array(10)).then(
      () => null,
      (error: unknown) => error,
    );
    expect(failed).toMatchObject({ code: "EIO" });
    expect((failed as Error).message).toContain("may remain");
    expect(writer.size).toBe(10);
  });
});

describe("tree storage: a create is acknowledged only once it is whole", () => {
  const bytesOf = async (fs: UserFsBackend, path: string) =>
    Array.from(new Uint8Array(await new Blob(recordParts(await fs.stat(path))).arrayBuffer()));
  const markers = (disk: Disk) => disk.meta.rows("creating");

  test("an acknowledged create survives an immediate restart, empty or not", async () => {
    const disk = newDisk();
    const { fs } = open(disk);
    await fs.init();
    await fs.write("/a.bin", { type: "file", blob: new Blob([new Uint8Array([1, 2, 3])]) });
    await fs.write("/empty.bin", { type: "file", blob: new Blob([]) });
    // No later commit of any kind: the process ends here.
    const after = open(disk);
    await after.fs.init();
    expect(await bytesOf(after.fs, "/a.bin")).toEqual([1, 2, 3]);
    expect((await after.fs.stat("/empty.bin"))?.size).toBe(0);
    expect(markers(disk)).toEqual([]);
    expect(after.storage.recovery?.abandonedCreates).toBe(0);
  });

  test("concurrent creates: one never finished goes; the others, and their commits, do not take its marker", async () => {
    const disk = newDisk();
    const { fs } = open(disk);
    await fs.init();
    await fs.write("/a.bin", { type: "file", blob: new Blob([new Uint8Array([1])]) });
    // B's bytes never land: OPFS shows its file, empty, and then the tab dies.
    const write = disk.tree.write.bind(disk.tree);
    disk.tree.write = async (path, data, options) => {
      if (path.endsWith("b.bin")) {
        await write(path, new Blob([]), options);
        return new Promise<void>(() => {});
      }
      return write(path, data, options);
    };
    void fs.write("/b.bin", { type: "file", blob: new Blob([new Uint8Array([2, 2])]) });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(markers(disk).map((row) => (row as { id: string }).id)).toHaveLength(1);
    // Unrelated commits while B is pending: another create and an edit.
    await fs.write("/c.bin", { type: "file", blob: new Blob([new Uint8Array([3, 3, 3])]) });
    await fs.write("/a.bin", { type: "file", blob: new Blob([new Uint8Array([9])]) });
    expect(markers(disk)).toHaveLength(1);
    disk.tree.write = write;
    const after = open(disk);
    await after.fs.init();
    expect(await after.fs.stat("/b.bin")).toBeNull();
    expect(disk.tree.paths().some((p) => p.endsWith("b.bin"))).toBe(false);
    expect(await bytesOf(after.fs, "/a.bin")).toEqual([9]);
    expect(await bytesOf(after.fs, "/c.bin")).toEqual([3, 3, 3]);
    expect(markers(disk)).toEqual([]);
    expect(after.storage.recovery?.abandonedCreates).toBe(1);
  });

  test("creates acknowledged together share marker commits and all survive a restart", async () => {
    const disk = newDisk();
    const { fs } = open(disk);
    await fs.init();
    let markerCommits = 0;
    const transact = disk.meta.transact.bind(disk.meta);
    disk.meta.transact = (mode, operation, options) =>
      transact(
        mode,
        async (tx) => {
          const del = tx.delete.bind(tx);
          let counted = false;
          tx.delete = async (store, key) => {
            if (store === "creating" && !counted) {
              counted = true;
              markerCommits += 1;
              // A commit takes a few milliseconds, as IndexedDB's does.
              await new Promise((resolve) => setTimeout(resolve, 3));
            }
            return del(store, key);
          };
          return operation(tx);
        },
        options,
      );
    // The bytes take a moment to land, as OPFS writes do, so several creates
    // finish while one marker commit is under way.
    const write = disk.tree.write.bind(disk.tree);
    disk.tree.write = async (path, data, options) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return write(path, data, options);
    };
    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        fs.write(`/p${String(i)}.bin`, { type: "file", blob: new Blob([new Uint8Array([i])]) }),
      ),
    );
    disk.tree.write = write;
    expect(markerCommits).toBeLessThan(20);
    const after = open(disk);
    await after.fs.init();
    for (let i = 0; i < 20; i++) expect(await bytesOf(after.fs, `/p${String(i)}.bin`)).toEqual([i]);
    expect(markers(disk)).toEqual([]);
  });

  /** Removing `name` fails once; later removals work. */
  const failRemoveOnce = (disk: Disk, name: string) => {
    let failed = false;
    disk.faults.before = (point) => {
      if (!failed && point.kind === "tree" && point.op === "remove" && point.path.endsWith(name)) {
        failed = true;
        const error = new Error("The file is in use");
        error.name = "NoModificationAllowedError";
        throw error;
      }
    };
  };
  /** The next transaction that deletes a creating marker fails. */
  const failMarkerClearOnce = (disk: Disk) => {
    const transact = disk.meta.transact.bind(disk.meta);
    let failed = false;
    disk.meta.transact = (mode, operation, options) =>
      transact(
        mode,
        async (tx) => {
          const del = tx.delete.bind(tx);
          tx.delete = (store, key) => {
            if (!failed && store === "creating") {
              failed = true;
              throw new Error("IndexedDB refused the commit");
            }
            return del(store, key);
          };
          return operation(tx);
        },
        options,
      );
  };
  /** A half-made file is absent to every lookup: path, listing and id. */
  const expectUnavailable = async (fs: UserFsBackend, path: string, id: string) => {
    expect(await fs.stat(path)).toBeNull();
    expect((await fs.list("/")).map((e) => e.name)).not.toContain(path.slice(1));
    expect(await fs.statById(id)).toBeNull();
    expect(await fs.pathFor(id)).toBeNull();
    expect(await rejection(fs.readById(id))).not.toBeNull();
  };
  const rejection = (run: Promise<unknown>) =>
    run.then(
      () => null,
      (error: unknown) => error,
    );

  test("a failed create whose file cannot be removed keeps its row and marker for the next start", async () => {
    const disk = newDisk();
    const { fs } = open(disk);
    await fs.init();
    disk.tree.quota = 10;
    failRemoveOnce(disk, "q.bin");
    expect(
      await rejection(fs.write("/q.bin", { type: "file", blob: new Blob(["x".repeat(100)]) })),
    ).toMatchObject({ code: "ENOSPC" });
    disk.tree.quota = Number.POSITIVE_INFINITY;
    disk.faults.before = undefined;
    // The recovery record survives the failed cleanup, and the half-made
    // file is shown to nobody meanwhile.
    expect(markers(disk)).toHaveLength(1);
    expect(disk.tree.paths().some((p) => p.endsWith("q.bin"))).toBe(true);
    await expectUnavailable(fs, "/q.bin", (markers(disk)[0] as { id: string }).id);
    const after = open(disk);
    await after.fs.init();
    expect(await after.fs.stat("/q.bin")).toBeNull();
    expect(disk.tree.paths().some((p) => p.endsWith("q.bin"))).toBe(false);
    expect(markers(disk)).toEqual([]);
    // And the same create, retried, lands.
    await after.fs.write("/q.bin", { type: "file", blob: new Blob([new Uint8Array([7])]) });
    expect(await bytesOf(after.fs, "/q.bin")).toEqual([7]);
  });

  test("a marker that cannot be cleared, and a file that cannot be removed, still roll back at the next start", async () => {
    const disk = newDisk();
    const { fs } = open(disk);
    await fs.init();
    failMarkerClearOnce(disk);
    failRemoveOnce(disk, "m.bin");

    expect(
      await rejection(
        fs.write("/m.bin", { type: "file", blob: new Blob([new Uint8Array([1, 2])]) }),
      ),
    ).not.toBeNull();
    disk.faults.before = undefined;
    expect(markers(disk)).toHaveLength(1);
    const after = open(disk);
    await after.fs.init();
    expect(await after.fs.stat("/m.bin")).toBeNull();
    expect(disk.tree.paths().some((p) => p.endsWith("m.bin"))).toBe(false);
    expect(markers(disk)).toEqual([]);
  });

  test("a folder made but not acknowledged is removed with its row, or kept whole when it cannot be", async () => {
    const disk = newDisk();
    const { fs } = open(disk);
    await fs.init();
    failMarkerClearOnce(disk);
    expect(await rejection(fs.mkdir("/Made"))).not.toBeNull();
    // Removed in-session: no row, no directory, no marker.
    expect(await fs.stat("/Made")).toBeNull();
    expect(disk.tree.paths().some((p) => p.includes("Made"))).toBe(false);
    expect(markers(disk)).toEqual([]);
    // When the directory cannot be removed, its row and marker stay; the next
    // start keeps the folder, which exists (making one is atomic).
    failMarkerClearOnce(disk);
    failRemoveOnce(disk, "Kept");
    expect(await rejection(fs.mkdir("/Kept"))).not.toBeNull();
    disk.faults.before = undefined;
    expect(markers(disk)).toHaveLength(1);
    expect((await fs.stat("/Kept"))?.type).toBe("folder");
    const after = open(disk);
    await after.fs.init();
    expect((await after.fs.stat("/Kept"))?.type).toBe("folder");
    expect(markers(disk)).toEqual([]);
  });

  test("a recovery that cannot remove a file still opens, keeps the marker, and finishes later", async () => {
    const disk = newDisk();
    const { fs } = open(disk);
    await fs.init();
    await fs.write("/keep.bin", { type: "file", blob: new Blob([new Uint8Array([4, 4])]) });
    const write = disk.tree.write.bind(disk.tree);
    disk.tree.write = async (path, data, options) => {
      if (path.endsWith("r.bin")) {
        await write(path, new Blob([]), options);
        return new Promise<void>(() => {});
      }
      return write(path, data, options);
    };
    void fs.write("/r.bin", { type: "file", blob: new Blob([new Uint8Array([2])]) });
    await new Promise((resolve) => setTimeout(resolve, 5));
    disk.tree.write = write;
    failRemoveOnce(disk, "r.bin");
    const stuck = open(disk);
    await stuck.fs.init();
    disk.faults.before = undefined;
    // The half-made file is shown to nobody, its bytes still on disk; the
    // rest of /Home works; the unfinished create is still recorded.
    const pendingId = (markers(disk)[0] as { id: string }).id;
    expect(disk.tree.paths().some((p) => p.endsWith("r.bin"))).toBe(true);
    await expectUnavailable(stuck.fs, "/r.bin", pendingId);
    expect(await bytesOf(stuck.fs, "/keep.bin")).toEqual([4, 4]);
    await stuck.fs.write("/other.bin", { type: "file", blob: new Blob([new Uint8Array([5])]) });
    expect(markers(disk)).toHaveLength(1);
    const after = open(disk);
    await after.fs.init();
    expect(await after.fs.stat("/r.bin")).toBeNull();
    expect(markers(disk)).toEqual([]);
    expect(await bytesOf(after.fs, "/other.bin")).toEqual([5]);
  });

  test("a change at a half-made file retries its removal, and is refused while it cannot", async () => {
    const disk = newDisk();
    const { fs } = open(disk);
    await fs.init();
    disk.tree.quota = 10;
    // The file cannot be removed: during the failed create and on a retry.
    let failures = 2;
    disk.faults.before = (point) => {
      if (
        failures > 0 &&
        point.kind === "tree" &&
        point.op === "remove" &&
        point.path.endsWith("h.bin")
      ) {
        failures -= 1;
        const error = new Error("The file is in use");
        error.name = "NoModificationAllowedError";
        throw error;
      }
    };
    expect(
      await rejection(fs.write("/h.bin", { type: "file", blob: new Blob(["x".repeat(100)]) })),
    ).toMatchObject({ code: "ENOSPC" });
    disk.tree.quota = Number.POSITIVE_INFINITY;
    const halfMade = (markers(disk)[0] as { id: string }).id;
    // A retry while the removal still fails: a clear refusal, nothing changed.
    expect(
      await rejection(fs.write("/h.bin", { type: "file", blob: new Blob([new Uint8Array([1])]) })),
    ).toMatchObject({ code: "EBUSY" });
    await expectUnavailable(fs, "/h.bin", halfMade);
    // Once the removal works, the retry replaces it.
    await fs.write("/h.bin", { type: "file", blob: new Blob([new Uint8Array([6, 6])]) });
    expect(await bytesOf(fs, "/h.bin")).toEqual([6, 6]);
    expect(markers(disk)).toEqual([]);
    expect(
      disk.meta.rows("entries").filter((row) => (row as { name: string }).name === "h.bin"),
    ).toHaveLength(1);
    const after = open(disk);
    await after.fs.init();
    expect(await bytesOf(after.fs, "/h.bin")).toEqual([6, 6]);
  });

  test("a folder holding a half-made file is moved or removed only once the file is gone", async () => {
    const disk = newDisk();
    const { fs } = open(disk);
    await fs.init();
    await fs.mkdir("/F");
    await fs.write("/F/ok.bin", { type: "file", blob: new Blob([new Uint8Array([3])]) });
    disk.tree.quota = 70;
    const stuck = (point: { kind: string; op?: string; path?: string }) => {
      if (point.kind === "tree" && point.op === "remove" && point.path?.endsWith("half.bin")) {
        const error = new Error("The file is in use");
        error.name = "NoModificationAllowedError";
        throw error;
      }
    };
    disk.faults.before = stuck;
    expect(
      await rejection(fs.write("/F/half.bin", { type: "file", blob: new Blob(["x".repeat(200)]) })),
    ).toMatchObject({ code: "ENOSPC" });
    disk.tree.quota = Number.POSITIVE_INFINITY;
    expect(await rejection(fs.move("/F", "/G"))).toMatchObject({ code: "EBUSY" });
    expect(await rejection(fs.remove("/F", { recursive: true }))).toMatchObject({ code: "EBUSY" });
    expect((await fs.list("/F")).map((e) => e.name)).toEqual(["ok.bin"]);
    expect(await fs.stat("/G")).toBeNull();
    expect(markers(disk)).toHaveLength(1);
    // Other files in the folder are still reachable and changeable.
    await fs.write("/F/ok.bin", { type: "file", blob: new Blob([new Uint8Array([4])]) });
    expect(await bytesOf(fs, "/F/ok.bin")).toEqual([4]);
    disk.faults.before = undefined;
    await fs.remove("/F", { recursive: true });
    expect(await fs.stat("/F")).toBeNull();
    expect(disk.tree.paths().some((p) => p.endsWith("half.bin"))).toBe(false);
    expect(markers(disk)).toEqual([]);
  });

  test("a create whose record outlives its removed file keeps the path for the next file", async () => {
    const disk = newDisk();
    const { fs } = open(disk);
    await fs.init();
    disk.tree.quota = 10;
    failMarkerClearOnce(disk);
    expect(
      await rejection(fs.write("/a.bin", { type: "file", blob: new Blob(["x".repeat(100)]) })),
    ).toMatchObject({ code: "ENOSPC" });
    disk.tree.quota = Number.POSITIVE_INFINITY;
    const stale = (markers(disk)[0] as { id: string }).id;
    await expectUnavailable(fs, "/a.bin", stale);
    await fs.write("/a.bin", { type: "file", blob: new Blob([new Uint8Array([7])]) });
    expect(markers(disk)).toEqual([]);
    const after = open(disk);
    await after.fs.init();
    expect(await bytesOf(after.fs, "/a.bin")).toEqual([7]);
    expect(disk.meta.rows("entries").some((r) => (r as { id: string }).id === stale)).toBe(false);
  });

  test("an unfinished create over a row with no file still goes at the next start", async () => {
    const disk = newDisk();
    const { fs } = open(disk);
    await fs.init();
    const old = await fs.write("/z.bin", { type: "file", blob: new Blob([new Uint8Array([5])]) });
    // A row whose file is gone, as an outside change to the byte tree leaves.
    await disk.tree.remove("home/z.bin");
    expect(disk.meta.rows("entries").some((r) => (r as { id: string }).id === old.id)).toBe(true);
    const write = disk.tree.write.bind(disk.tree);
    disk.tree.write = async (path, data, options) => {
      if (path.endsWith("z.bin")) {
        await write(path, new Blob([new Uint8Array([1, 2])]), options);
        return new Promise<void>(() => {});
      }
      return write(path, data, options);
    };
    void fs.write("/z.bin", { type: "file", blob: new Blob([new Uint8Array(64)]) });
    await new Promise((resolve) => setTimeout(resolve, 5));
    disk.tree.write = write;
    expect(markers(disk)).toHaveLength(1);
    const after = open(disk);
    await after.fs.init();
    expect(await after.fs.stat("/z.bin")).toBeNull();
    expect(disk.tree.paths().some((p) => p.endsWith("z.bin"))).toBe(false);
    expect(markers(disk)).toEqual([]);
  });

  test("a folder holding a half-made file can be renamed, and the file stays out of sight", async () => {
    const disk = newDisk();
    const { fs } = open(disk);
    await fs.init();
    await fs.mkdir("/F");
    await fs.write("/F/ok.bin", { type: "file", blob: new Blob([new Uint8Array([3])]) });
    disk.tree.quota = 70;
    failRemoveOnce(disk, "half.bin");
    expect(
      await rejection(fs.write("/F/half.bin", { type: "file", blob: new Blob(["x".repeat(200)]) })),
    ).toMatchObject({ code: "ENOSPC" });
    disk.tree.quota = Number.POSITIVE_INFINITY;
    disk.faults.before = undefined;
    const halfMade = (markers(disk)[0] as { id: string }).id;
    expect(disk.tree.paths().some((p) => p.endsWith("half.bin"))).toBe(true);
    await expectUnavailable(fs, "/F/half.bin", halfMade);
    await fs.move("/F", "/G");
    expect((await fs.list("/G")).map((e) => e.name)).toEqual(["ok.bin"]);
    expect(await bytesOf(fs, "/G/ok.bin")).toEqual([3]);
    expect(disk.tree.paths().some((p) => p.endsWith("half.bin"))).toBe(false);
    await expectUnavailable(fs, "/G/half.bin", halfMade);
    // A new file at the name is a create of its own, and stays.
    await fs.write("/G/half.bin", { type: "file", blob: new Blob([new Uint8Array([9])]) });
    expect(await bytesOf(fs, "/G/half.bin")).toEqual([9]);
    const after = open(disk);
    await after.fs.init();
    expect((await after.fs.list("/G")).map((e) => e.name).sort()).toEqual(["half.bin", "ok.bin"]);
    expect(await bytesOf(after.fs, "/G/half.bin")).toEqual([9]);
    expect(markers(disk)).toEqual([]);
  });

  test("an unfinished create overwritten in the same session keeps the newer file", async () => {
    const disk = newDisk();
    const { fs } = open(disk);
    await fs.init();
    disk.tree.quota = 10;
    failRemoveOnce(disk, "n.bin");
    expect(
      await rejection(fs.write("/n.bin", { type: "file", blob: new Blob(["x".repeat(100)]) })),
    ).not.toBeNull();
    disk.tree.quota = Number.POSITIVE_INFINITY;
    disk.faults.before = undefined;
    expect(markers(disk)).toHaveLength(1);
    await fs.write("/n.bin", { type: "file", blob: new Blob([new Uint8Array([8, 8])]) });
    const after = open(disk);
    await after.fs.init();
    expect(await bytesOf(after.fs, "/n.bin")).toEqual([8, 8]);
    expect(markers(disk)).toEqual([]);
  });

  test("a recovery cut short is finished by the next start", async () => {
    const disk = newDisk();
    const { fs } = open(disk);
    await fs.init();
    const write = disk.tree.write.bind(disk.tree);
    disk.tree.write = async (path, data, options) => {
      if (path.endsWith("b.bin")) {
        await write(path, new Blob([]), options);
        return new Promise<void>(() => {});
      }
      return write(path, data, options);
    };
    void fs.write("/b.bin", { type: "file", blob: new Blob([new Uint8Array([2])]) });
    await new Promise((resolve) => setTimeout(resolve, 5));
    disk.tree.write = write;
    // The first recovery dies after removing the file, before the row goes.
    let removed = false;
    disk.faults.before = (point) => {
      if (point.kind === "tree" && point.op === "remove" && point.path.endsWith("b.bin"))
        removed = true;
      else if (removed && point.kind === "meta-commit") throw new Error("killed in recovery");
    };
    const cut = open(disk);
    const failed = await cut.fs.init().then(
      () => null,
      (error: unknown) => error,
    );
    expect(String(failed)).toContain("killed in recovery");
    disk.faults.before = undefined;
    expect(markers(disk)).toHaveLength(1);
    const after = open(disk);
    await after.fs.init();
    expect(await after.fs.stat("/b.bin")).toBeNull();
    expect(
      disk.meta.rows("entries").some((row) => (row as { name: string }).name === "b.bin"),
    ).toBe(false);
    expect(markers(disk)).toEqual([]);
  });

  test("a stale marker never removes a newer generation or another file at the path", async () => {
    const disk = newDisk();
    const { fs } = open(disk);
    await fs.init();
    const kept = await fs.write("/p.bin", { type: "file", blob: new Blob([new Uint8Array([1])]) });
    const gen0 = (
      disk.meta.rows("entries").find((row) => (row as { id: string }).id === kept.id) as {
        gen: number;
      }
    ).gen;
    await fs.write("/p.bin", { type: "file", blob: new Blob([new Uint8Array([2])]) });
    const gone = await fs.write("/q.bin", { type: "file", blob: new Blob([new Uint8Array([3])]) });
    await fs.remove("/q.bin");
    await fs.write("/q.bin", { type: "file", blob: new Blob([new Uint8Array([4])]) });
    // Markers left behind for the earlier generation and the removed file.
    await disk.meta.transact("readwrite", async (tx) => {
      await tx.put("creating", { id: kept.id, gen: gen0, createdAt: 1 });
      await tx.put("creating", { id: gone.id, gen: 0, createdAt: 1 });
    });
    const after = open(disk);
    await after.fs.init();
    expect(await bytesOf(after.fs, "/p.bin")).toEqual([2]);
    expect(await bytesOf(after.fs, "/q.bin")).toEqual([4]);
    expect(markers(disk)).toEqual([]);
    expect(after.storage.recovery?.abandonedCreates).toBe(0);
  });
});

describe("tree storage out of quota on a new file", () => {
  // OPFS creates the file before writing a byte, so a create that runs out of
  // quota left an empty file the listing showed as an untracked one (#2558).
  test("a create that runs out of quota leaves no file behind", async () => {
    const disk = newDisk();
    const { fs } = open(disk);
    await fs.init();
    disk.tree.quota = 10;
    const failed = await fs
      .write("/big.bin", { type: "file", blob: new Blob(["x".repeat(100)]) })
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect(failed).toMatchObject({ code: "ENOSPC" });
    disk.tree.quota = Number.POSITIVE_INFINITY;
    expect(await fs.stat("/big.bin")).toBeNull();
    expect((await fs.list("/")).map((e) => e.name)).not.toContain("big.bin");
    expect(disk.tree.paths().filter((p) => p.endsWith("big.bin"))).toEqual([]);
    expect(disk.meta.rows("entries").length).toBe(0);
    // Space freed: the same create succeeds.
    await fs.write("/big.bin", { type: "file", blob: new Blob(["x".repeat(100)]) });
    expect((await fs.stat("/big.bin"))?.size).toBe(100);
  });
});

// Every mutation point of an operation, killed in turn: a fresh storage over
// the same bytes and rows must show the operation wholly done or wholly not,
// with nothing staged or unreferenced left behind.
describe("tree storage recovery at every kill point", () => {
  type Scenario = {
    name: string;
    /** Commits without an intent (bytes, then metadata). */
    direct?: boolean;
    seed(fs: UserFsBackend, disk: Disk): Promise<string>;
    run(fs: UserFsBackend, id: string): Promise<unknown>;
    check(fs: UserFsBackend, id: string, done: boolean): Promise<void>;
  };

  const scenarios: Scenario[] = [
    {
      name: "autosave inside a burst (direct replace)",
      direct: true,
      async seed(fs, disk) {
        const doc = await fs.write("/s.txt", { type: "note", body: "v0" }, { source: "ed" });
        disk.clock.now += QUIET_MS + 1;
        await fs.writeById(doc.id, { type: "note", body: "v1" }, { source: "ed" });
        disk.clock.now += 1000;
        return doc.id;
      },
      run: (fs, id) => fs.writeById(id, { type: "note", body: "v2" }, { source: "ed" }),
      async check(fs, id, done) {
        expect((await fs.readById(id)).body).toBe(done ? "v2" : "v1");
        const versions = await fs.listVersionsById(id);
        expect(versions).toHaveLength(1);
        expect((await fs.readVersionById(id, versions[0]?.vid ?? -1))?.snapshot.body).toBe("v0");
      },
    },
    {
      name: "progressive append (direct append)",
      direct: true,
      async seed(fs) {
        const first = new Blob(["abc"]);
        await fs.write("/a.bin", { type: "file", blobs: [first], versioning: false });
        return (await fs.stat("/a.bin"))?.id ?? "";
      },
      async run(fs) {
        const rec = await fs.stat("/a.bin");
        const parts = recordParts(rec);
        return fs.write("/a.bin", {
          type: "file",
          blobs: [...parts, new Blob(["def"])],
          versioning: false,
        });
      },
      async check(fs, _id, done) {
        const parts = recordParts(await fs.stat("/a.bin"));
        expect(await new Blob(parts).text()).toBe(done ? "abcdef" : "abc");
      },
    },
    {
      name: "save that changes the content kind",
      async seed(fs) {
        return (await fs.write("/k", { type: "image", body: "plain text" })).id;
      },
      run: (fs, id) => fs.writeById(id, { type: "image", body: "data:image/png;base64,AAEC" }),
      async check(fs, id, done) {
        expect((await fs.readById(id)).body).toBe(
          done ? "data:image/png;base64,AAEC" : "plain text",
        );
      },
    },
    {
      name: "first edit after idle (capture + replace)",
      async seed(fs, disk) {
        const doc = await fs.write("/d.txt", { type: "note", body: "before" });
        disk.clock.now += QUIET_MS + 1;
        return doc.id;
      },
      run: (fs, id) => fs.writeById(id, { type: "note", body: "after" }),
      async check(fs, id, done) {
        expect((await fs.readById(id)).body).toBe(done ? "after" : "before");
        const versions = await fs.listVersionsById(id);
        expect(versions).toHaveLength(done ? 1 : 0);
        if (done)
          expect((await fs.readVersionById(id, versions[0]?.vid ?? -1))?.snapshot.body).toBe(
            "before",
          );
      },
    },
    {
      name: "create with attributes (row, then file)",
      direct: true,
      seed: () => Promise.resolve(""),
      run: (fs) => fs.write("/n.txt", { type: "note", body: "new", icon: "px-note" }),
      async check(fs, _id, done) {
        const rec = await fs.stat("/n.txt");
        if (done) expect(rec).toMatchObject({ type: "note", body: "new", icon: "px-note" });
        else expect(rec).toBeNull();
      },
    },
    {
      name: "create an empty file (row, then file)",
      direct: true,
      seed: () => Promise.resolve(""),
      run: (fs) => fs.write("/empty.bin", { type: "file", blob: new Blob([]) }),
      async check(fs, _id, done) {
        const rec = await fs.stat("/empty.bin");
        if (done) expect(rec?.size).toBe(0);
        else expect(rec).toBeNull();
      },
    },
    {
      name: "create a large file (row, then file)",
      direct: true,
      seed: () => Promise.resolve(""),
      run: (fs) =>
        fs.write("/big.bin", { type: "file", blob: new Blob([new Uint8Array(1 << 20).fill(5)]) }),
      async check(fs, _id, done) {
        const rec = await fs.stat("/big.bin");
        if (!done) {
          expect(rec).toBeNull();
          return;
        }
        const bytes = new Uint8Array(await new Blob(recordParts(rec)).arrayBuffer());
        expect(bytes.length).toBe(1 << 20);
        expect(bytes.every((b) => b === 5)).toBe(true);
      },
    },
    {
      name: "create a folder (row, then folder)",
      direct: true,
      seed: () => Promise.resolve(""),
      run: (fs) => fs.mkdir("/Made"),
      async check(fs, _id, done) {
        const rec = await fs.stat("/Made");
        if (done) expect(rec?.type).toBe("folder");
        else expect(rec).toBeNull();
      },
    },
    {
      name: "rename over an existing file",
      async seed(fs) {
        await fs.write("/dest", { type: "note", body: "dest" });
        return (await fs.write("/src", { type: "note", body: "src", icon: "px-src" })).id;
      },
      run: (fs) => fs.move("/src", "/dest", { overwrite: true }),
      async check(fs, id, done) {
        const dest = await fs.stat("/dest");
        expect(dest?.body).toBe(done ? "src" : "dest");
        if (done) expect(dest).toMatchObject({ id, icon: "px-src" });
        expect((await fs.stat("/src"))?.body).toBe(done ? undefined : "src");
      },
    },
    {
      name: "folder rename",
      async seed(fs) {
        await fs.mkdir("/Old");
        await fs.mkdir("/Old/In");
        await fs.write("/Old/In/a", { type: "note", body: "a" });
        return (await fs.write("/Old/b", { type: "note", body: "b" })).id;
      },
      run: (fs) => fs.move("/Old", "/New"),
      async check(fs, id, done) {
        expect(await fs.pathFor(id)).toBe(done ? "/New/b" : "/Old/b");
        expect((await fs.stat(done ? "/New/In/a" : "/Old/In/a"))?.body).toBe("a");
      },
    },
    {
      name: "restore a version",
      async seed(fs, disk) {
        const doc = await fs.write("/r.txt", { type: "note", body: "one" });
        await fs.checkpointById(doc.id);
        disk.clock.now += QUIET_MS + 1;
        await fs.writeById(doc.id, { type: "note", body: "two" });
        return doc.id;
      },
      async run(fs, id) {
        const [oldest] = (await fs.listVersionsById(id)).slice(-1);
        return fs.restoreVersionById(id, oldest?.vid ?? -1);
      },
      async check(fs, id, done) {
        expect((await fs.readById(id)).body).toBe(done ? "one" : "two");
        for (const v of await fs.listVersionsById(id))
          expect(["one", "two"]).toContain(
            String((await fs.readVersionById(id, v.vid))?.snapshot.body),
          );
      },
    },
  ];

  for (const scenario of scenarios) {
    test(scenario.name, async () => {
      let replays = 0;
      let rollbacks = 0;
      let kills = 0;
      for (let kill = 0; kill < 64; kill++) {
        const disk = newDisk();
        const first = open(disk);
        await first.fs.init();
        const id = await scenario.seed(first.fs, disk);
        let points = 0;
        const seen: FaultPoint[] = [];
        // Death is sticky: the dead owner runs no cleanup of its own.
        disk.faults.before = (point) => {
          seen.push(point);
          if (points++ >= kill) throw new Error(`killed at ${JSON.stringify(point)}`);
        };
        let finished = true;
        try {
          await scenario.run(first.fs, id);
        } catch (error) {
          finished = false;
          expect(String(error)).toContain("killed at");
        }
        disk.faults.before = undefined;
        const second = open(disk);
        await second.fs.init();
        replays += second.storage.recovery?.replayed ?? 0;
        const done = finished || (await scenarioDone(scenario, second.fs, id));
        if (!finished) {
          kills += 1;
          if (!done) rollbacks += 1;
        }
        await scenario.check(second.fs, id, done);
        expect(disk.meta.rows("intents")).toEqual([]);
        expect(
          disk.tree.paths().filter((p) => p.startsWith("private/stage/") && p !== "private/stage/"),
        ).toEqual([]);
        // A second recovery has nothing left to do.
        const third = open(disk);
        await third.fs.init();
        expect(third.storage.recovery).toEqual({
          replayed: 0,
          abandonedCreates: 0,
          abandonedStages: 0,
          collected: 0,
        });
        if (finished) break;
      }
      // Every scenario was cut both before and after its decision.
      expect(kills).toBeGreaterThan(1);
      expect(rollbacks).toBeGreaterThan(0);
      if (scenario.direct) expect(replays).toBe(0);
      else expect(replays).toBeGreaterThan(0);
    });
  }

  async function scenarioDone(scenario: Scenario, fs: UserFsBackend, id: string) {
    try {
      await scenario.check(fs, id, true);
      return true;
    } catch {
      return false;
    }
  }
});

describe("tree storage after the decision", () => {
  test("a failed final metadata commit is a repair error, rolled forward before the next operation", async () => {
    const disk = newDisk();
    const { fs } = open(disk);
    await fs.init();
    const doc = await fs.write("/d.txt", { type: "note", body: "before" });
    disk.clock.now += QUIET_MS + 1;
    let commits = 0;
    disk.faults.before = (point) => {
      // The intent commits; the final metadata commit runs out of quota once.
      if (point.kind === "meta-commit" && ++commits === 2) {
        const error = new Error("Quota exceeded");
        error.name = "QuotaExceededError";
        throw error;
      }
    };
    expect(fs.writeById(doc.id, { type: "note", body: "after" })).rejects.toMatchObject({
      code: "EIO",
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    disk.faults.before = undefined;
    expect(disk.meta.rows("intents")).toHaveLength(1);
    // The same owner finishes the intent before serving anything else.
    expect((await fs.readById(doc.id)).body).toBe("after");
    expect(disk.meta.rows("intents")).toEqual([]);
    const versions = await fs.listVersionsById(doc.id);
    expect((await fs.readVersionById(doc.id, versions[0]?.vid ?? -1))?.snapshot.body).toBe(
      "before",
    );
  });

  test("a lost acknowledgement: the caller's retry of a finished save changes nothing more", async () => {
    const disk = newDisk();
    const first = open(disk);
    await first.fs.init();
    const doc = await first.fs.write("/d.txt", { type: "note", body: "v0" });
    disk.clock.now += QUIET_MS + 1;
    await first.fs.writeById(doc.id, { type: "note", body: "v1" });
    // The caller never heard back and retries against a restarted owner.
    const second = open(disk);
    await second.fs.init();
    disk.clock.now += 1000;
    await second.fs.writeById(doc.id, { type: "note", body: "v1" });
    expect((await second.fs.readById(doc.id)).body).toBe("v1");
    const versions = await second.fs.listVersionsById(doc.id);
    expect(versions.length).toBeLessThanOrEqual(2);
    const bodies = await Promise.all(
      versions.map(async (v) => (await second.fs.readVersionById(doc.id, v.vid))?.snapshot.body),
    );
    expect(bodies).toContain("v0");
    expect(disk.meta.rows("intents")).toEqual([]);
  });
});

test("independent creates overlap; reads of their folder wait for their files", async () => {
  const disk = newDisk();
  const { fs } = open(disk);
  await fs.init();
  await fs.mkdir("/Bulk");
  let writing = 0;
  let overlap = 0;
  const write = disk.tree.write.bind(disk.tree);
  disk.tree.write = async (path, data, options) => {
    writing += 1;
    overlap = Math.max(overlap, writing);
    await new Promise((resolve) => setTimeout(resolve, 5));
    try {
      await write(path, data, options);
    } finally {
      writing -= 1;
    }
  };
  const creates = Array.from({ length: 8 }, (_, i) =>
    fs.write(`/Bulk/n${String(i)}.txt`, { type: "note", body: `note ${String(i)}` }),
  );
  const listed = fs.list("/Bulk");
  await Promise.all(creates);
  expect(overlap).toBeGreaterThan(1);
  const names = (await listed).map((r) => [r.name, r.body]);
  for (const [name, body] of names) expect(body).toBe(`note ${String(name).slice(1, -4)}`);
  expect((await fs.list("/Bulk")).length).toBe(8);
});

test("an empty path segment names nothing, as in the IndexedDB store", async () => {
  const { fs } = open(newDisk());
  await fs.init();
  await fs.mkdir("/Docs");
  expect(fs.write("/Docs//n.txt", { type: "note", body: "x" })).rejects.toThrow("ENOENT");
  await Promise.resolve();
  expect(await fs.stat("/Docs/")).toBeNull();
  expect((await fs.list("/Docs")).length).toBe(0);
});

describe("adopting a verified file", () => {
  const disc = (fill: number, size = 300_000) => new Blob([new Uint8Array(size).fill(fill)]);
  /** Stands in for the installer's move: the file appears at the stage path. */
  const taker = (disk: Disk, blob: Blob) => (stagePath: string) => disk.tree.write(stagePath, blob);
  const record = {
    type: "file",
    mime: "application/x-iso9660-image",
    sha256: "ab",
    versioning: false,
  };

  test("publishes by moving the staged file in; an update keeps the id", async () => {
    const disk = newDisk();
    const { fs } = open(disk);
    await fs.init();
    await fs.mkdir("/Discs");
    const homeWrites: string[] = [];
    const write = disk.tree.write.bind(disk.tree);
    disk.tree.write = (path, data, options) => {
      if (path.startsWith("home/")) homeWrites.push(path);
      return write(path, data, options);
    };
    const first = await fs.adoptVerified("/Discs/a.iso", taker(disk, disc(1)), {
      bytes: 300_000,
      attempt: "attempt-1",
      record: { ...record, pkgVersion: 1 },
    });
    const second = await fs.adoptVerified("/Discs/a.iso", taker(disk, disc(2)), {
      bytes: 300_000,
      attempt: "attempt-2",
      record: { ...record, pkgVersion: 2 },
    });
    expect(second.id).toBe(first.id);
    expect(homeWrites).toEqual([]);
    const bytes = new Uint8Array(await (await disk.tree.read("home/Discs/a.iso")).arrayBuffer());
    expect(bytes.length).toBe(300_000);
    expect(bytes.every((b) => b === 2)).toBe(true);
    expect(await fs.stat("/Discs/a.iso")).toMatchObject({ pkgVersion: 2, sha256: "ab" });
    expect(
      disk.tree.paths().filter((p) => p.startsWith("private/stage/") && p !== "private/stage/"),
    ).toEqual([]);
  });

  test("a file of the wrong length is refused and nothing of it is kept", async () => {
    const disk = newDisk();
    const { fs } = open(disk);
    await fs.init();
    await fs.mkdir("/Discs");
    await fs.adoptVerified("/Discs/a.iso", taker(disk, disc(1)), {
      bytes: 300_000,
      attempt: "a1",
      record,
    });
    expect(
      fs.adoptVerified("/Discs/a.iso", taker(disk, disc(2, 1000)), {
        bytes: 300_000,
        attempt: "a2",
        record,
      }),
    ).rejects.toMatchObject({ code: "EIO" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const bytes = new Uint8Array(await (await disk.tree.read("home/Discs/a.iso")).arrayBuffer());
    expect(bytes.every((b) => b === 1)).toBe(true);
    expect(
      disk.tree.paths().filter((p) => p.startsWith("private/stage/") && p !== "private/stage/"),
    ).toEqual([]);
  });

  test("an adoption killed at any point is wholly published or wholly not after restart", async () => {
    let replays = 0;
    let rollbacks = 0;
    for (let kill = 0; kill < 40; kill++) {
      const disk = newDisk();
      const first = open(disk);
      await first.fs.init();
      await first.fs.mkdir("/Discs");
      await first.fs.adoptVerified("/Discs/a.iso", taker(disk, disc(1)), {
        bytes: 300_000,
        attempt: "seed",
        record,
      });
      let points = 0;
      disk.faults.before = () => {
        if (points++ >= kill) throw new Error("killed");
      };
      const finished = await first.fs
        .adoptVerified("/Discs/a.iso", taker(disk, disc(2)), {
          bytes: 300_000,
          attempt: "next",
          record,
        })
        .then(
          () => true,
          () => false,
        );
      disk.faults.before = undefined;
      const second = open(disk);
      await second.fs.init();
      replays += second.storage.recovery?.replayed ?? 0;
      const head = new Uint8Array(
        await (await disk.tree.read("home/Discs/a.iso")).slice(0, 1).arrayBuffer(),
      )[0];
      const tail = new Uint8Array(
        await (await disk.tree.read("home/Discs/a.iso")).slice(299_999).arrayBuffer(),
      )[0];
      expect(head).toBe(tail);
      if (!finished && head === 1) rollbacks += 1;
      expect(disk.meta.rows("intents")).toEqual([]);
      expect(
        disk.tree.paths().filter((p) => p.startsWith("private/stage/") && p !== "private/stage/"),
      ).toEqual([]);
      if (finished) break;
    }
    expect(rollbacks).toBeGreaterThan(0);
    expect(replays).toBeGreaterThan(0);
  });
});

describe("adoption interrupted at the move, retried, or stale", () => {
  const SIZE = 300_000;
  const disc = (fill: number) => new Blob([new Uint8Array(SIZE).fill(fill)]);
  /** The installer's staged file: gone once a take has moved it. */
  function source(disk: Disk, fill: number) {
    const state = { gone: false };
    const take = async (stagePath: string) => {
      if (state.gone) {
        const error = new Error("The staged file is gone");
        error.name = "NotFoundError";
        throw error;
      }
      await disk.tree.write(stagePath, disc(fill));
      state.gone = true;
    };
    return { take, state };
  }
  const head = async (disk: Disk) =>
    new Uint8Array(await (await disk.tree.read("home/Discs/a.iso")).slice(0, 1).arrayBuffer())[0];
  const stages = (disk: Disk) =>
    disk.tree.paths().filter((p) => p.startsWith("private/stage/") && p !== "private/stage/");
  const rec = (sha: string) => ({ type: "file", versioning: false, sha256: sha });

  async function installed(disk: Disk) {
    const { fs } = open(disk);
    await fs.init();
    await fs.mkdir("/Discs");
    const first = source(disk, 1);
    await fs.adoptVerified("/Discs/a.iso", first.take, {
      bytes: SIZE,
      attempt: "v1",
      record: rec("a"),
      replaces: null,
    });
    return fs;
  }

  test("killed just before the move: the old install stays; the retry publishes once", async () => {
    const disk = newDisk();
    const fs = await installed(disk);
    const next = source(disk, 2);
    disk.faults.before = (point) => {
      if (point.kind === "tree" && point.op === "write" && point.path.includes("/adopt-"))
        throw new Error("killed before the move");
    };
    await fs
      .adoptVerified("/Discs/a.iso", next.take, {
        bytes: SIZE,
        attempt: "v2",
        record: rec("b"),
        replaces: "a",
      })
      .catch(() => undefined);
    disk.faults.before = undefined;
    expect(next.state.gone).toBe(false);
    const after = open(disk);
    await after.fs.init();
    expect(await head(disk)).toBe(1);
    expect(stages(disk)).toEqual([]);
    const receipt = await after.fs.adoptVerified("/Discs/a.iso", next.take, {
      bytes: SIZE,
      attempt: "v2",
      record: rec("b"),
      replaces: "a",
    });
    expect(receipt).toMatchObject({ sha256: "b", adoptAttempt: "v2" });
    expect(await head(disk)).toBe(2);
  });

  test("killed after the move, before the intent: boot sweeps it, the retry is told it is gone", async () => {
    const disk = newDisk();
    const fs = await installed(disk);
    const next = source(disk, 2);
    let dead = false;
    disk.faults.before = (point) => {
      // Sticky: the dead owner cleans nothing up.
      if (dead || (point.kind === "meta-commit" && next.state.gone)) {
        dead = true;
        throw new Error("killed after the move");
      }
    };
    await fs
      .adoptVerified("/Discs/a.iso", next.take, {
        bytes: SIZE,
        attempt: "v2",
        record: rec("b"),
        replaces: "a",
      })
      .catch(() => undefined);
    disk.faults.before = undefined;
    expect(next.state.gone).toBe(true);
    expect(stages(disk).length).toBeGreaterThan(0);
    const after = open(disk);
    await after.fs.init();
    expect(after.storage.recovery?.abandonedStages).toBe(1);
    // The prior install was readable all along and still is.
    expect(await head(disk)).toBe(1);
    expect(stages(disk)).toEqual([]);
    expect(
      after.fs.adoptVerified("/Discs/a.iso", next.take, {
        bytes: SIZE,
        attempt: "v2",
        record: rec("b"),
        replaces: "a",
      }),
    ).rejects.toMatchObject({ name: "NotFoundError" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(await head(disk)).toBe(1);
  });

  test("a lost acknowledgement after the intent: boot publishes it, the retry gets the receipt", async () => {
    const disk = newDisk();
    const fs = await installed(disk);
    const next = source(disk, 2);
    let commits = 0;
    let dead = false;
    disk.faults.before = (point) => {
      // The intent commits; the owner dies before the final metadata commit.
      if (dead || (point.kind === "meta-commit" && next.state.gone && ++commits >= 2)) {
        dead = true;
        throw new Error("killed after the intent");
      }
    };
    await fs
      .adoptVerified("/Discs/a.iso", next.take, {
        bytes: SIZE,
        attempt: "v2",
        record: rec("b"),
        replaces: "a",
      })
      .catch(() => undefined);
    disk.faults.before = undefined;
    const after = open(disk);
    await after.fs.init();
    expect(after.storage.recovery?.replayed).toBe(1);
    expect(await head(disk)).toBe(2);
    const before = await after.fs.stat("/Discs/a.iso");
    const receipt = await after.fs.adoptVerified("/Discs/a.iso", next.take, {
      bytes: SIZE,
      attempt: "v2",
      record: rec("b"),
      replaces: "a",
    });
    expect(receipt).toMatchObject({ id: before?.id, sha256: "b", adoptAttempt: "v2" });
    expect((await after.fs.stat("/Discs/a.iso"))?.modifiedAt).toBe(before?.modifiedAt);
    expect(stages(disk)).toEqual([]);
  });

  test("a stale attempt never overwrites a newer install", async () => {
    const disk = newDisk();
    const fs = await installed(disk);
    const newer = source(disk, 3);
    await fs.adoptVerified("/Discs/a.iso", newer.take, {
      bytes: SIZE,
      attempt: "v3",
      record: rec("c"),
      replaces: "a",
    });
    const stale = source(disk, 2);
    expect(
      fs.adoptVerified("/Discs/a.iso", stale.take, {
        bytes: SIZE,
        attempt: "v2",
        record: rec("b"),
        replaces: "a",
      }),
    ).rejects.toMatchObject({ code: "EEXIST" });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(await head(disk)).toBe(3);
    expect((await fs.stat("/Discs/a.iso"))?.sha256).toBe("c");
    expect(stages(disk)).toEqual([]);
  });
});

test("replaces: null publishes only where nothing is there", async () => {
  for (const intruder of ["file", "folder"] as const) {
    const disk = newDisk();
    const { fs } = open(disk);
    await fs.init();
    await fs.mkdir("/Discs");
    // A user's own file (no digest) or folder appears while the download runs.
    if (intruder === "file") await fs.write("/Discs/a.iso", { type: "file", body: "mine" });
    else await fs.mkdir("/Discs/a.iso");
    const take = (stagePath: string) =>
      disk.tree.write(stagePath, new Blob([new Uint8Array(1000).fill(7)]));
    expect(
      fs.adoptVerified("/Discs/a.iso", take, {
        bytes: 1000,
        attempt: "fresh",
        record: { type: "file", versioning: false, sha256: "z" },
        replaces: null,
      }),
    ).rejects.toMatchObject({ code: intruder === "file" ? "EEXIST" : "EISDIR" });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const still = await fs.stat("/Discs/a.iso");
    if (intruder === "file") expect(still?.body).toBe("mine");
    else expect(still?.type).toBe("folder");
    expect(
      disk.tree.paths().filter((p) => p.startsWith("private/stage/") && p !== "private/stage/"),
    ).toEqual([]);
  }
});
