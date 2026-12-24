import { afterEach, expect, spyOn, test } from "bun:test";
import { YoreError } from "../../../../std/errors.ts";
import { createFileServer, linkInside, type FileFacts, type FileVolume } from "./files.ts";
import { requestsFrom } from "./mount.ts";
import { OP } from "./wire.ts";

const utf8 = new TextEncoder();
const text = new TextDecoder();
const quiet = spyOn(console, "warn").mockImplementation(() => {});
afterEach(() => {
  quiet.mockClear();
});

/** A body of little-endian fields: a bigint is 64 bits, a number 32. */
function body(...fields: (bigint | number | string)[]): Uint8Array {
  const parts = fields.map((field) => {
    if (typeof field === "string") return utf8.encode(field);
    const out = new Uint8Array(typeof field === "bigint" ? 8 : 4);
    if (typeof field === "bigint") new DataView(out.buffer).setBigUint64(0, field, true);
    else new DataView(out.buffer).setUint32(0, field, true);
    return out;
  });
  return new Uint8Array(Buffer.concat(parts));
}

type Held = { bytes: Uint8Array | null; at: number };

/** Files in memory, and a kernel that asks for them. */
function setup(
  begin: Record<string, string | null> = {},
  { isLoose = false, hidesDots = false } = {},
) {
  /** As a Mac's disk takes names. */
  const fold = (path: string) => path.toLowerCase().replaceAll("ß", "ss");
  const files = new Map<string, Held>([["/", { bytes: null, at: 0 }]]);
  for (const [path, held] of Object.entries(begin))
    files.set(path, { bytes: held === null ? null : utf8.encode(held), at: 1_700_000_000_250 });
  const said: string[] = [];
  /** What is done before the volume answers: it waits, or refuses. */
  const before: { hook: (what: string, signal: AbortSignal) => Promise<void> } = {
    hook: () => Promise.resolve(),
  };
  const step = async (what: string, signal: AbortSignal) => {
    said.push(what);
    await before.hook(what, signal);
  };
  const facts = ({ bytes, at }: Held): FileFacts => ({
    kind: bytes ? "file" : "folder",
    size: bytes?.length ?? 0,
    modifiedAt: at,
  });
  const inside = (path: string) => (path === "/" ? "/" : `${path}/`);
  const volume: FileVolume = {
    async stat(path, signal) {
      await step(`stat ${path}`, signal);
      const held =
        files.get(path) ??
        (isLoose ? [...files].find(([each]) => fold(each) === fold(path))?.[1] : undefined);
      return held ? facts(held) : null;
    },
    async list(path, signal) {
      await step(`list ${path}`, signal);
      return [...files].flatMap(([each, held]) => {
        const name = each.slice(inside(path).length);
        const isShown = name && !name.includes("/") && !(hidesDots && name.startsWith("."));
        return each.startsWith(inside(path)) && isShown ? [{ ...facts(held), name }] : [];
      });
    },
    async open(path, ways, signal) {
      await step(`open ${path}${ways.create ? ` ${ways.create}` : ""}`, signal);
      let held = files.get(path);
      if (held && ways.create === "new") throw new YoreError(path, "EEXIST");
      if (!held) {
        if (!ways.create) throw new YoreError(path, "ENOENT");
        held = { bytes: new Uint8Array(0), at: 1 };
        files.set(path, held);
      }
      const file = held;
      const length = (size: number) => {
        const grown = new Uint8Array(size);
        grown.set((file.bytes ?? new Uint8Array(0)).subarray(0, size));
        file.bytes = grown;
      };
      return {
        size: file.bytes?.length ?? 0,
        async read(at, count, sig) {
          await step(`read ${String(at)} ${String(count)}`, sig);
          // Never more than three at once: it may give less than it was asked.
          return (file.bytes ?? new Uint8Array(0)).slice(at, at + Math.min(count, 3));
        },
        async write(at, bytes, sig) {
          await step(`write ${String(at)}`, sig);
          if (at + bytes.length > (file.bytes?.length ?? 0)) length(at + bytes.length);
          file.bytes?.set(bytes, at);
        },
        async resize(size, sig) {
          await step(`resize ${String(size)}`, sig);
          length(size);
        },
        async close(sig) {
          await step(`close ${path}`, sig);
        },
      };
    },
    async makeFolder(path, signal) {
      await step(`folder ${path}`, signal);
      files.set(path, { bytes: null, at: 1 });
    },
    async removeFolder(path, signal) {
      await step(`rmdir ${path}`, signal);
      if ([...files.keys()].some((each) => each.startsWith(`${path}/`)))
        throw new YoreError(path, "ENOTEMPTY");
      files.delete(path);
    },
    async remove(path, signal) {
      await step(`remove ${path}`, signal);
      files.delete(path);
    },
    async rename(from, to, replace, signal) {
      await step(`rename ${from} ${to}`, signal);
      if (!replace && files.has(to)) throw new YoreError(to, "EEXIST");
      for (const [each, held] of Array.from(files)) {
        if (each !== from && !each.startsWith(`${from}/`)) continue;
        files.delete(each);
        files.set(to + each.slice(from.length), held);
      }
    },
    async setModified(path, at, signal) {
      await step(`modified ${path}`, signal);
      const held = files.get(path);
      if (held) held.at = at;
    },
  };
  const answers = new Map<bigint, Uint8Array>();
  const server = createFileServer(volume, {
    uid: 1000,
    gid: 100,
    limits: { answer: 60, list: 120, stopped: 10, gone: 80 },
    reply: (answer) => {
      answers.set(new DataView(answer.buffer).getBigUint64(8, true), answer);
    },
  });
  let unique = 6n;
  const send = (opcode: number, node: bigint, content: Uint8Array) => {
    const request = new Uint8Array(40 + content.length);
    const head = new DataView(request.buffer);
    unique += 2n;
    head.setUint32(0, request.length, true);
    head.setUint32(4, opcode, true);
    head.setBigUint64(8, unique, true);
    head.setBigUint64(16, node, true);
    request.set(content, 40);
    return { id: unique, done: server.serve(request) };
  };
  async function ask(opcode: number, node: bigint, ...fields: (bigint | number | string)[]) {
    const { id, done } = send(opcode, node, body(...fields));
    await done;
    const answer = answers.get(id);
    if (!answer) throw new Error("no answer");
    const out = answer.slice(16);
    return {
      error: Math.abs(new DataView(answer.buffer).getInt32(4, true)),
      body: out,
      view: new DataView(out.buffer),
    };
  }
  const errorOf = async (...args: Parameters<typeof ask>) => (await ask(...args)).error;
  /** The node at `path`, as the kernel finds it. */
  async function walk(path: string): Promise<bigint> {
    let node = 1n;
    for (const name of path.split("/").filter(Boolean)) {
      const { error, view } = await ask(OP.LOOKUP, node, `${name}\0`);
      if (error) throw new Error(`${name}: ${String(error)}`);
      node = view.getBigUint64(0, true);
    }
    return node;
  }
  const open = async (node: bigint, flags: number) =>
    (await ask(OP.OPEN, node, flags, 0)).view.getBigUint64(0, true);
  const create = async (folder: bigint, name: string, flags = 0o301) => {
    const { error, view } = await ask(OP.CREATE, folder, flags, 0o100644, 0, 0, `${name}\0`);
    return error
      ? { error, node: 0n, handle: 0n }
      : { error, node: view.getBigUint64(0, true), handle: view.getBigUint64(128, true) };
  };
  const write = (node: bigint, handle: bigint, at: number, what: string) =>
    ask(OP.WRITE, node, handle, BigInt(at), what.length, 0, 0n, 0, 0, what);
  const read = async (node: bigint, handle: bigint, at: number, count: number) =>
    text.decode((await ask(OP.READ, node, handle, BigInt(at), count, 0, 0n, 0, 0)).body);
  const close = async (node: bigint, handle: bigint) => {
    const error = await errorOf(OP.FLUSH, node, handle, 0, 0, 0n);
    await ask(OP.RELEASE, node, handle, 0, 0, 0n);
    return error;
  };
  const factsOf = async (node: bigint) => {
    const { error, view } = await ask(OP.GETATTR, node, 0, 0, 0n);
    if (error) return error;
    return {
      number: view.getBigUint64(16, true),
      size: Number(view.getBigUint64(24, true)),
      mode: view.getUint32(16 + 60, true).toString(8),
    };
  };
  async function names(path: string) {
    const node = await walk(path);
    const handle = (await ask(OP.OPENDIR, node, 0, 0)).view.getBigUint64(0, true);
    const { view, body: bytes } = await ask(OP.READDIR, node, handle, 0n, 4096, 0, 0n, 0, 0);
    const out: string[] = [];
    for (let at = 0; at < bytes.length; ) {
      const length = view.getUint32(at + 16, true);
      out.push(text.decode(bytes.subarray(at + 24, at + 24 + length)));
      at += (24 + length + 7) & ~7;
    }
    return out.slice(2);
  }
  const held = (path: string) => {
    const bytes = files.get(path)?.bytes;
    return bytes ? text.decode(bytes) : bytes;
  };
  return {
    volume,
    files,
    said,
    before,
    server,
    send,
    ask,
    errorOf,
    walk,
    open,
    create,
    write,
    read,
    close,
    factsOf,
    names,
    held,
  };
}
/** Never answers, until it is given up. */
const never = (_: string, signal: AbortSignal) =>
  new Promise<void>((_done, reject) => {
    signal.addEventListener("abort", () => {
      reject(signal.reason as Error);
    });
  });
