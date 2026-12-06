import { describe, expect, test } from "bun:test";
import { decodeFInfo, encodeFInfo } from "../../sdk/system/files/mac.ts";
import { MemoryVolume } from "../../vendor/champagne/volume-host.mjs";
import { createYoreVolume, errno, type VolumeFiles } from "./yore-volume.ts";

// A small YoreFS: records by UUID, each with a parent and a name; `write`
// replaces a record (keeping the id of one already at the path), `patchById`
// merges at the top level, every write stamps modifiedAt. Writable: /Home.
function fakeYore() {
  type Rec = { [key: string]: unknown; id: string; parentId: string | null; name: string };
  const recs = new Map<string, Rec>();
  let clock = 1_000;
  let seq = 0;
  const now = () => (clock += 10);
  const newId = () => `uuid-${String(++seq)}`;
  recs.set("root", { id: "root", parentId: null, name: "", type: "folder", modifiedAt: now() });
  const childOf = (parent: string, name: string) =>
    [...recs.values()].find((r) => r.parentId === parent && r.name === name);
  const resolve = (path: string): Rec | undefined => {
    let at = recs.get("root");
    for (const part of path.split("/").filter(Boolean)) {
      if (!at) return undefined;
      at = childOf(at.id, part);
    }
    return at;
  };
  const pathOf = (id: string): string | null => {
    const parts: string[] = [];
    let at = recs.get(id);
    while (at && at.parentId) {
      parts.unshift(at.name);
      at = recs.get(at.parentId);
    }
    return at ? "/" + parts.join("/") : null;
  };
  const split = (path: string) => {
    const i = path.lastIndexOf("/");
    return { parent: i <= 0 ? "/" : path.slice(0, i), name: path.slice(i + 1) };
  };
  const view = (r: Rec) => ({ ...r, path: pathOf(r.id) });
  const blobOf = (r: Rec): Blob =>
    r.blob instanceof Blob ? r.blob : new Blob([typeof r.body === "string" ? r.body : ""]);
  const files: VolumeFiles = {
    stat: (path) => {
      const r = resolve(path);
      return Promise.resolve(r ? view(r) : null);
    },
    list: (path) => {
      const r = resolve(path);
      if (!r) return Promise.reject(new Error("ENOENT"));
      return Promise.resolve([...recs.values()].filter((c) => c.parentId === r.id).map(view));
    },
    readBlob: (path) => {
      const r = resolve(path);
      return r ? Promise.resolve(blobOf(r)) : Promise.reject(new Error("ENOENT"));
    },
    write: (path, record) => {
      const { parent, name } = split(path);
      const p = resolve(parent);
      if (!p) return Promise.reject(new Error("ENOENT: parent"));
      const old = childOf(p.id, name);
      const r: Rec = { ...record, id: old?.id ?? newId(), parentId: p.id, name, modifiedAt: now() };
      recs.set(r.id, r);
      return Promise.resolve(view(r));
    },
    patchById: (id, partial) => {
      const r = recs.get(id);
      if (!r) return Promise.reject(new Error("ENOENT"));
      const next: Rec = { ...r, ...partial, id, modifiedAt: now() };
      recs.set(id, next);
      return Promise.resolve(view(next));
    },
    mkdir: (path) => files.write(path, { type: "folder" }),
    remove: (path) => {
      const r = resolve(path);
      if (r) recs.delete(r.id);
      return Promise.resolve();
    },
    move: (from, to) => {
      const r = resolve(from);
      const { parent, name } = split(to);
      const p = resolve(parent);
      if (!r || !p) return Promise.reject(new Error("ENOENT"));
      recs.set(r.id, { ...r, parentId: p.id, name, modifiedAt: now() });
      return Promise.resolve();
    },
    pathFor: (id) => Promise.resolve(recs.has(id) ? pathOf(id) : null),
    isWritablePath: (path) => path === "/Home" || path.startsWith("/Home/"),
    readText: async (path) => (await files.readBlob(path)).text(),
    writeText: (path, text) => files.write(path, { type: "txt", body: text }),
  };
  return { files, recs, resolve, clock: () => clock };
}

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array) => new TextDecoder().decode(b);
const LIB = "/Home/Library/champagne";

