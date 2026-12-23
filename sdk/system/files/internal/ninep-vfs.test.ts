import { expect, test } from "bun:test";
import { ninePVfs, type NinePFiles } from "./ninep-vfs.ts";

function world() {
  const state = { full: true, closed: false, unreadable: "" };
  const sizes: Record<string, number> = { "/here/a": 4, "/here/b": 5, "/here/empty": 0 };
  const removed: string[] = [];
  const save = () => (state.full ? Promise.reject(new Error("full")) : Promise.resolve());
  const files: NinePFiles = {
    stat: (path) =>
      Promise.resolve(
        path === "/here/note"
          ? { path, type: "note" } // its size not told
          : path === "/here"
            ? { path, type: "folder" }
            : { path, type: "file", size: sizes[path] ?? 0 },
      ),
    list: () => Promise.resolve([]),
    readBlob: (path) =>
      path === state.unreadable
        ? Promise.reject(new Error("no answer"))
        : Promise.resolve(new Blob(["note"])),
    write: (_path, record) => (record.blob?.size ? save() : Promise.resolve()),
    mkdir: () => Promise.resolve(),
    move: () => Promise.resolve(),
    remove: (path) => Promise.resolve(removed.push(path)),
    openWrite: () => {
      if (state.closed) return Promise.reject(new Error("not here"));
      let size = 0;
      return Promise.resolve({
        get size() {
          return size;
        },
        write: (bytes: Blob | Uint8Array | ArrayBuffer | string) => {
          size += bytes instanceof Uint8Array ? bytes.length : 0;
          return Promise.resolve();
        },
        truncate: () => Promise.resolve(),
        flush: save,
        close: save,
      });
    },
  };
  const vfs = ninePVfs(files);
  const works = (act: () => unknown) =>
    Promise.resolve()
      .then(act)
      .then(
        () => true,
        () => false,
      );
  return {
    state,
    vfs,
    works,
    removes: (path: string) => works(() => vfs.remove(path)),
    /** Writes four bytes there, and whether they were kept. */
    async writes(this: void, path: string) {
      const writer = await vfs.openWrite?.(path, {
        append: false,
        versioning: false,
        deferPersistence: true,
      });
      await writer?.write(new Uint8Array(4));
      return { writer, kept: await works(() => writer?.close()) };
    },
  };
}

test("the original of a file that could not be kept stays, and other files go", async () => {
  const { state, vfs, works, removes, writes } = world();
  expect(await removes("/here/a")).toBe(true);
  const { writer, kept } = await writes("/there/a");
  expect(kept).toBe(false);
  expect(await removes("/here/b")).toBe(true);
  expect(await removes("/here/empty")).toBe(true);
  expect(await removes("/here")).toBe(true);
  expect(await removes("/here/note")).toBe(false);
  expect(await removes("/here/a")).toBe(false);
  // It takes no other's place either.
  expect(await works(() => vfs.move("/there/a", "/there/old"))).toBe(false);
  expect(await works(() => vfs.move("/there/other", "/there/old"))).toBe(true);
  // Told of it, the user may.
  expect(await removes("/here/a")).toBe(true);
  // Lost once more: once more it stays, until the file is kept after all.
  const again = await writes("/there/a");
  expect(again.kept).toBe(false);
  expect(await removes("/here/a")).toBe(false);
  expect((await writes("/there/c")).kept).toBe(false);
  state.full = false;
  // Another writer's success does not bring these bytes back.
  expect(await works(() => writer?.close())).toBe(true);
  expect(await works(() => vfs.move("/there/a", "/there/old"))).toBe(false);
  expect(await works(() => again.writer?.close())).toBe(true);
  expect(await works(() => vfs.move("/there/a", "/there/old"))).toBe(true);
});

test("a folder's files that were not kept stay, however many and however late", async () => {
  const { vfs, works, removes } = world();
  const write = (path: string, size: number) =>
    works(() => vfs.write(path, { type: "file", blob: new Blob([new Uint8Array(size)]) }));
  await write("/there/a", 4);
  await write("/there/b", 5);
  expect(await removes("/here/a")).toBe(false);
  expect(await removes("/here/b")).toBe(false);
  // Something else goes, any number of times.
  for (let i = 0; i < 20; i++) expect(await removes("/here/lock")).toBe(true);
});

test("so with one written whole, and until it is removed itself", async () => {
  const { vfs, works, removes } = world();
  const whole = { type: "file", blob: new Blob(["four"]) };
  expect(await works(() => vfs.write("/there/a", whole))).toBe(false);
  expect(await removes("/here/a")).toBe(false);
  expect(await works(() => vfs.write("/there/a", whole))).toBe(false);
  expect(await removes("/there/a")).toBe(true);
  expect(await removes("/here/a")).toBe(true);
});

test("a file that could not be read is not written over, and its removal is held up once", async () => {
  const { state, vfs, works, removes } = world();
  state.full = false;
  const part = { type: "file", blob: new Blob(["0000000000Y"]) };
  state.unreadable = "/here/a";
  expect(await works(() => vfs.readBlob("/here/a"))).toBe(false);
  expect(await works(() => vfs.write("/here/a", part))).toBe(false);
  expect(await removes("/here/b")).toBe(true);
  expect(await removes("/here/a")).toBe(false);
  // Told of it, the user may.
  expect(await removes("/here/a")).toBe(true);
  // Read after all, it is a file like any other.
  expect(await works(() => vfs.readBlob("/here/a"))).toBe(false);
  state.unreadable = "";
  expect(await works(() => vfs.readBlob("/here/a"))).toBe(true);
  expect(await works(() => vfs.write("/here/a", part))).toBe(true);
  expect(await removes("/here/a")).toBe(true);
});

test("a file that lost bytes is not written on, and the original stays", async () => {
  const { state, vfs, works, removes, writes } = world();
  expect((await writes("/there/a")).kept).toBe(false);
  state.full = false;
  const holed = { type: "file", blob: new Blob([new Uint8Array(8)]) };
  const on = { append: true, versioning: false, deferPersistence: true };
  expect(await works(() => vfs.write("/there/a", holed))).toBe(false);
  expect(await works(() => vfs.openWrite?.("/there/a", on))).toBe(false);
  expect(await removes("/here/a")).toBe(false);
  // Begun anew, it has no hole.
  expect((await writes("/there/a")).kept).toBe(true);
  expect(await works(() => vfs.write("/there/a", holed))).toBe(true);
});

test("the original of a file that could not even be made stays", async () => {
  const { state, works, removes, writes } = world();
  state.closed = true;
  expect(await works(() => writes("/there/a"))).toBe(false);
  expect(await removes("/here/b")).toBe(true);
  expect(await removes("/here/a")).toBe(false);
  expect(await removes("/here/a")).toBe(true);
});

test("many files of one size that were not kept hold up a removal once", async () => {
  const { removes, writes } = world();
  for (let i = 0; i < 300; i++) await writes(`/there/${String(i)}`);
  expect(await removes("/here/a")).toBe(false);
  expect(await removes("/here/a")).toBe(true);
});
