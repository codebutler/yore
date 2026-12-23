import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bytesToBase64 } from "../../../std/internal/base64.ts";
import { createNativeVfs } from "../../apps/internal/native-app-vfs.ts";
import { Arrivals, type ArrivalFiles } from "./arrivals.ts";
import { MAX_FILE_BYTES, MAX_PART_BYTES } from "./protocol.ts";

const KEPT = "/Home/Library/neighbors/Arriving";
const MB = 1024 * 1024;
let folder = "";
let vfs: ReturnType<typeof createNativeVfs>;
let files: ArrivalFiles;
let arrivals: Arrivals;
/** What it was asked to find room for, and whether there is. */
let asked: number[] = [];
let full = false;
let clock = 0;
let round = 0;
let shared = "";

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "yore-arrivals-"));
  vfs = createNativeVfs({ rootDirectory: folder, catalog: [] });
  await vfs.init();
});
afterAll(async () => {
  await vfs.dispose();
  await rm(folder, { recursive: true, force: true });
});
beforeEach(async () => {
  asked = [];
  full = false;
  clock = 0;
  files = {
    ...vfs,
    storageQuotaShortfall(bytes) {
      asked.push(bytes);
      return Promise.resolve(full ? "no room" : null);
    },
  };
  await vfs.remove(KEPT).catch(() => {});
  shared = `/Home/Shared/${String(++round)}`;
  await vfs.mkdir(shared);
  arrivals = new Arrivals(
    files,
    () => KEPT,
    nobody,
    () => clock,
  );
});

const may = () => Promise.resolve(true);
/** Nobody here is a stranger. */
const nobody = { take: () => Promise.reject(new Error("a stranger")) };
const idOf = (n: number) => n.toString(16).padStart(16, "0");
const bytesOf = (length: number) => Uint8Array.from({ length }, (_, at) => (at * 7) % 256);
const code = (work: Promise<unknown>) =>
  work.then(
    () => "",
    (error: unknown) => (error as { code?: string }).code ?? String(error),
  );
const left = async () => (await vfs.list(KEPT)).map((entry) => entry.name);
const contentOf = async (path: string) =>
  new Uint8Array(await (await vfs.readBlob(path)).arrayBuffer());

/** One neighbor sending one file. */
function sender(name: string, { n = 1, who = "bob", peer = "bob-1" } = {}) {
  const target = `${shared}/${name}`;
  const ask = (request: object) => arrivals.take(who, peer, target, request, may);
  const id = idOf(n);
  return {
    target,
    begin: (says: object) => ask({ id, at: 0, bytes: "", type: "file", ...says }),
    piece: (at: number, bytes: Uint8Array, says: object = {}) =>
      ask({ id, at, bytes: bytesToBase64(bytes), ...says }),
    end: (size: number) => ask({ id, at: size, bytes: "", end: true, size }),
    drop: () => ask({ id, at: 0, bytes: "", drop: true }),
  };
}

test("a file comes in pieces, and is in its place at once when it is whole", async () => {
  const pdf = bytesOf(MAX_PART_BYTES + 1000);
  const { target, begin, piece, end } = sender("a.pdf");
  expect(await begin({ size: pdf.length, mime: "application/pdf", creator: "viewer" })).toEqual({
    at: 0,
  });
  expect(await vfs.stat(target)).toMatchObject({ size: 0 });
  await piece(0, pdf.subarray(0, MAX_PART_BYTES));
  expect(await vfs.stat(target)).toMatchObject({ size: 0 });
  await piece(MAX_PART_BYTES, pdf.subarray(MAX_PART_BYTES));
  expect(await end(pdf.length)).toEqual({ size: pdf.length });
  expect(await contentOf(target)).toEqual(pdf);
  expect(await vfs.stat(target)).toMatchObject({
    type: "file",
    mime: "application/pdf",
    creator: "viewer",
    size: pdf.length,
  });
  expect(await left()).toEqual([]);
});