async function setup() {
  const y = fakeYore();
  await y.files.mkdir("/Home");
  await y.files.mkdir("/Home/Library");
  await y.files.mkdir(LIB);
  await y.files.mkdir("/Home/Documents");
  await y.files.mkdir("/System");
  await y.files.writeText("/Home/Documents/note.txt", "Hello\n");
  return { ...y, volume: createYoreVolume(y.files, LIB, { now: y.clock }) };
}

async function rejects(p: Promise<unknown>): Promise<number> {
  try {
    await p;
  } catch (error) {
    return (error as { errno: number }).errno;
  }
  throw new Error("did not refuse");
}

describe("the Yore volume", () => {
  test("file ids are numbers from 16, the same in the next session", async () => {
    const { files, volume } = await setup();
    const a = await volume.stat("/Home/Documents/note.txt");
    expect(a.id).toBeGreaterThanOrEqual(16);
    expect(a.dir).toBe(false);
    expect(a.size).toBe(6);
    const docs = await volume.stat("/Home/Documents");
    expect(docs.dir).toBe(true);
    expect(docs.id).not.toBe(a.id);
    await volume.flush();
    const again = createYoreVolume(files, LIB);
    expect((await again.stat("/Home/Documents/note.txt")).id).toBe(a.id);
    expect((await again.stat("/Home/Documents")).id).toBe(docs.id);
  });

  test("a listing gives each entry's stat and leaves hidden ones out", async () => {
    const { files, volume } = await setup();
    await files.write("/Home/Documents/.secret", {
      type: "file",
      blob: new Blob(["x"]),
      hidden: true,
    });
    const names = (await volume.list("/Home/Documents")).map((e) => e.name);
    expect(names).toEqual(["note.txt"]);
  });

  test("dot files and folders the Mac makes are hidden from YoreFS listings", async () => {
    const { volume, resolve } = await setup();
    await volume.mkdir("/Home/Documents/.TemporaryItems", 0o755);
    await volume.create("/Home/Documents/.DS_Store", 0o644);
    expect(resolve("/Home/Documents/.TemporaryItems")?.hidden).toBe(true);
    expect(resolve("/Home/Documents/.DS_Store")?.hidden).toBe(true);
    expect((await volume.stat("/Home/Documents/.DS_Store")).size).toBe(0);
    await volume.create("/Home/Documents/visible.txt", 0o644);
    expect(resolve("/Home/Documents/visible.txt")?.hidden).toBeUndefined();
  });

  test("reads and range writes; a text record stays text", async () => {
    const { volume, resolve } = await setup();
    expect(dec(await volume.read("/Home/Documents/note.txt", 1, 3))).toBe("ell");
    await volume.write("/Home/Documents/note.txt", 6, enc("World\n"));
    expect(dec(await volume.read("/Home/Documents/note.txt", 0, 100))).toBe("Hello\nWorld\n");
    expect(resolve("/Home/Documents/note.txt")?.body).toBe("Hello\nWorld\n");
    await volume.truncate("/Home/Documents/note.txt", 5);
    expect(dec(await volume.read("/Home/Documents/note.txt", 0, 100))).toBe("Hello");
    // Bytes that are not UTF-8 go in a blob.
    await volume.write("/Home/Documents/note.txt", 0, new Uint8Array([0xff, 0xfe]));
    expect(resolve("/Home/Documents/note.txt")?.blob).toBeInstanceOf(Blob);
  });

  test("a safe save (copy, attributes, times, rename over) keeps the document's ids", async () => {
    const { volume, resolve } = await setup();
    const before = await volume.stat("/Home/Documents/note.txt");
    const uuid = resolve("/Home/Documents/note.txt")?.id;
    const tmp = "/Home/Documents/(A Document Being Saved By TextEdit)";
    await volume.mkdir(tmp, 0o777);
    await volume.create(tmp + "/note.txt", 0o644);
    await volume.write(tmp + "/note.txt", 0, enc("Saved\n"));
    await volume.setxattr(tmp + "/note.txt", "com.apple.TextEncoding", enc("macintosh;0"));
    await volume.setTimes(
      tmp + "/note.txt",
      1_500_000_000_000_000_000n,
      1_600_000_000_123_456_789n,
    );
    await volume.rename(tmp + "/note.txt", "/Home/Documents/note.txt");
    await volume.rmdir(tmp);

    const after = await volume.stat("/Home/Documents/note.txt");
    expect(after.id).toBe(before.id);
    expect(resolve("/Home/Documents/note.txt")?.id).toBe(uuid);
    expect(dec(await volume.read("/Home/Documents/note.txt", 0, 100))).toBe("Saved\n");
    expect(dec(await volume.getxattr("/Home/Documents/note.txt", "com.apple.TextEncoding"))).toBe(
      "macintosh;0",
    );
    expect(after.mtimeNs).toBe(1_600_000_000_123_456_789n);
    expect((await volume.list("/Home/Documents")).map((e) => e.name)).toEqual(["note.txt"]);
  });

  test("times the guest set give way to a later change", async () => {
    const { files, volume, resolve } = await setup();
    await volume.setTimes("/Home/Documents/note.txt", 1n, 2_000_000n);
    expect((await volume.stat("/Home/Documents/note.txt")).mtimeNs).toBe(2_000_000n);
    // Much later, another program writes the file.
    const id = resolve("/Home/Documents/note.txt")?.id ?? "";
    const rec = resolve("/Home/Documents/note.txt");
    await files.patchById(id, { body: "edited", modifiedAt: 0 });
    const late = resolve("/Home/Documents/note.txt");
    if (rec && late) late.modifiedAt = Number(rec.modifiedAt) + 60_000;
    const stat = await volume.stat("/Home/Documents/note.txt");
    expect(stat.mtimeNs).toBe(BigInt(Number(late?.modifiedAt)) * 1_000_000n);
  });

  test("exchange swaps contents; each file keeps its id", async () => {
    const { files, volume } = await setup();
    await files.writeText("/Home/Documents/b.txt", "B");
    const a = (await volume.stat("/Home/Documents/note.txt")).id;
    const b = (await volume.stat("/Home/Documents/b.txt")).id;
    await volume.exchange("/Home/Documents/note.txt", "/Home/Documents/b.txt");
    expect(dec(await volume.read("/Home/Documents/note.txt", 0, 10))).toBe("B");
    expect(dec(await volume.read("/Home/Documents/b.txt", 0, 10))).toBe("Hello\n");
    expect((await volume.stat("/Home/Documents/note.txt")).id).toBe(a);
    expect((await volume.stat("/Home/Documents/b.txt")).id).toBe(b);
  });

  test("FinderInfo sets the record's type and creator, and comes back whole", async () => {
    const { volume, resolve } = await setup();
    const info = new Uint8Array(32);
    info.set(encodeFInfo({ macType: "TEXT", macCreator: "ttxt", finderFlags: 0x0100 }));
    info[12] = 0x40;
    await volume.setxattr("/Home/Documents/note.txt", "com.apple.FinderInfo", info);
    const rec = resolve("/Home/Documents/note.txt");
    expect([rec?.macType, rec?.macCreator, rec?.finderFlags]).toEqual(["TEXT", "ttxt", 0x0100]);
    const back = await volume.getxattr("/Home/Documents/note.txt", "com.apple.FinderInfo");
    expect(back).toEqual(info);
    expect(decodeFInfo(back)?.macType).toBe("TEXT");
    expect(await volume.listxattr("/Home/Documents/note.txt")).toEqual(["com.apple.FinderInfo"]);
    await volume.removexattr("/Home/Documents/note.txt", "com.apple.FinderInfo");
    expect(await volume.listxattr("/Home/Documents/note.txt")).toEqual([]);
    expect(await rejects(volume.getxattr("/Home/Documents/note.txt", "com.apple.FinderInfo"))).toBe(
      errno.ENOATTR,
    );
  });

  test("only what YoreFS lets a program change is writable", async () => {
    const { volume } = await setup();
    expect(await rejects(volume.create("/System/x", 0o644))).toBe(errno.EROFS);
    expect(await rejects(volume.mkdir("/x", 0o755))).toBe(errno.EROFS);
    expect(await rejects(volume.open("/System", true))).toBe(errno.EISDIR);
    expect((await volume.stat("/System")).mode).toBe(0o40555);
    expect((await volume.stat("/Home/Documents/note.txt")).mode).toBe(0o100644);
  });

  test("the errors a file system gives", async () => {
    const { volume } = await setup();
    expect(await rejects(volume.stat("/Home/nope"))).toBe(errno.ENOENT);
    expect(await rejects(volume.create("/Home/Documents/note.txt", 0o644))).toBe(errno.EEXIST);
    expect(await rejects(volume.rmdir("/Home/Documents"))).toBe(errno.ENOTEMPTY);
    expect(await rejects(volume.remove("/Home/Documents"))).toBe(errno.EPERM);
    expect(await rejects(volume.list("/Home/Documents/note.txt"))).toBe(errno.ENOTDIR);
    expect(await rejects(volume.create("/Home/nope/x", 0o644))).toBe(errno.ENOENT);
  });

  test("decomposed names from the guest find composed ones", async () => {
    const { files, volume } = await setup();
    await files.writeText("/Home/Documents/Café.txt", "x");
    const nfd = "/Home/Documents/Café.txt";
    expect((await volume.stat(nfd)).size).toBe(1);
  });

  test("an id finds its file after a move made outside the guest", async () => {
    const { files, volume } = await setup();
    const id = (await volume.stat("/Home/Documents/note.txt")).id;
    await files.move("/Home/Documents/note.txt", "/Home/note.txt");
    expect(await volume.pathOf(BigInt(id))).toBe("/Home/note.txt");
    expect(await rejects(volume.pathOf(99_999n))).toBe(errno.ENOENT);
  });

  test("a plain rename keeps the id; a removed file's id is not given again", async () => {
    const { volume } = await setup();
    const id = (await volume.stat("/Home/Documents/note.txt")).id;
    await volume.rename("/Home/Documents/note.txt", "/Home/Documents/renamed.txt");
    expect((await volume.stat("/Home/Documents/renamed.txt")).id).toBe(id);
    await volume.remove("/Home/Documents/renamed.txt");
    await volume.create("/Home/Documents/new.txt", 0o644);
    expect((await volume.stat("/Home/Documents/new.txt")).id).not.toBe(id);
  });
});

