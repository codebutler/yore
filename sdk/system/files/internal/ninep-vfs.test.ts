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
  const state = { full: true };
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
    readBlob: () => Promise.resolve(new Blob(["note"])),
    openReadSource: () => Promise.resolve(new Blob(["note"])),
    write: (_path, record) => (record.blob?.size ? save() : Promise.resolve()),
    mkdir: () => Promise.resolve(),
    move: () => Promise.resolve(),
    remove: (path) => Promise.resolve(removed.push(path)),
    openWrite: () => {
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
    files,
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

test("a guest's fsync waits for the disk, and hears when that fails", async () => {
  const { files } = world();
  let synced = 0;
  files.openWrite = () =>
    Promise.resolve({
      size: 0,
      write: () => Promise.resolve(),
      truncate: () => Promise.resolve(),
      flush: () => Promise.resolve(),
      sync: () => (++synced > 1 ? Promise.reject(new Error("EIO")) : Promise.resolve()),
      close: () => Promise.resolve(),
    });
  const open = { append: true, mime: undefined, versioning: false, deferPersistence: true };
  const writer = await ninePVfs(files).openWrite?.("/there/a", open);
  if (!writer) throw new Error("expected a writer");
  await writer.flush();
  expect(synced).toBe(1);
  expect(
    await writer.flush().then(
      () => "done",
      () => "refused",
    ),
  ).toBe("refused");
});

test("a folder goes, or has its place taken, only once it is empty", async () => {
  const { files, vfs, works } = world();
  const inside = [{ path: "/here/.a", type: "file" }];
  files.list = (_path, options) => Promise.resolve(options?.hidden ? [...inside] : []);
  const done: string[] = [];
  files.remove = (path) => Promise.resolve(done.push(path));
  files.move = (from, to) => Promise.resolve(done.push(`${from} to ${to}`));
  const stat = files.stat.bind(files);
  files.stat = (path) =>
    path === "/there" ? Promise.resolve({ path, type: "folder" }) : stat(path);
  const code = (work: Promise<unknown>) =>
    work.then(
      () => null,
      (error: unknown) => (error as { code?: string }).code,
    );
  expect(await code(vfs.remove("/here"))).toBe("ENOTEMPTY");
  expect(await code(vfs.move("/there", "/here"))).toBe("ENOTEMPTY");
  // The guest sees what keeps the folder.
  expect(await vfs.list("/here")).toMatchObject([{ path: "/here/.a" }]);
  expect(await works(() => vfs.remove("/here/.a"))).toBe(true);
  inside.length = 0;
  expect(await works(() => vfs.move("/there", "/here"))).toBe(true);
  expect(await works(() => vfs.remove("/here"))).toBe(true);
  expect(done).toEqual(["/here/.a", "/there to /here", "/here"]);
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

test("many files of one size that were not kept hold up a removal once", async () => {
  const { removes, writes } = world();
  for (let i = 0; i < 300; i++) await writes(`/there/${String(i)}`);
  expect(await removes("/here/a")).toBe(false);
  expect(await removes("/here/a")).toBe(true);
});

/** A guest: the 9P server over files that can fail, asked as Linux asks it. */
async function guest(contents: Record<string, string>) {
  const state = { full: false, reads: (): boolean => true };
  let fetched = 0;
  const stored = new Map(Object.entries(contents).map(([path, text]) => [path, new Blob([text])]));
  const folder = (path: string) => ({ path, type: "folder", id: path });
  const save = (path: string, blob: Blob) =>
    state.full ? Promise.reject(new Error("full")) : Promise.resolve(void stored.set(path, blob));
  const readBlob = (path: string) => {
    fetched++;
    const blob = stored.get(path);
    return blob && state.reads() ? Promise.resolve(blob) : Promise.reject(new Error("gone"));
  };
  const files: NinePFiles = {
    readBlob,
    openReadSource: readBlob,
    stat(path) {
      const blob = stored.get(path);
      if (blob) return Promise.resolve({ path, type: "file", id: path, size: blob.size });
      return Promise.resolve(["/", "/there", "/here"].includes(path) ? folder(path) : null);
    },
    list: () => Promise.resolve([]),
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
    fetched: () => fetched,
    text: (path: string) => stored.get(path)?.text(),
    async open(this: void, path: string) {
      const fid = await walk(path);
      await ask({ type: P9.Tlopen, tag: 1, fid, flags: 2 });
      return fid;
    },
    /** Opens it emptied, as `>` does, and whether that went well. */
    empties: async (path: string) =>
      worked(await ask({ type: P9.Tlopen, tag: 1, fid: await walk(path), flags: 0o1001 })),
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

test("through the 9P server: what cannot be read is an error, and is not written over", async () => {
  const { state, text, open, read, write, close } = await guest({ "/there/a": "one two three " });
  const fid = await open("/there/a");
  state.reads = () => false;
  expect(await read(fid, 0, 4)).toBeNull();
  expect(await write(fid, 4, bytes("TWO"))).toBe(false);
  state.reads = () => true;
  expect(await read(fid, 4, 3)).toEqual(bytes("two"));
  expect(await write(fid, 4, bytes("TWO"))).toBe(true);
  expect(await close(fid)).toBe(true);
  expect(await text("/there/a")).toBe("one TWO three ");
});

test("through the 9P server: a file is fetched once for all its pieces, until it changes", async () => {
  const { fetched, open, read, write } = await guest({ "/there/a": "one two three " });
  const fid = await open("/there/a");
  for (const at of [0, 4, 8]) expect(await read(fid, at, 3)).toHaveLength(3);
  expect(fetched()).toBe(1);
  const other = await open("/there/a");
  expect(await write(other, 0, bytes("ONE"))).toBe(true);
  expect(await read(fid, 0, 3)).toEqual(bytes("ONE"));
});

test("through the 9P server: a file that cannot be emptied is not open for that", async () => {
  const { state, empties } = await guest({ "/there/a": "one" });
  state.full = true;
  expect(await empties("/there/a")).toBe(false);
  state.full = false;
  expect(await empties("/there/a")).toBe(true);
});

test("through the 9P server: a save that failed is made up for, and the file can be changed", async () => {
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
  expect(await write(to, 4, bytes("two "))).toBe(true);
  expect(await close(to)).toBe(true);
  await close(other);
  expect(await text("/there/a")).toBe("one two ");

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

test("a place that gives parts is asked for one at a time, and not for too much", async () => {
  const { files } = world();
  let asked = 0;
  let closed = 0;
  const vfs = ninePVfs({
    ...files,
    openReadSource: () =>
      Promise.resolve({
        size: 200_000,
        async read(at: number, count: number) {
          if (asked++ || count > 65_536) throw new Error("busy");
          await new Promise((resolve) => setTimeout(resolve, 0));
          asked--;
          if (at === 7) throw new Error("no answer");
          return new Uint8Array(count);
        },
        close: () => Promise.resolve(void closed++),
      }),
  });
  const file = await vfs.openRead?.("/far/a");
  expect(file?.size).toBe(200_000);
  const parts = await Promise.allSettled(
    [0, 7, 100].map(async (at) => (await file?.read(at, 100_000))?.length),
  );
  expect(parts.map((part) => (part.status === "fulfilled" ? part.value : null))).toEqual([
    65_536,
    null,
    65_536,
  ]);
  await file?.close();
  expect(closed).toBe(1);
});

test("a write that the guest heard fail holds up no removal, and a held up one is told of", async () => {
  const { files: here, works } = world();
  const notices: string[] = [];
  let full = true;
  const files: NinePFiles = {
    ...here,
    openWrite: () =>
      Promise.resolve({
        size: 4,
        write: () => (full ? Promise.reject(new Error("full")) : Promise.resolve()),
        truncate: () => Promise.resolve(),
        flush: () => Promise.resolve(),
        close: () => Promise.reject(new Error("full")),
      }),
  };
  const told = ninePVfs(files, (text) => notices.push(text));
  for (full of [true, false]) {
    const writer = await told.openWrite?.("/there/a", {
      append: false,
      versioning: false,
      deferPersistence: true,
    });
    expect(await works(() => writer?.write(new Uint8Array(4)))).toBe(!full);
    expect(await works(() => writer?.close())).toBe(false);
    expect(await works(() => told.remove("/here/a"))).toBe(full);
  }
  expect(notices).toEqual(["/here/a is not removed: /there/a could not be written"]);
});