test("words stay a text of their type, and what is no text is refused", async () => {
  const words = new TextEncoder().encode("\ufeffHello, Zoë");
  const page = sender("a.txt");
  await page.begin({ size: words.length, type: "note", text: true });
  await page.piece(0, words);
  expect(await page.end(words.length)).toEqual({ size: words.length });
  expect(await vfs.stat(page.target)).toMatchObject({ type: "note", body: "\ufeffHello, Zoë" });
  const bad = sender("b.txt", { n: 2 });
  await bad.begin({ size: 2, type: "note", text: true });
  await bad.piece(0, Uint8Array.of(0xff, 0xfe));
  expect(await code(bad.end(2))).toBe("EINVAL");
  expect(await vfs.stat(bad.target)).toBeNull();
  expect(await left()).toEqual([]);
});

describe("only the very empty file that was made is exchanged or removed", () => {
  test("not one the user wrote into meanwhile", async () => {
    const { target, begin, piece, end } = sender("report");
    await begin({ size: 3 });
    await vfs.write(target, { type: "file", body: "mine" });
    await piece(0, bytesOf(3));
    expect(await code(end(3))).toBe("EEXIST");
    expect(await vfs.readText(target)).toBe("mine");
    expect(await left()).toEqual([]);
  });

  test("nor one that says nothing of its size", async () => {
    const { target, begin, piece, end } = sender("report");
    const { stat } = vfs;
    await begin({ size: 3 });
    files.stat = async (path) => {
      const entry = await stat(path);
      if (path !== target || !entry) return entry;
      const { size: _size, ...rest } = entry;
      return rest;
    };
    await piece(0, bytesOf(3));
    expect(await code(end(3))).toBe("EEXIST");
    expect(await vfs.stat(target)).not.toBeNull();
  });

  test("nor another empty file that took its name", async () => {
    const { target, begin, drop } = sender("report");
    await begin({ size: 3 });
    await vfs.remove(target);
    await vfs.write(target, { type: "file", body: "", size: 0 });
    const { id } = (await vfs.stat(target)) ?? {};
    expect(await code(drop())).toBe("ECANCELED");
    expect(await vfs.stat(target)).toMatchObject({ id });
  });

  test("one written into while it is moved aside is put back", async () => {
    const { target, begin, piece, end } = sender("report");
    await begin({ size: 3 });
    await piece(0, bytesOf(3));
    const { renameById } = vfs;
    files.renameById = async (id, to) => {
      if (to.name.endsWith(".aside")) await vfs.write(target, { type: "file", body: "mine" });
      return renameById(id, to);
    };
    expect(await code(end(3))).toBe("EEXIST");
    expect(await vfs.readText(target)).toBe("mine");
    expect(await left()).toEqual([]);
  });

  test("a file that takes the name in the last moment stays", async () => {
    const { target, begin, piece, end } = sender("report");
    await begin({ size: 3 });
    await piece(0, bytesOf(3));
    const { remove } = vfs;
    files.remove = async (path) => {
      await remove(path);
      if (path.endsWith(".aside")) await vfs.write(target, { type: "file", body: "mine" });
    };
    expect(await code(end(3))).toBe("EEXIST");
    expect(await vfs.readText(target)).toBe("mine");
  });

  test("a neighbor fills the empty file it made, for a while, and nobody else does", async () => {
    const empty = async (name: string) => {
      await arrivals.makeEmpty("bob", `${shared}/${name}`, { type: "file" });
    };
    await empty("a");
    expect(await code(sender("a", { who: "eve", peer: "eve-1" }).begin({ size: 1 }))).toBe(
      "EEXIST",
    );
    const a = sender("a", { n: 2 });
    await a.begin({ size: 1 });
    await a.piece(0, Uint8Array.of(9));
    await a.end(1);
    expect(await contentOf(a.target)).toEqual(Uint8Array.of(9));
    // Filled once: it is a file like any other now.
    expect(await code(sender("a", { n: 3 }).begin({ size: 1 }))).toBe("EEXIST");
    await empty("b");
    clock += 11 * 60_000;
    expect(await code(sender("b", { n: 4 }).begin({ size: 1 }))).toBe("EEXIST");
    await empty("c");
    await vfs.patch(`${shared}/c`, { body: "mine" });
    expect(await code(sender("c", { n: 5 }).begin({ size: 1 }))).toBe("EEXIST");
    expect(await code(arrivals.makeEmpty("bob", `${shared}/c`, { type: "file" }))).toBe("EEXIST");
    expect(await vfs.readText(`${shared}/c`)).toBe("mine");
  });
});

