import { expect, test } from "bun:test";
import { createNinePServer } from "../../../../vendor/linux-wasm/runtime/ninep/server.ts";
import {
  decode,
  DOTL_VERSION,
  encode,
  NOFID,
  NOTAG,
  P9,
  type P9Message,
} from "../../../../vendor/linux-wasm/runtime/ninep/protocol.ts";
import { ninePVfs, type NinePFiles } from "./ninep-vfs.ts";
import { createWriter } from "./open-write.ts";

function world() {
  const state = { full: true, closed: false, unreadable: "" };
  const sizes: Record<string, number> = { "/here/a": 4, "/here/b": 5, "/here/empty": 0 };
  const removed: string[] = [];
  const save = () => (state.full ? Promise.reject(new Error("full")) : Promise.resolve());
  const files: NinePFiles = {
    isElsewhere: () => Promise.resolve(false),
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
  // Read after all, it is written over. What was copied before may lack a part.
  expect(await works(() => vfs.readBlob("/here/a"))).toBe(false);
  state.unreadable = "";
  expect(await works(() => vfs.readBlob("/here/a"))).toBe(true);
  expect(await works(() => vfs.write("/here/a", part))).toBe(true);
  expect(await removes("/here/a")).toBe(false);
  expect(await removes("/here/a")).toBe(true);
});

