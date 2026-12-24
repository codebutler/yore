import { fixturePromise } from "../../../../std/testing/promise.ts";
import { diskBlob, diskOf } from "../../../../std/testing/disk-blob.ts";
import { expect, test } from "bun:test";
import { createVfsAdapter } from "./vfs-adapter.ts";

test("sync waits for pending VFS commits and stat preserves modification time", async () => {
  let commit!: () => void;
  let started!: () => void;
  const writing = new Promise<void>((resolve) => {
    started = resolve;
  });
  const committed = new Promise<void>((resolve) => {
    commit = resolve;
  });
  const vfs = {
    stat: () => fixturePromise(() => ({ type: "file", size: 4, modifiedAt: 1700000000123 })),
    readBlob: () => fixturePromise(() => new Blob([])),
    write: async () => {
      started();
      await committed;
    },
  } as unknown as Parameters<typeof createVfsAdapter>[0];
  const adapter = createVfsAdapter(vfs);
  const write = adapter.sync.write("/note", 0, new Uint8Array(4));
  await writing;
  let synced = false;
  const barrier = adapter.sync.sync().then(() => {
    synced = true;
  });
  await Promise.resolve();
  expect(synced).toBe(false);
  commit();
  await Promise.all([write, barrier]);
  expect(synced).toBe(true);
  expect(await adapter.sync.stat("/note")).toEqual({
    type: "file",
    size: 4,
    modifiedAt: 1700000000123,
  });
});

test("sync propagates an in-flight commit failure", async () => {
  let fail!: (error: Error) => void;
  const commit = new Promise<void>((_, reject) => {
    fail = reject;
  });
  const vfs = {
    stat: () => fixturePromise(() => null),
    write: () => commit,
  } as unknown as Parameters<typeof createVfsAdapter>[0];
  const adapter = createVfsAdapter(vfs);
  const write = adapter.sync.write("/note", 0, new Uint8Array(4));
  const barrier = adapter.sync.sync();
  const results = Promise.allSettled([write, barrier]);
  fail(new Error("storage failed"));
  expect((await results).map((r) => r.status)).toEqual(["rejected", "rejected"]);
});

test("range I/O preserves untouched bytes, zero-fills holes and never reads the whole blob", async () => {
  let blob = new Blob(["abcdef"]);
  const noWholeRead = () => {
    blob.arrayBuffer = () => {
      throw new Error("whole-file materialization");
    };
  };
  noWholeRead();
  const vfs = {
    stat: () => fixturePromise(() => ({ type: "file", size: blob.size })),
    readBlob: () => fixturePromise(() => blob),
    write: (_path: string, record: { blob: Blob }) => {
      return fixturePromise(() => {
        blob = record.blob;
        noWholeRead();
      });
    },
  } as unknown as Parameters<typeof createVfsAdapter>[0];
  const { sync } = createVfsAdapter(vfs);
  const enc = new TextEncoder();
  expect(new TextDecoder().decode(await sync.read("/note", 2, 2))).toBe("cd");
  await sync.write("/note", 2, enc.encode("XY"));
  expect(await blob.text()).toBe("abXYef");
  await sync.write("/note", 8, enc.encode("Z"));
  expect(await blob.text()).toBe("abXYef\0\0Z");
  await sync.truncate("/note", 4);
  expect(await blob.text()).toBe("abXY");
  await sync.truncate("/note", 6);
  expect(await blob.text()).toBe("abXY\0\0");
  await sync.write("/note", 6, enc.encode("!"));
  expect(await blob.text()).toBe("abXY\0\0!");
});

test("a failed backing read cannot turn a partial write into file replacement", async () => {
  let writes = 0;
  const vfs = {
    stat: () => fixturePromise(() => ({ type: "file", size: 20 })),
    readBlob: () => {
      return fixturePromise(() => {
        throw new Error("read failed");
      });
    },
    write: () => {
      return fixturePromise(() => {
        writes++;
      });
    },
  } as unknown as Parameters<typeof createVfsAdapter>[0];
  const { sync } = createVfsAdapter(vfs);
  {
    expect(sync.write("/note", 0, new Uint8Array([1]))).rejects.toThrow("read failed");
    await Promise.resolve();
  }
  expect(writes).toBe(0);
});