describe("a crash", () => {
  test("what was left aside with something in it is put back, beside what is there", async () => {
    for (const name of ["a", "b"]) {
      const { target, begin, piece, end } = sender(name, { n: name === "a" ? 1 : 2 });
      await begin({ size: 3 });
      await piece(0, bytesOf(3));
      const { renameById } = vfs;
      files.renameById = async (id, to) => {
        if (to.name.endsWith(".aside"))
          await vfs.write(target, { type: "file", body: `mine ${name}` });
        else if (to.name === name) return new Promise(() => {}); // it ends here
        return renameById(id, to);
      };
      void end(3);
      for (let turn = 0; turn < 200 && (await vfs.stat(target)); turn++) await Bun.sleep(5);
      expect(await vfs.stat(target)).toBeNull();
    }
    await vfs.write(`${shared}/b`, { type: "file", body: "another" });
    await new Arrivals({ ...vfs }, () => KEPT, nobody).restore();
    expect(await vfs.readText(`${shared}/a`)).toBe("mine a");
    expect(await vfs.readText(`${shared}/b`)).toBe("another");
    expect(await vfs.readText(`${shared}/b 2`)).toBe("mine b");
    expect(await left()).toEqual([]);
  });

  test("an unfinished file and its empty one are gone at the next start", async () => {
    const one = sender("a");
    await one.begin({ size: 3 });
    await one.piece(0, bytesOf(2));
    const other = sender("b", { n: 2 });
    await other.begin({ size: 3 });
    await vfs.write(other.target, { type: "file", body: "mine" });
    await new Arrivals({ ...vfs }, () => KEPT, nobody).restore();
    expect(await vfs.stat(one.target)).toBeNull();
    expect(await vfs.readText(other.target)).toBe("mine");
    expect(await left()).toEqual([]);
  });
});

describe("the size", () => {
  test("has to be said, or that the file grows", async () => {
    expect(await code(sender("a").begin({}))).toBe("EINVAL");
    expect(await code(sender("a").begin({ size: -1 }))).toBe("EINVAL");
    expect(await code(sender("a").begin({ size: 3, grows: true }))).toBe("EINVAL");
    expect(await code(sender("a").begin({ size: MAX_FILE_BYTES + 1 }))).toBe("EFBIG");
    expect(await vfs.list(shared)).toEqual([]);
  });

  test("a piece past it is refused, and the file with it", async () => {
    const { target, begin, piece } = sender("a");
    await begin({ size: 3 });
    expect(await code(piece(0, bytesOf(4)))).toBe("EFBIG");
    expect(await code(piece(0, bytesOf(3)))).toBe("ESTALE");
    expect(await vfs.stat(target)).toBeNull();
    expect(await left()).toEqual([]);
  });

  test("the total has to be it at the end", async () => {
    const short = sender("a");
    await short.begin({ size: 3 });
    await short.piece(0, bytesOf(2));
    expect(await code(short.end(2))).toBe("EIO");
    const grown = sender("b", { n: 2 });
    await grown.begin({ grows: true });
    await grown.piece(0, bytesOf(2));
    expect(await code(grown.piece(2, bytesOf(0), { end: true, size: 3 }))).toBe("EIO");
    expect(await vfs.list(shared)).toEqual([]);
    const whole = sender("c", { n: 3 });
    await whole.begin({ grows: true });
    await whole.piece(0, bytesOf(2));
    expect(await whole.end(2)).toEqual({ size: 2 });
  });

  test("room is looked for with everything that is announced", async () => {
    await sender("a").begin({ size: 200 * MB });
    await sender("b", { n: 2 }).begin({ size: 100 * MB });
    await sender("c", { n: 3 }).begin({ grows: true });
    expect(asked).toEqual([200 * MB, 300 * MB, 332 * MB]);
    full = true;
    expect(await code(sender("d", { n: 4 }).begin({ size: 1 }))).toBe("ENOSPC");
    expect(await vfs.stat(`${shared}/d`)).toBeNull();
  });
});