test("a file that lost bytes is not written on, and the original stays", async () => {
  const { state, vfs, works, removes, writes } = world();
  expect((await writes("/there/a")).kept).toBe(false);
  state.full = false;
  const holed = { type: "file", blob: new Blob([new Uint8Array(8)]) };
  const on = { append: true, versioning: false, deferPersistence: true };
  expect(await works(() => vfs.write("/there/a", holed))).toBe(false);
  expect(await removes("/here/a")).toBe(false);
  // What goes on from the bytes that are there leaves no hole.
  expect(await works(() => vfs.openWrite?.("/there/a", on))).toBe(true);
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

/** A guest: the 9P server over files that can fail, asked as Linux asks it. */
async function guest(contents: Record<string, string>) {
  const state = { full: false, reads: (_path: string): boolean => true };
  const stored = new Map(Object.entries(contents).map(([path, text]) => [path, new Blob([text])]));
  const folder = (path: string) => ({ path, type: "folder", id: path });
  const save = (path: string, blob: Blob) =>
    state.full ? Promise.reject(new Error("full")) : Promise.resolve(void stored.set(path, blob));
  const files: NinePFiles = {
    isElsewhere: () => Promise.resolve(false),
    stat(path) {
      const blob = stored.get(path);
      if (blob) return Promise.resolve({ path, type: "file", id: path, size: blob.size });
      return Promise.resolve(["/", "/there", "/here"].includes(path) ? folder(path) : null);
    },
    list: () => Promise.resolve([]),
    readBlob(path) {
      const blob = stored.get(path);
      return blob && state.reads(path) ? Promise.resolve(blob) : Promise.reject(new Error("gone"));
    },
    write: (path, record) =>
      record.blob?.size
        ? save(path, record.blob)
        : Promise.resolve(void stored.set(path, new Blob([]))),
    mkdir: () => Promise.resolve(),
    move: () => Promise.resolve(),
    remove: (path) => Promise.resolve(stored.delete(path)),
    openWrite(path, opts) {
      if (!opts.append || !stored.has(path)) stored.set(path, new Blob([]));
      return createWriter(
        path,
        {
          load() {
            const blob = stored.get(path);
            return Promise.resolve(blob ? { parts: [blob], mime: "" } : null);
          },
          save: (parts) => save(path, new Blob(parts)),
        },
        opts,
      );
    },
  };
  const server = createNinePServer({ vfs: ninePVfs(files) });
  let next = 1;
  const ask = async (message: P9Message) => decode(await server.handle(encode(message)));
  await ask({ type: P9.Tversion, tag: NOTAG, msize: 65536, version: DOTL_VERSION });
  await ask({ type: P9.Tattach, tag: 1, fid: 0, afid: NOFID, uname: "", aname: "/", n_uname: 0 });
  const walk = async (path: string) => {
    const newfid = next++;
    const wnames = path.split("/").filter(Boolean);
    await ask({ type: P9.Twalk, tag: 1, fid: 0, newfid, wnames });
    return newfid;
  };
  const worked = (reply: P9Message) => reply.type !== P9.Rlerror;
  return {
    state,
    text: (path: string) => stored.get(path)?.text(),
    async open(this: void, path: string) {
      const fid = await walk(path);
      await ask({ type: P9.Tlopen, tag: 1, fid, flags: 2 });
      return fid;
    },
    async create(this: void, folderPath: string, name: string) {
      const fid = await walk(folderPath);
      await ask({ type: P9.Tlcreate, tag: 1, fid, name, flags: 2, mode: 0, gid: 0 });
      return fid;
    },
    async read(this: void, fid: number, offset: number, count: number) {
      const reply = await ask({ type: P9.Tread, tag: 1, fid, offset, count });
      return reply.type === P9.Rread ? reply.data : null;
    },
    write: async (fid: number, offset: number, data: Uint8Array<ArrayBuffer>) =>
      worked(await ask({ type: P9.Twrite, tag: 1, fid, offset, data })),
    close: async (fid: number) => worked(await ask({ type: P9.Tclunk, tag: 1, fid })),
    async unlink(this: void, folderPath: string, name: string) {
      const dirfid = await walk(folderPath);
      return worked(await ask({ type: P9.Tunlinkat, tag: 1, dirfid, name, flags: 0 }));
    },
  };
}
const bytes = (text: string) => new TextEncoder().encode(text);

test("through the 9P server: one piece that is not read keeps the original", async () => {
  for (const failing of [1, 2, 3, 0]) {
    const { state, text, open, create, read, write, close, unlink } = await guest({
      "/there/a": "one two three ",
    });
    let reads = 0;
    state.reads = () => ++reads !== failing;
    const from = await open("/there/a");
    const to = await create("/here", "a");
    reads = 0;
    for (const [at, count] of [
      [0, 4],
      [4, 4],
      [8, 6],
    ] as const) {
      const piece = await read(from, at, count);
      if (piece?.length) await write(to, at, new Uint8Array(piece));
    }
    await close(from);
    await close(to);
    const whole = failing === 0;
    expect((await text("/here/a")) === "one two three ").toBe(whole);
    expect(await unlink("/there", "a")).toBe(whole);
    // Told of it, the user may.
    if (!whole) expect(await unlink("/there", "a")).toBe(true);
  }
});

test("through the 9P server: a save that failed leaves no zeros, and the file can be changed", async () => {
  const { state, text, open, create, write, close, unlink } = await guest({
    "/here/a": "one two ",
    "/here/log": "old ",
  });
  // Another program opens the copy while its first part cannot be saved.
  const to = await create("/there", "a");
  expect(await write(to, 0, bytes("one "))).toBe(true);
  state.full = true;
  const other = await open("/there/a");
  state.full = false;
  expect(await write(to, 4, bytes("two "))).toBe(false);
  await close(to);
  await close(other);
  expect(await text("/there/a")).toBe("");

  // A log that could not be saved once goes on later.
  let log = await open("/here/log");
  await write(log, 4, bytes("lost "));
  state.full = true;
  expect(await close(log)).toBe(false);
  state.full = false;
  log = await open("/here/log");
  expect(await write(log, 4, bytes("new "))).toBe(true);
  expect(await write(log, 0, bytes("OLD"))).toBe(true);
  expect(await close(log)).toBe(true);
  expect(await text("/here/log")).toBe("OLD new ");
  expect(await unlink("/here", "log")).toBe(true);
});

test("a file from another computer is fetched once for the pieces it is read in", async () => {
  let fetched = 0;
  const file = { path: "/far/a", type: "file", size: 3, modifiedAt: 1 };
  const files: NinePFiles = {
    stat: () => Promise.resolve(file),
    list: () => Promise.resolve([]),
    readBlob: () => {
      fetched++;
      return Promise.resolve(new Blob(["abc"]));
    },
    write: () => Promise.resolve(),
    mkdir: () => Promise.resolve(),
    move: () => Promise.resolve(),
    remove: () => Promise.resolve(),
    isElsewhere: (path) => Promise.resolve(path.startsWith("/far")),
  };
  const vfs = ninePVfs(files);
  const reads = async (path: string, times: number) => {
    fetched = 0;
    for (let i = 0; i < times; i++) expect((await vfs.readBlob(path)).size).toBe(3);
    return fetched;
  };
  expect(await reads("/far/a", 3)).toBe(1);
  expect(await reads("/far/a", 3)).toBe(0);
  file.modifiedAt = 2;
  expect(await reads("/far/a", 3)).toBe(1);
  await vfs.write("/far/a", { type: "file", blob: new Blob(["def"]) });
  expect(await reads("/far/a", 3)).toBe(1);
  // One whose size is not what was said is not held.
  file.size = 4;
  expect(await reads("/far/a", 3)).toBe(3);
  expect(await reads("/near/a", 3)).toBe(3);
});

test("a write that the guest heard fail holds up no removal, and a held up one is told of", async () => {
  const { state, vfs, works } = world();
  const notices: string[] = [];
  const files: NinePFiles = {
    ...vfs,
    list: () => Promise.resolve([]),
    openWrite: () =>
      Promise.resolve({
        size: 4,
        write: () => (state.closed ? Promise.reject(new Error("full")) : Promise.resolve()),
        truncate: () => Promise.resolve(),
        flush: () => Promise.resolve(),
        close: () => Promise.reject(new Error("full")),
      }),
  };
  const told = ninePVfs(files, (text) => notices.push(text));
  for (state.closed of [true, false]) {
    const writer = await told.openWrite?.("/there/a", {
      append: false,
      versioning: false,
      deferPersistence: true,
    });
    expect(await works(() => writer?.write(new Uint8Array(4)))).toBe(!state.closed);
    expect(await works(() => writer?.close())).toBe(false);
    expect(await works(() => told.remove("/here/a"))).toBe(state.closed);
  }
  expect(notices).toEqual(["/here/a is not removed: /there/a could not be written"]);
});