test("stat reports the bytes of a file whose record carries no size, reading it once", async () => {
  // Seeded `file:`-backed records and inline `body:` notes have no `size`
  // field; POSIX stat must still report their length (`ls -l`, `file`).
  let reads = 0;
  const vfs = {
    stat: () =>
      fixturePromise(() => ({
        type: "file",
        id: "teapot",
        modifiedAt: 7,
        file: "documents/teapot.obj",
      })),
    readBlob: () => {
      return fixturePromise(() => {
        reads++;
        return new Blob(["v 0 0 0\n"]);
      });
    },
  } as unknown as Parameters<typeof createVfsAdapter>[0];
  const adapter = createVfsAdapter(vfs);
  expect((await adapter.sync.stat("/Home/Documents/Teapot.obj"))?.size).toBe(8);
  expect((await adapter.sync.stat("/Home/Documents/Teapot.obj"))?.size).toBe(8);
  expect(reads).toBe(1);
});

test("a folder is removed, or replaced by another, only while it is empty", async () => {
  const folders: Record<string, string[]> = { "/": ["a", "b"], "/a": [".hidden"], "/b": [] };
  const done: string[] = [];
  const vfs = {
    stat: (path: string) => fixturePromise(() => (folders[path] ? { type: "folder" } : null)),
    list: (path: string, options?: { hidden?: boolean }) =>
      fixturePromise(() =>
        (folders[path] ?? [])
          .filter((name) => options?.hidden === true || !name.startsWith("."))
          .map((name) => ({ name, type: "file" })),
      ),
    remove: (path: string) => fixturePromise(() => done.push(path)),
    move: (from: string, to: string) => fixturePromise(() => done.push(`${from} to ${to}`)),
  } as unknown as Parameters<typeof createVfsAdapter>[0];
  const { sync } = createVfsAdapter(vfs);
  const code = (work: Promise<unknown>) =>
    work.then(
      () => null,
      (error: unknown) => (error as { code?: string }).code,
    );
  expect(await code(sync.remove("/a"))).toBe("ENOTEMPTY");
  expect(await code(sync.move("/b", "/a"))).toBe("ENOTEMPTY");
  expect(await code(sync.move("/a", "/b"))).toBeNull();
  expect(await code(sync.remove("/b"))).toBeNull();
  expect(done).toEqual(["/a to /b", "/b"]);
});

test("a large file on the disk is changed where it is, and never read for it", async () => {
  const files = new Map([["/big", "0123456789"]]);
  const { openWrite, done } = diskOf(files);
  const vfs = {
    stat: () => fixturePromise(() => ({ type: "file", size: files.get("/big")?.length })),
    readBlob: () =>
      fixturePromise(() => {
        const blob = diskBlob(files.get("/big") ?? "");
        blob.arrayBuffer = () => {
          throw new Error("whole-file materialization");
        };
        return blob;
      }),
    isWritablePath: () => true,
    write: () => {
      throw new Error("written whole");
    },
    openWrite,
  } as unknown as Parameters<typeof createVfsAdapter>[0];
  const { sync } = createVfsAdapter(vfs);
  const enc = new TextEncoder();
  await sync.write("/big", 2, enc.encode("XY"));
  await sync.write("/big", 10, enc.encode("!"));
  await sync.truncate("/big", 13);
  expect(files.get("/big")).toBe("01XY456789!\0\0");
  await sync.truncate("/big", 4);
  expect(files.get("/big")).toBe("01XY");
  expect(done.filter((what) => what !== "open" && what !== "close")).toEqual([
    "write 2+2",
    "write 10+1",
    "write 12+1",
    "cut 4",
  ]);
});