const setLength = (length: number) =>
  [8, 0, 0n, BigInt(length), 0n, 0n, 0n, 0n, 0, 0, 0, 0, 0, 0, 0, 0] as const;

test("a file is changed in place, each write answered once it is there", async () => {
  const { walk, open, write, read, close, held, factsOf, ask } = setup({ "/a": "hello world" });
  const node = await walk("/a");
  const handle = await open(node, 2);
  await write(node, handle, 6, "there");
  expect(held("/a")).toBe("hello there");
  // Read whole, though the other side gives three bytes at a time.
  expect(await read(node, handle, 0, 100)).toBe("hello there");
  await write(node, handle, 11, "!!");
  expect(await factsOf(node)).toMatchObject({ size: 13, mode: "100644" });
  await ask(OP.SETATTR, node, ...setLength(5));
  expect(held("/a")).toBe("hello");
  expect(await factsOf(node)).toMatchObject({ size: 5 });
  expect(await close(node, handle)).toBe(0);
});

test("a write that fails says so itself, and its close once more", async () => {
  const { create, write, close, before, held } = setup();
  const { node, handle } = await create(1n, "new");
  before.hook = (what) =>
    what.startsWith("write 4")
      ? Promise.reject(new YoreError("full", "ENOSPC"))
      : Promise.resolve();
  expect((await write(node, handle, 0, "good")).error).toBe(0);
  expect((await write(node, handle, 4, "lost")).error).toBe(28);
  expect(await close(node, handle)).toBe(28);
  expect(held("/new")).toBe("good");
});