test("one growing file finds a full disk when it grows past its room", async () => {
  const { target, begin, piece } = sender("a");
  let size = 0;
  let flushes = 0;
  // Its bytes do not matter here, and storing them takes a while.
  files.openWrite = async (path, opts) => ({
    ...(await vfs.openWrite(path, opts)),
    get size() {
      return size;
    },
    write(data) {
      size += (data as Uint8Array).length;
      return Promise.resolve();
    },
    flush() {
      flushes++;
      return Promise.resolve();
    },
  });
  await begin({ grows: true });
  expect(asked).toEqual([32 * MB]);
  full = true;
  const part = new Uint8Array(MAX_PART_BYTES);
  let at = 0;
  let why = "";
  for (; at < 40 * MB && !why; at += part.length) why = await code(piece(at, part));
  expect([why, at - part.length, flushes]).toEqual(["ENOSPC", 32 * MB, 1]);
  expect(await vfs.stat(target)).toBeNull();
  expect(await left()).toEqual([]);
});

describe("a place, a name and room are taken before anything is waited for", () => {
  test("four of one neighbor, sixteen of all", async () => {
    const all = await Promise.all(
      Array.from({ length: 6 }, (_, n) => code(sender(`a${String(n)}`, { n }).begin({ size: 1 }))),
    );
    expect(all).toEqual(["", "", "", "", "EBUSY", "EBUSY"]);
    const others = await Promise.all(
      Array.from({ length: 14 }, (_, n) =>
        code(sender(`b${String(n)}`, { n, who: `peer ${String(n)}` }).begin({ size: 1 })),
      ),
    );
    expect(others.filter((one) => one === "EBUSY")).toHaveLength(2);
  });

  test("twelve of those who are not known, so that others find a place", async () => {
    const share = { kept: () => Promise.resolve(), free() {} };
    arrivals = new Arrivals(
      files,
      () => KEPT,
      { take: () => Promise.resolve(share) },
      () => clock,
    );
    const send = (who: string, n: number, isKnown: boolean) =>
      code(
        arrivals.take(
          who,
          who,
          `${shared}/${who}${String(n)}`,
          { id: idOf(n), at: 0, bytes: "", type: "file", size: 1 },
          () => Promise.resolve(isKnown),
        ),
      );
    const strange: string[] = [];
    for (let n = 0; n < 14; n++) strange.push(await send(`peer ${String(n >> 2)}`, n, false));
    expect(strange.filter((one) => one === "EBUSY")).toHaveLength(2);
    expect(strange.slice(0, 12).join("")).toBe("");
    expect(await send("bob", 20, true)).toBe("");
  });

  test("one name for one of them; given back when it does not begin", async () => {
    const both = await Promise.all([
      code(sender("a").begin({ size: 1 })),
      code(sender("a", { n: 2, who: "eve" }).begin({ size: 1 })),
    ]);
    expect(both).toEqual(["", "EEXIST"]);
    const refuse = () => Promise.reject(Object.assign(new Error("no"), { code: "EROFS" }));
    for (let n = 10; n < 20; n++)
      expect(
        await code(
          arrivals.take(
            "bob",
            "bob-1",
            `${shared}/b`,
            { id: idOf(n), at: 0, bytes: "", type: "file", size: 1 },
            refuse,
          ),
        ),
      ).toBe("EROFS");
  });

  test("the empty file is never made over one that comes to be there", async () => {
    const { openWrite } = vfs;
    const { target, begin } = sender("a");
    files.openWrite = async (path, opts) => {
      await vfs.write(target, { type: "file", body: "mine" });
      return openWrite(path, opts);
    };
    expect(await code(begin({ size: 1 }))).toBe("EEXIST");
    expect(await vfs.readText(target)).toBe("mine");
    expect(await left()).toEqual([]);
  });
});

test("nothing is left of what a neighbor that leaves was sending", async () => {
  const { target, begin, piece } = sender("a");
  await begin({ size: 3 });
  arrivals.forget("somebody else");
  await piece(0, bytesOf(1));
  arrivals.forget("bob-1");
  for (let turn = 0; turn < 200 && (await left()).length; turn++) await Bun.sleep(5);
  expect(await vfs.stat(target)).toBeNull();
  expect(await left()).toEqual([]);
  expect(await code(piece(1, bytesOf(1)))).toBe("ESTALE");
  // One that is only beginning, too.
  const late = sender("b", { n: 2 });
  const beginning = code(late.begin({ size: 3 }));
  arrivals.clear();
  expect(await beginning).toBe("ESTALE");
  expect(await vfs.stat(late.target)).toBeNull();
});