// The same calls against the fork's MemoryVolume (the reference for what a
// volume must do) and against this one: they must agree.
interface Contract {
  stat(path: string): Promise<{ id: number | bigint; size: number }>;
  list(path: string): Promise<{ name: string }[]>;
  read(path: string, offset: number, length: number): Promise<Uint8Array>;
  write(path: string, offset: number, data: Uint8Array): Promise<unknown>;
  create(path: string, mode: number): Promise<void>;
  mkdir(path: string, mode: number): Promise<void>;
  open(path: string, write: boolean): Promise<void>;
  remove(path: string): Promise<void>;
  rmdir(path: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  exchange(a: string, b: string): Promise<void>;
  getxattr(path: string, name: string): Promise<Uint8Array>;
  setxattr(path: string, name: string, data: Uint8Array): Promise<void>;
  listxattr(path: string): Promise<string[]>;
  removexattr(path: string, name: string): Promise<void>;
  pathOf(id: bigint): Promise<string>;
}

const contracts: [string, () => Promise<{ volume: Contract; base: string }>][] = [
  ["MemoryVolume", () => Promise.resolve({ volume: new MemoryVolume("Work"), base: "" })],
  ["the Yore volume", async () => ({ volume: (await setup()).volume, base: "/Home/Documents" })],
];

for (const [label, make] of contracts) {
  describe(`volume contract: ${label}`, () => {
    test("files are made, written and read; a name is taken once", async () => {
      const { volume, base } = await make();
      await volume.create(base + "/a", 0o644);
      await volume.write(base + "/a", 0, enc("abc"));
      expect((await volume.stat(base + "/a")).size).toBe(3);
      expect(dec(await volume.read(base + "/a", 1, 5))).toBe("bc");
      expect(await rejects(volume.create(base + "/a", 0o644))).toBe(errno.EEXIST);
      expect(await rejects(volume.stat(base + "/missing"))).toBe(errno.ENOENT);
    });

    test("a rename keeps the id; over a file, the file there keeps its own", async () => {
      const { volume, base } = await make();
      await volume.create(base + "/doc", 0o644);
      await volume.write(base + "/doc", 0, enc("old"));
      await volume.create(base + "/tmp", 0o644);
      await volume.write(base + "/tmp", 0, enc("new"));
      const doc = (await volume.stat(base + "/doc")).id;
      const tmp = (await volume.stat(base + "/tmp")).id;
      await volume.rename(base + "/tmp", base + "/doc");
      expect((await volume.stat(base + "/doc")).id).toBe(doc);
      expect(dec(await volume.read(base + "/doc", 0, 10))).toBe("new");
      expect(await rejects(volume.stat(base + "/tmp"))).toBe(errno.ENOENT);
      await volume.rename(base + "/doc", base + "/moved");
      expect((await volume.stat(base + "/moved")).id).toBe(doc);
      expect(await volume.pathOf(BigInt(doc))).toBe(base + "/moved");
      expect(doc).not.toBe(tmp);
    });

    test("exchange swaps contents and each file keeps its id", async () => {
      const { volume, base } = await make();
      for (const [n, text] of [
        ["x", "X"],
        ["y", "Y"],
      ] as const) {
        await volume.create(base + "/" + n, 0o644);
        await volume.write(base + "/" + n, 0, enc(text));
      }
      const x = (await volume.stat(base + "/x")).id;
      await volume.exchange(base + "/x", base + "/y");
      expect(dec(await volume.read(base + "/x", 0, 1))).toBe("Y");
      expect((await volume.stat(base + "/x")).id).toBe(x);
    });

    test("extended attributes are set, listed, read and removed", async () => {
      const { volume, base } = await make();
      await volume.create(base + "/f", 0o644);
      await volume.setxattr(base + "/f", "com.apple.TextEncoding", enc("utf-8;134217984"));
      expect(await volume.listxattr(base + "/f")).toEqual(["com.apple.TextEncoding"]);
      expect(dec(await volume.getxattr(base + "/f", "com.apple.TextEncoding"))).toBe(
        "utf-8;134217984",
      );
      await volume.removexattr(base + "/f", "com.apple.TextEncoding");
      expect(await volume.listxattr(base + "/f")).toEqual([]);
      expect(await rejects(volume.getxattr(base + "/f", "com.apple.TextEncoding"))).toBe(
        errno.ENOATTR,
      );
    });

    test("a folder with something in it is not removed", async () => {
      const { volume, base } = await make();
      await volume.mkdir(base + "/d", 0o755);
      await volume.create(base + "/d/f", 0o644);
      expect(await rejects(volume.rmdir(base + "/d"))).toBe(errno.ENOTEMPTY);
      expect(await rejects(volume.remove(base + "/d"))).toBe(errno.EPERM);
      expect(await rejects(volume.open(base + "/d", true))).toBe(errno.EISDIR);
      await volume.open(base + "/d/f", true);
      expect((await volume.list(base + "/d")).map((e) => e.name)).toEqual(["f"]);
    });
  });
}