test("one that is there is not made anew, unless it may be", async () => {
  const { create, held } = setup({ "/a": "1" });
  expect((await create(1n, "a")).error).toBe(17);
  expect((await create(1n, "a", 0o102)).error).toBe(0);
  expect(held("/a")).toBe("1");
});

test("a renamed folder's files are found, and an open one stays itself", async () => {
  const { walk, open, read, errorOf, factsOf, said, held } = setup({
    "/d": null,
    "/d/a": "one",
    "/e": "two",
  });
  const a = await walk("/d/a");
  const { number } = (await factsOf(a)) as { number: bigint };
  const e = await walk("/e");
  const old = await open(e, 0);
  expect(await errorOf(OP.RENAME, 1n, 1n, "d\0x\0")).toBe(0);
  expect(await factsOf(a)).toMatchObject({ number, size: 3 });
  expect(said.at(-1)).toBe("stat /x/a");
  // Over another: whoever has that open keeps what they had.
  expect(await errorOf(OP.RENAME, await walk("/x"), 1n, "a\0e\0")).toBe(0);
  expect(held("/e")).toBe("one");
  expect(await factsOf(a)).toMatchObject({ number });
  expect(await factsOf(e)).toMatchObject({ size: 3 });
  await read(e, old, 0, 1);
  // Not over one, when it must not be.
  expect(await errorOf(OP.RENAME2, 1n, 1n, 1, 0, "e\0x\0")).toBe(17);
});

