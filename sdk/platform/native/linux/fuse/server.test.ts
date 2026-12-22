import { expect, spyOn, test } from "bun:test";
import { YoreError } from "../../../../std/errors.ts";
import { createFuseServer, type FuseEntry, type FuseVolume } from "./server.ts";

const utf8 = new TextEncoder();
const text = new TextDecoder();
const [LOOKUP, FORGET, GETATTR, SETATTR, OPEN, READ, WRITE, RELEASE, FLUSH] = [
  1, 2, 3, 4, 14, 15, 16, 18, 25,
];
const [INIT, OPENDIR, READDIR, CREATE, RENAME] = [26, 27, 28, 35, 12];
const [MKDIR, UNLINK, POLL] = [9, 10, 40];

function setup(files: Record<string, Uint8Array | null> = {}) {
  const volume: FuseVolume = {
    longest: 1000,
    stat: (path) => {
      const at = files[path];
      const entry: FuseEntry | null =
        at === undefined
          ? null
          : at === null
            ? { folder: true, size: 0, modifiedAt: 0, takesFiles: true }
            : { folder: false, size: at.length, modifiedAt: 1_700_000_000_500 };
      return Promise.resolve(entry);
    },
    list: (path) =>
      Promise.resolve(
        Object.entries(files)
          .filter(
            ([each]) =>
              each !== "/" && each.slice(0, each.lastIndexOf("/")) === (path === "/" ? "" : path),
          )
          .map(([each, bytes]) => ({
            name: each.slice(each.lastIndexOf("/") + 1),
            folder: bytes === null,
            size: bytes?.length ?? 0,
            modifiedAt: 0,
          })),
      ),
    read: (path, at, count) =>
      Promise.resolve((files[path] ?? new Uint8Array(0)).subarray(at, at + count)),
    create(path, bytes) {
      if (bytes[0] === 0xff) return Promise.reject(new YoreError(path, "EOFFLINE"));
      files[path] = bytes;
      return Promise.resolve();
    },
  };
  const answers: Uint8Array[] = [];
  /** What a program has open still. */
  const open = new Set<string>();
  const unsent: string[] = [];
  const server = createFuseServer(volume, {
    uid: 1000,
    gid: 100,
    reply: (answer) => answers.push(answer),
    isOpen: (path) => Promise.resolve(open.has(path)),
    unsent(path, bytes) {
      unsent.push(`${path} ${String(bytes.length)}`);
      return Promise.resolve();
    },
  });
  let unique = 7n;
  /** Sends a request as the kernel does; its answer's error and body. */
  async function ask(opcode: number, node: bigint, body = new Uint8Array(0)) {
    const request = new Uint8Array(40 + body.length);
    const head = new DataView(request.buffer);
    head.setUint32(0, request.length, true);
    head.setUint32(4, opcode, true);
    head.setBigUint64(8, ++unique, true);
    head.setBigUint64(16, node, true);
    request.set(body, 40);
    answers.length = 0;
    await server.serve(request);
    const [answer] = answers;
    if (!answer) return null;
    const view = new DataView(answer.buffer);
    expect(view.getUint32(0, true)).toBe(answer.length);
    expect(view.getBigUint64(8, true)).toBe(unique);
    const out = answer.slice(16);
    return { error: view.getInt32(4, true), body: out, view: new DataView(out.buffer) };
  }
  const get = async (...args: Parameters<typeof ask>) => {
    const answer = await ask(...args);
    if (!answer) throw new Error("no answer");
    return answer;
  };
  const lookup = (node: bigint, name: string) => get(LOOKUP, node, utf8.encode(`${name}\0`));
  return { files, open, unsent, server, ask, get, lookup };
}

/** A body of little-endian fields: a bigint is 64 bits, a number 32. */
function body(...fields: (bigint | number | Uint8Array)[]): Uint8Array<ArrayBuffer> {
  const size = (field: bigint | number | Uint8Array) =>
    typeof field === "bigint" ? 8 : typeof field === "number" ? 4 : field.length;
  const out = new Uint8Array(fields.reduce<number>((sum, field) => sum + size(field), 0));
  const view = new DataView(out.buffer);
  let at = 0;
  for (const field of fields) {
    if (typeof field === "bigint") view.setBigUint64(at, field, true);
    else if (typeof field === "number") view.setUint32(at, field, true);
    else out.set(field, at);
    at += size(field);
  }
  return out;
}
const read = (handle: bigint, at: bigint, count: number) => body(handle, at, count, 0, 0n, 0, 0);
const write = (at: bigint, bytes: Uint8Array) => body(0n, at, bytes.length, 0, 0n, 0, 0, bytes);

test("it agrees on the protocol's version, and takes writes longer than a page", async () => {
  const { get } = setup();
  const { error, view } = await get(INIT, 0n, body(7, 45, 131072, 0xffffffff, 0));
  expect(error).toBe(0);
  expect([view.getUint32(0, true), view.getUint32(4, true)]).toEqual([7, 31]);
  expect(view.getUint32(12, true) & (1 << 5)).not.toBe(0);
  expect(view.getUint32(20, true)).toBeGreaterThan(4096);
});