test("no server is asked to give an item another spelling of its own name", async () => {
  const EEXIST = 17;
  const begin = { "/Notes": "n", "/Strasse": "s", "/Plans": null, "/Plans/a": "a" };
  const { said, errorOf, files, walk } = setup(begin, { isLoose: true });
  const plans = await walk("/Plans");
  for (const names of ["Notes\0notes\0", "NOTES\0Notes\0", "Strasse\0Straße\0", "Plans\0plans\0"]) {
    // Told to replace (`mv`, a save), and told not to (Filer).
    expect(await errorOf(OP.RENAME, 1n, 1n, names)).toBe(EEXIST);
    expect(await errorOf(OP.RENAME2, 1n, 1n, 0, 0, names)).toBe(EEXIST);
    expect(await errorOf(OP.RENAME2, 1n, 1n, 1, 0, names)).toBe(EEXIST);
  }
  // By another spelling of the folder it is in, too.
  const same = await walk("/plans");
  expect(await errorOf(OP.RENAME, plans, same, "a\0a\0")).toBe(EEXIST);
  expect(said.filter((each) => /^(rename|remove|rmdir)/.test(each))).toEqual([]);
  expect([...files.keys()]).toEqual(["/", ...Object.keys(begin)]);
});

test("nor when the folder can't be listed", async () => {
  const { said, before, errorOf } = setup({ "/a": "a", "/b": "b" });
  before.hook = (what) =>
    what.startsWith("list") ? Promise.reject(new YoreError("no", "EACCES")) : Promise.resolve();
  expect(await errorOf(OP.RENAME, 1n, 1n, "a\0b\0")).toBe(13);
  expect(said.filter((each) => each.startsWith("rename"))).toEqual([]);
});

test("a server that keeps two spellings apart has two items, and one replaces the other", async () => {
  const { errorOf, files, held } = setup({
    "/Strasse": "new",
    "/Straße": "old",
    "/Notes": "new",
    "/notes": "old",
    "/Plan": "p",
  });
  expect(await errorOf(OP.RENAME, 1n, 1n, "Strasse\0Straße\0")).toBe(0);
  expect(await errorOf(OP.RENAME, 1n, 1n, "Notes\0notes\0")).toBe(0);
  expect([held("/Straße"), held("/notes")]).toEqual(["new", "new"]);
  expect(await errorOf(OP.RENAME, 1n, 1n, "Plan\0plan\0")).toBe(0);
  expect([...files.keys()].sort()).toEqual(["/", "/Straße", "/notes", "/plan"]);
});

test("two that look alike are told apart by one list, others and a new name by none", async () => {
  const { said, errorOf } = setup({ "/.part": "new", "/a": "old", "/.more": "newer" });
  const lists = () => said.filter((each) => each.startsWith("list")).length;
  expect(await errorOf(OP.RENAME, 1n, 1n, ".part\0a\0")).toBe(0);
  expect(lists()).toBe(1);
  expect(await errorOf(OP.RENAME, 1n, 1n, ".more\0a\0")).toBe(0);
  expect(await errorOf(OP.RENAME, 1n, 1n, "a\0new\0")).toBe(0);
  expect(lists()).toBe(1);
  expect(await errorOf(OP.RENAME, 1n, 1n, "gone\0new\0")).toBe(2);
});

test("an editor saves by way of a hidden file on a server that does not list those", async () => {
  const begin = { "/a": "old", "/b": "same", "/.b": "size" };
  const { create, write, close, errorOf, held, names } = setup(begin, {
    isLoose: true,
    hidesDots: true,
  });
  const { node, handle } = await create(1n, ".a.part");
  await write(node, handle, 0, "newer");
  await close(node, handle);
  expect(await names("/")).toEqual(["a", "b"]);
  expect(await errorOf(OP.RENAME, 1n, 1n, ".a.part\0a\0")).toBe(0);
  expect([held("/a"), held("/.a.part")]).toEqual(["newer", undefined]);
  // Nothing tells these two apart.
  expect(await errorOf(OP.RENAME, 1n, 1n, ".b\0b\0")).toBe(17);
  expect([held("/b"), held("/.b")]).toEqual(["same", "size"]);
});

test("a rename may take longer than one question", async () => {
  const { before, errorOf, held } = setup({ "/.part": "newer", "/a": "old" });
  before.hook = (what) => (what.startsWith("rename") ? Bun.sleep(100) : Promise.resolve());
  expect(await errorOf(OP.RENAME, 1n, 1n, ".part\0a\0")).toBe(0);
  expect(held("/a")).toBe("newer");
});

test("a file that is changed while it is looked at is not taken for two", async () => {
  const { said, before, files, errorOf } = setup({ "/Strasse": "s" }, { isLoose: true });
  before.hook = (what) => {
    const it = files.get("/Strasse");
    if (it && what === "stat /Straße") it.at++;
    return Promise.resolve();
  };
  expect(await errorOf(OP.RENAME, 1n, 1n, "Strasse\0Straße\0")).toBe(17);
  expect(said.filter((each) => each.startsWith("rename"))).toEqual([]);
});

test("a name that is gone does not count, though it was listed just now", async () => {
  const { said, files, names, errorOf } = setup({ "/Straße": "s" }, { isLoose: true });
  expect(await names("/")).toEqual(["Straße"]);
  // Another computer gives it its other spelling.
  const it = files.get("/Straße");
  if (it) files.set("/Strasse", it);
  files.delete("/Straße");
  expect(await names("/")).toEqual(["Strasse"]);
  expect(await errorOf(OP.RENAME, 1n, 1n, "Straße\0Strasse\0")).toBe(17);
  expect(said.filter((each) => each.startsWith("rename"))).toEqual([]);
  expect([...files.keys()]).toEqual(["/", "/Strasse"]);
});

test("a file is deleted, and a folder that holds something is not", async () => {
  const { walk, errorOf, factsOf, held } = setup({ "/d": null, "/d/a": "one" });
  const [folder, file] = [await walk("/d"), await walk("/d/a")];
  expect(await errorOf(OP.RMDIR, 1n, "d\0")).toBe(39);
  expect(await errorOf(OP.UNLINK, folder, "a\0")).toBe(0);
  expect([held("/d/a"), await factsOf(file)]).toEqual([undefined, 2]);
  expect(await errorOf(OP.RMDIR, 1n, "d\0")).toBe(0);
});

test("what is done to a name waits until the file is closed", async () => {
  const { create, write, close, errorOf, said, before } = setup();
  const { node, handle } = await create(1n, "a");
  await write(node, handle, 0, "x");
  before.hook = async (what) => {
    if (what.startsWith("close")) await Bun.sleep(20);
    said.push(`${what}: done`);
  };
  await close(node, handle);
  await errorOf(OP.RENAME, 1n, 1n, "a\0b\0");
  expect(said.slice(-8)).toEqual([
    "close /a",
    "close /a: done",
    "stat /a",
    "stat /a: done",
    "stat /b",
    "stat /b: done",
    "rename /a /b",
    "rename /a /b: done",
  ]);
});

test("a listing answers for its files a while, until something changes", async () => {
  const { names, walk, said, errorOf } = setup({ "/a": "1", "/b": "2" });
  expect(await names("/")).toEqual(["a", "b"]);
  await walk("/a");
  await walk("/b");
  expect(said).toEqual(["list /"]);
  await errorOf(OP.UNLINK, 1n, "b\0");
  await walk("/a");
  expect(said.at(-1)).toBe("stat /a");
});

test("another computer's word is taken for what it can be", async () => {
  const { volume, names, walk, factsOf } = setup();
  const odd = (name: string, size = 1, modifiedAt = 1) => ({
    name,
    kind: "file" as const,
    size,
    modifiedAt,
  });
  volume.list = () =>
    Promise.resolve([
      ...["ok", "ok", "..", ".", "", "a/b", "a\0b", "\ud800", "x".repeat(256)].map((name) =>
        odd(name),
      ),
      odd("odd", Number.NaN, Number.NaN),
      odd("huge", -5, 1e300),
    ]);
  expect(await names("/")).toEqual(["ok", "odd", "huge"]);
  expect(await factsOf(await walk("/odd"))).toMatchObject({ size: 0 });
  expect(await factsOf(await walk("/huge"))).toMatchObject({ size: 0 });
});