test("a file is looked up, and read a part at a time", async () => {
  const { get, lookup } = setup({ "/": null, "/Bob": null, "/Bob/a.txt": utf8.encode("hello") });
  const bob = await lookup(1n, "Bob");
  expect(bob.view.getUint32(40 + 60, true)).toBe(0o040755);
  const file = await lookup(bob.view.getBigUint64(0, true), "a.txt");
  const node = file.view.getBigUint64(0, true);
  expect(file.view.getBigUint64(40 + 8, true)).toBe(5n);
  expect(file.view.getBigUint64(40 + 32, true)).toBe(1_700_000_000n);
  expect(file.view.getUint32(40 + 60, true)).toBe(0o100444);
  expect([file.view.getUint32(40 + 68, true), file.view.getUint32(40 + 72, true)]).toEqual([
    1000, 100,
  ]);
  expect((await get(OPEN, node, body(0, 0))).error).toBe(0);
  expect(text.decode((await get(READ, node, read(0n, 1n, 3))).body)).toBe("ell");
  expect((await get(READ, node, read(0n, 5n, 3))).body.length).toBe(0);
});

test("a missing name is ENOENT, and an operation it does not do ENOSYS", async () => {
  const { lookup, get } = setup({ "/": null });
  expect((await lookup(1n, "none")).error).toBe(-2);
  expect((await get(POLL, 1n)).error).toBe(-38);
  expect((await get(GETATTR, 99n, body(0, 0, 0n))).error).toBe(-2);
});

test("a listing is given in parts that fit, and leaves out what is no file name", async () => {
  const files: Record<string, Uint8Array | null> = { "/": null };
  for (let i = 0; i < 20; i++) files[`/file ${String(i)}`] = new Uint8Array(0);
  const { get } = setup({ ...files, "/..": null });
  const opened = await get(OPENDIR, 1n, body(0, 0));
  const handle = opened.view.getBigUint64(0, true);
  const names: string[] = [];
  let from = 0n;
  for (let rounds = 0; rounds < 50; rounds++) {
    const part = await get(READDIR, 1n, read(handle, from, 200));
    if (!part.body.length) break;
    expect(part.body.length).toBeLessThanOrEqual(200);
    for (let at = 0; at < part.body.length; ) {
      const length = part.view.getUint32(at + 16, true);
      names.push(text.decode(part.body.subarray(at + 24, at + 24 + length)));
      from = part.view.getBigUint64(at + 8, true);
      at += (24 + length + 7) & ~7;
    }
  }
  expect(names).toEqual([".", "..", ...Array.from({ length: 20 }, (_, i) => `file ${String(i)}`)]);
});

test("a new file is saved whole when it is closed, and never over another", async () => {
  const { files, get, lookup } = setup({ "/": null, "/a": utf8.encode("a") });
  const create = (name: string) => get(CREATE, 1n, body(1, 0o644, 0, 0, utf8.encode(`${name}\0`)));
  expect((await create("a")).error).toBe(-17);
  const made = await create("new");
  const node = made.view.getBigUint64(0, true);
  await get(WRITE, node, write(2n, utf8.encode("cd")));
  await get(WRITE, node, write(0n, utf8.encode("ab")));
  expect(files["/new"]).toBeUndefined();
  expect((await lookup(1n, "new")).view.getBigUint64(40 + 8, true)).toBe(4n);
  expect((await get(FLUSH, node, body(0n, 0, 0, 0n))).error).toBe(0);
  expect(text.decode(files["/new"] ?? undefined)).toBe("abcd");
  expect((await get(WRITE, node, write(0n, utf8.encode("x")))).error).toBe(-30);
  await get(RELEASE, node, body(0n, 0, 0, 0n));
  expect((await get(OPEN, node, body(1, 0))).error).toBe(-30);
});

test("closing says why a new file was not taken", async () => {
  const { get, lookup } = setup({ "/": null });
  const made = await get(CREATE, 1n, body(1, 0o644, 0, 0, utf8.encode("bad\0")));
  const node = made.view.getBigUint64(0, true);
  await get(WRITE, node, write(0n, new Uint8Array([0xff])));
  expect((await get(FLUSH, node, body(0n, 0, 0, 0n))).error).toBe(-113);
  expect((await lookup(1n, "bad")).error).toBe(-2);
});

test("a new file longer than the volume takes is EFBIG; one of another's cannot change", async () => {
  const { get, lookup } = setup({ "/": null, "/a": utf8.encode("a") });
  const made = await get(CREATE, 1n, body(1, 0o644, 0, 0, utf8.encode("long\0")));
  const node = made.view.getBigUint64(0, true);
  expect((await get(WRITE, node, write(999n, new Uint8Array(1)))).error).toBe(0);
  expect((await get(WRITE, node, write(1000n, new Uint8Array(1)))).error).toBe(-27);
  const theirs = (await lookup(1n, "a")).view.getBigUint64(0, true);
  expect((await get(SETATTR, theirs, body(8, 0, 0n, 0n))).error).toBe(-1);
});