test("a link leads nowhere outside its folder", async () => {
  for (const [path, target, way] of [
    ["/l", "a/b", "a/b"],
    ["/d/l", "../a", "../a"],
    ["/d/l", "/d/x", "x"],
    ["/d/e/l", "/", "../.."],
    ["/d/l", ".", "."],
    // An "up" after a name could lead out: that name may be a link itself.
    ["/s", "a/b/c/l/../../../x", "a/x"],
    ["/l", "../etc/passwd", null],
    ["/d/l", "../../etc", null],
    ["/l", "a/../../etc", null],
    ["/l", "", null],
  ] as const)
    expect([path, target, linkInside(path, target)]).toEqual([path, target, way]);
  const { volume, ask, errorOf, walk } = setup({ "/l": "" });
  let target = "sub/x";
  volume.readLink = () => Promise.resolve(target);
  const node = await walk("/l");
  expect(text.decode((await ask(OP.READLINK, node)).body)).toBe("sub/x");
  target = "/../etc/passwd";
  expect(await errorOf(OP.READLINK, node)).toBe(13);
});

test("a computer that is gone is waited for once, then not for a while", async () => {
  const { errorOf, before, said } = setup({ "/a": "1" });
  before.hook = never;
  expect(await errorOf(OP.LOOKUP, 1n, "a\0")).toBe(110);
  // The second is not asked for at all.
  expect(await errorOf(OP.LOOKUP, 1n, "a\0")).toBe(113);
  expect(said).toHaveLength(1);
  before.hook = () => Promise.resolve();
  await Bun.sleep(100);
  expect(await errorOf(OP.LOOKUP, 1n, "a\0")).toBe(0);
});

test("one slow answer does not make the others fail", async () => {
  const { errorOf, before } = setup({ "/a": "1", "/slow": "2" });
  before.hook = (what, signal) => (what === "stat /slow" ? never(what, signal) : Promise.resolve());
  const slow = errorOf(OP.LOOKUP, 1n, "slow\0");
  await Bun.sleep(20);
  expect(await errorOf(OP.LOOKUP, 1n, "a\0")).toBe(0);
  expect(await slow).toBe(110);
  expect(await errorOf(OP.LOOKUP, 1n, "a\0")).toBe(0);
});

test("a program that is stopped is let go, and one that is only told something is not", async () => {
  const { walk, send, before, said, errorOf } = setup({ "/a": "1" });
  await walk("/a");
  before.hook = async (what, signal) => {
    if (what === "stat /b") await never(what, signal);
    else await Bun.sleep(3);
  };
  /** Whether it was let go before the time an answer has was over. */
  const interrupted = async (name: string) => {
    const { id, done } = send(OP.LOOKUP, 1n, body(`${name}\0`));
    const { done: told } = send(OP.INTERRUPT, 0n, body(id));
    // Two timers of one process end in their order, however busy it is.
    return Promise.race([
      Promise.all([done, told]).then(() => true),
      Bun.sleep(45).then(() => false),
    ]);
  };
  // (Its answer was quicker than the patience with it.)
  await interrupted("a");
  expect(await interrupted("b")).toBe(true);
  expect(said.slice(-2)).toEqual(["stat /a", "stat /b"]);
  // It is not taken for gone.
  expect(await errorOf(OP.LOOKUP, 1n, "a\0")).toBe(0);
});

test("a file that is opened too late is closed again", async () => {
  const { walk, before, said, errorOf } = setup({ "/a": "1" });
  const node = await walk("/a");
  await Bun.sleep(2);
  before.hook = (what) => (what.startsWith("open") ? Bun.sleep(90) : Promise.resolve());
  expect(await errorOf(OP.OPEN, node, 0, 0)).toBe(110);
  // It is gone, for now; it answers after all.
  expect(await errorOf(OP.GETATTR, node, 0, 0, 0n)).toBe(113);
  await Bun.sleep(40);
  expect(said.slice(-2)).toEqual(["open /a", "close /a"]);
  before.hook = () => Promise.resolve();
  expect(await errorOf(OP.OPEN, node, 0, 0)).toBe(0);
});

test("requests come whole, however the socket cuts them", () => {
  const request = (length: number, fill: number) => {
    const bytes = new Uint8Array(length).fill(fill);
    new DataView(bytes.buffer).setUint32(0, length, true);
    return bytes;
  };
  const all = [request(40, 1), request(300, 2), request(41, 3)];
  const bytes = new Uint8Array(all.flatMap((each) => [...each]));
  for (const size of [1, 3, 39, 40, 41, 200, bytes.length]) {
    const got: Uint8Array[] = [];
    const take = requestsFrom((each) => {
      got.push(each);
    });
    for (let at = 0; at < bytes.length; at += size) take(bytes.slice(at, at + size));
    expect(got).toEqual(all);
  }
});