test("a file the kernel forgot is known again by its name", async () => {
  const { ask, get, lookup } = setup({ "/": null, "/a": utf8.encode("a") });
  const node = (await lookup(1n, "a")).view.getBigUint64(0, true);
  expect((await lookup(1n, "a")).view.getBigUint64(0, true)).toBe(node);
  expect(await ask(FORGET, node, body(1n))).toBeNull();
  expect((await get(GETATTR, node, body(0, 0, 0n))).error).toBe(0);
  await ask(FORGET, node, body(1n));
  expect((await get(GETATTR, node, body(0, 0, 0n))).error).toBe(-2);
  expect((await lookup(1n, "a")).view.getBigUint64(0, true)).not.toBe(node);
});

test("a failure with no code of its own is EIO, and is told", async () => {
  const warned = spyOn(console, "warn").mockImplementation(() => {});
  const replies: Uint8Array[] = [];
  const broken = () => Promise.reject(new Error("broken"));
  const server = createFuseServer(
    { longest: 1, stat: broken, list: broken, read: broken, create: broken },
    {
      uid: 0,
      gid: 0,
      isOpen: () => Promise.resolve(false),
      unsent: () => Promise.resolve(),
      reply: (answer) => replies.push(answer),
    },
  );
  await server.serve(body(56, GETATTR, 1n, 1n, 0n, 0n, 0, 0, 0n));
  expect(new DataView((replies[0] ?? new Uint8Array(16)).buffer).getInt32(4, true)).toBe(-5);
  expect(warned).toHaveBeenCalled();
  warned.mockRestore();
});

test("a file a program has open twice is saved when the last is closed", async () => {
  const { files, open, get } = setup({ "/": null });
  const made = await get(CREATE, 1n, body(1, 0o644, 0, 0, utf8.encode("a\0")));
  const node = made.view.getBigUint64(0, true);
  open.add("/a");
  await get(FLUSH, node, body(0n, 0, 0, 0n));
  await get(WRITE, node, write(0n, utf8.encode("late")));
  expect(files["/a"]).toBeUndefined();
  open.clear();
  await get(FLUSH, node, body(0n, 0, 0, 0n));
  expect(text.decode(files["/a"] ?? undefined)).toBe("late");
});

test("a file saved aside is taken under the name it is given, or not at all", async () => {
  const { files, get, lookup } = setup({ "/": null, "/taken": utf8.encode("a") });
  const save = async (name: string) => {
    const made = await get(CREATE, 1n, body(1, 0o644, 0, 0, utf8.encode(`${name}\0`)));
    const node = made.view.getBigUint64(0, true);
    await get(WRITE, node, write(0n, utf8.encode("x")));
    expect((await get(FLUSH, node, body(0n, 0, 0, 0n))).error).toBe(0);
    await get(RELEASE, node, body(0n, 0, 0, 0n));
    return node;
  };
  const rename = (from: string, to: string) =>
    get(RENAME, 1n, body(1n, utf8.encode(`${from}\0${to}\0`)));
  const node = await save(".tmp-é");
  expect(Object.keys(files)).toEqual(["/", "/taken"]);
  expect((await rename(".tmp-é", "taken")).error).toBe(-17);
  expect((await rename(".tmp-é", "real")).error).toBe(0);
  expect(text.decode(files["/real"] ?? undefined)).toBe("x");
  expect(text.decode((await get(READ, node, read(0n, 0n, 9))).body)).toBe("x");
  await save(".gone");
  expect((await get(UNLINK, 1n, utf8.encode(".gone\0"))).error).toBe(0);
  expect((await lookup(1n, ".gone")).error).toBe(-2);
  expect(files["/.gone"]).toBeUndefined();
  // What a neighbor has already is as it is.
  expect((await rename("taken", "other")).error).toBe(-30);
  expect((await get(UNLINK, 1n, utf8.encode("taken\0"))).error).toBe(-30);
  expect((await get(MKDIR, 1n, body(0o755, 0, utf8.encode("d\0")))).error).toBe(-30);
});

test("a hidden file whose close was answered already is saved before the end, or handed back", async () => {
  const { files, get, unsent, server } = setup({ "/": null });
  const save = async (name: string, bytes: Uint8Array) => {
    const made = await get(CREATE, 1n, body(1, 0o644, 0, 0, utf8.encode(`${name}\0`)));
    const node = made.view.getBigUint64(0, true);
    await get(WRITE, node, write(0n, bytes));
    expect((await get(FLUSH, node, body(0n, 0, 0, 0n))).error).toBe(0);
  };
  await save(".env", utf8.encode("key"));
  await save(".refused", new Uint8Array([0xff, 1]));
  await server.finish(1000);
  expect(text.decode(files["/.env"] ?? undefined)).toBe("key");
  expect(unsent).toEqual(["/.refused 2"]);
});
