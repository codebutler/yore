import { describe, expect, test } from "bun:test";
import { diskBlob, diskOf } from "../../sdk/std/testing/disk-blob.ts";
import { decodeFInfo, encodeFInfo } from "../../sdk/system/files/mac.ts";
import { keptFiles } from "../../sdk/system/emulated/internal/kept.ts";
import { MemoryVolume } from "../../vendor/champagne/volume-host.mjs";
import { createYoreVolume, errno, errnoOf, isChanged, type VolumeFiles } from "./yore-volume.ts";

// A small YoreFS, as the real one behaves for the volume: records by UUID,
// each with a parent and a name; `write` replaces a record (keeping the id of
// one already at the path); `patchById` merges at the top level, and a patch
// with new text drops blob parts and size (user-fs-core's `patched`); every
// write stamps modifiedAt; stat returns the record's `blob`/`body`; `list`
// leaves hidden entries out unless asked. Writable: /Home; the Trash is the
// user's own read-only folder.
function fakeYore() {
  type Rec = { [key: string]: unknown; id: string; parentId: string | null; name: string };
  const recs = new Map<string, Rec>();
  let clock = 1_000;
  let seq = 0;
  const calls: string[] = [];
  let failPatch: string | null = null;
  let isFull = false;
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
    list: (path, options) => {
      const r = resolve(path);
      if (!r) return Promise.reject(new Error("ENOENT: " + path));
      return Promise.resolve(
        [...recs.values()]
          .filter((c) => c.parentId === r.id && (options.hidden || c.hidden !== true))
          .map(view),
      );
    },
    readBlob: (path) => {
      const r = resolve(path);
      return r ? Promise.resolve(blobOf(r)) : Promise.reject(new Error("ENOENT: " + path));
    },
    readText: async (path) => (await files.readBlob(path)).text(),
    write: (path, record) => {
      calls.push("write " + path);
      const { parent, name } = split(path);
      const p = resolve(parent);
      if (!p) return Promise.reject(new Error("ENOENT: parent"));
      const old = childOf(p.id, name);
      const r: Rec = { ...record, id: old?.id ?? newId(), parentId: p.id, name, modifiedAt: now() };
      recs.set(r.id, r);
      return Promise.resolve(view(r));
    },
    patchById: (id, partial, opts) => {
      calls.push("patch " + (pathOf(id) ?? id));
      if (isFull) return Promise.reject(Object.assign(new Error("full"), { code: "ENOSPC" }));
      if (failPatch !== null && pathOf(id) === failPatch) {
        failPatch = null;
        return Promise.reject(Object.assign(new Error("storage full"), { code: "ENOSPC" }));
      }
      const r = recs.get(id);
      if (!r) return Promise.reject(new Error("ENOENT"));
      if (opts?.base && opts.base.modifiedAt !== r.modifiedAt)
        return Promise.reject(Object.assign(new Error("changed"), { code: "ECHANGED" }));
      const p = partial as Record<string, unknown>;
      let next: Rec = { ...r, ...p, id, modifiedAt: now() };
      if (typeof p.body === "string" && !("blob" in p) && !("blobs" in p)) {
        const { blob: _b, blobs: _bs, size: _s, ...rest } = next;
        next = rest as Rec;
      }
      recs.set(id, next);
      return Promise.resolve(view(next));
    },
    mkdir: async (path) => (await files.stat(path)) ?? files.write(path, { type: "folder" }),
    remove: (path) => {
      const r = resolve(path);
      const drop = (id: string) => {
        for (const c of recs.values()) if (c.parentId === id) drop(c.id);
        recs.delete(id);
      };
      if (r) drop(r.id);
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
    openWrite: (path) => Promise.reject(new Error(`not opened: ${path}`)),
    pathFor: (id) => Promise.resolve(recs.has(id) ? pathOf(id) : null),
    isWritablePath: (path) => path === "/Home" || path.startsWith("/Home/"),
    isUserReadOnly: (path) => path === "/Home/Trash" || path.startsWith("/Home/Trash/"),
  };
  return {
    files,
    recs,
    resolve,
    calls,
    clock: () => clock,
    failNextPatch: (path: string) => {
      failPatch = path;
    },
    fill: (full: boolean) => {
      isFull = full;
    },
  };
}

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array) => new TextDecoder().decode(b);
const LIB = "/Home/Library/champagne";
const text = (path: string, body: string) => ({ type: "txt", body, path });

async function setup() {
  const y = fakeYore();
  for (const dir of ["/Home", "/Home/Library", LIB, "/Home/Documents", "/Home/Trash", "/System"])
    await y.files.mkdir(dir);
  await y.files.write("/Home/Documents/note.txt", text("note.txt", "Hello\n"));
  return { ...y, volume: createYoreVolume(y.files, LIB, { now: y.clock, saveDelayMs: 0 }) };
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

  test("a text record's size is its text's, not a stored size an editor left stale", async () => {
    const { files, volume, resolve } = await setup();
    const id = resolve("/Home/Documents/note.txt")?.id ?? "";
    await files.patchById(id, { body: "hello", size: 5 });
    // Yore's Text saves only `body`.
    await files.patchById(id, { body: "twenty-three bytes long" });
    const rec = resolve("/Home/Documents/note.txt");
    if (rec) rec.size = 5; // as a store that kept the old field would
    expect((await volume.stat("/Home/Documents/note.txt")).size).toBe(23);
    await files.patchById(id, { body: "caf\u00e9" });
    expect((await volume.stat("/Home/Documents/note.txt")).size).toBe(5);
  });

  test("a text file the guest makes is text, so a Yore editor's save of it lands", async () => {
    const { files, volume, resolve } = await setup();
    await volume.create("/Home/Documents/new.txt", 0o644);
    await volume.write("/Home/Documents/new.txt", 0, enc("from the Mac"));
    await volume.flush();
    const id = resolve("/Home/Documents/new.txt")?.id ?? "";
    expect(resolve("/Home/Documents/new.txt")?.body).toBe("from the Mac");
    await files.patchById(id, { body: "edited in Text" });
    expect(dec(await volume.read("/Home/Documents/new.txt", 0, 100))).toBe("edited in Text");
    expect((await volume.stat("/Home/Documents/new.txt")).size).toBe(14);
    // Other kinds of file start as bytes.
    await volume.create("/Home/Documents/data.bin", 0o644);
    expect(resolve("/Home/Documents/data.bin")?.blob).toBeInstanceOf(Blob);
  });

  test("writes cost what they write: one patch for a burst, read back before it", async () => {
    const { volume, resolve, calls } = await setup();
    await volume.create("/Home/Documents/big.bin", 0o644);
    calls.length = 0;
    const chunk = new Uint8Array(1024).fill(7);
    for (let i = 0; i < 64; i++) await volume.write("/Home/Documents/big.bin", i * 1024, chunk);
    expect(calls.filter((c) => c.startsWith("patch"))).toEqual([]); // nothing stored yet
    expect((await volume.stat("/Home/Documents/big.bin")).size).toBe(65536);
    expect((await volume.read("/Home/Documents/big.bin", 65535, 10))[0]).toBe(7);
    await volume.write("/Home/Documents/big.bin", 4, enc("ABCD"));
    await volume.truncate("/Home/Documents/big.bin", 6);
    await volume.flush();
    expect(calls.filter((c) => c.startsWith("patch"))).toEqual(["patch /Home/Documents/big.bin"]);
    const blob = resolve("/Home/Documents/big.bin")?.blob;
    expect(blob instanceof Blob ? [...new Uint8Array(await blob.arrayBuffer())] : null).toEqual([
      7, 7, 7, 7, 65, 66,
    ]);
  });

  test("a write's time is the file's time, before and after it is stored", async () => {
    const { volume } = await setup();
    await volume.write("/Home/Documents/note.txt", 0, enc("J"));
    const during = (await volume.stat("/Home/Documents/note.txt")).mtimeNs;
    await volume.flush();
    expect((await volume.stat("/Home/Documents/note.txt")).mtimeNs).toBe(during);
  });

  test("the Mac's dot files are hidden from Yore, shown to the Mac, and count", async () => {
    const { files, volume, resolve } = await setup();
    await volume.mkdir("/Home/Documents/.TemporaryItems", 0o755);
    await volume.create("/Home/Documents/.DS_Store", 0o644);
    expect(resolve("/Home/Documents/.TemporaryItems")?.hidden).toBe(true);
    expect(resolve("/Home/Documents/.DS_Store")?.hidden).toBe(true);
    const yore = (await files.list("/Home/Documents", {})).map((e) => e.name);
    expect(yore).toEqual(["note.txt"]);
    const mac = (await volume.list("/Home/Documents")).map((e) => e.name).sort();
    expect(mac).toEqual([".DS_Store", ".TemporaryItems", "note.txt"]);
    // A folder holding only a dot file is not empty.
    await volume.mkdir("/Home/Documents/d", 0o755);
    await volume.create("/Home/Documents/d/.hidden", 0o644);
    expect(await rejects(volume.rmdir("/Home/Documents/d"))).toBe(errno.ENOTEMPTY);
    expect(await rejects(volume.create("/Home/Documents/d/.hidden", 0o644))).toBe(errno.EEXIST);
    // Yore's own hidden entries stay hidden from the Mac.
    await files.write("/Home/Documents/secret", {
      type: "file",
      blob: new Blob(["x"]),
      hidden: true,
    });
    expect((await volume.list("/Home/Documents")).map((e) => e.name)).not.toContain("secret");
  });

  test("a rename hides or shows a file by its new name", async () => {
    const { volume, resolve } = await setup();
    await volume.create("/Home/Documents/.tmpA1B2", 0o644);
    await volume.rename("/Home/Documents/.tmpA1B2", "/Home/Documents/Report.txt");
    expect(resolve("/Home/Documents/Report.txt")?.hidden).toBe(false);
    await volume.rename("/Home/Documents/Report.txt", "/Home/Documents/.old");
    expect(resolve("/Home/Documents/.old")?.hidden).toBe(true);
    // Over a file: the file there takes the new name's visibility too.
    await volume.create("/Home/Documents/.tmpC3", 0o644);
    await volume.rename("/Home/Documents/.tmpC3", "/Home/Documents/note.txt");
    expect(resolve("/Home/Documents/note.txt")?.hidden).toBe(false);
  });

  test("a file that gets a text file's name is text, unless its bytes are not", async () => {
    const { volume, resolve } = await setup();
    await volume.create("/Home/Documents/.a.sb", 0o644);
    await volume.write("/Home/Documents/.a.sb", 0, enc("Bye\n"));
    await volume.rename("/Home/Documents/.a.sb", "/Home/Documents/a.txt");
    expect(resolve("/Home/Documents/a.txt")).toMatchObject({ type: "txt", body: "Bye\n" });
    expect(resolve("/Home/Documents/a.txt")?.blob).toBeUndefined();

    await volume.create("/Home/Documents/.b.sb", 0o644);
    await volume.write("/Home/Documents/.b.sb", 0, new Uint8Array([0xff, 0xfe, 0x41]));
    await volume.rename("/Home/Documents/.b.sb", "/Home/Documents/b.txt");
    expect(resolve("/Home/Documents/b.txt")).toMatchObject({ type: "file", hidden: false });
    expect([...(await volume.read("/Home/Documents/b.txt", 0, 9))]).toEqual([0xff, 0xfe, 0x41]);
  });

  test("a text comes back byte for byte, whatever it begins with", async () => {
    const { volume, resolve } = await setup();
    const yaml = "data:\n  a: 1, 2\n"; // YoreFS reads such a `body` as a data URL
    await volume.create("/Home/Documents/a.yaml", 0o644);
    await volume.write("/Home/Documents/a.yaml", 0, enc(yaml));
    await volume.create("/Home/Documents/b.sb", 0o644);
    await volume.write("/Home/Documents/b.sb", 0, enc(yaml));
    await volume.rename("/Home/Documents/b.sb", "/Home/Documents/b.yaml");
    for (const path of ["/Home/Documents/a.yaml", "/Home/Documents/b.yaml"]) {
      await volume.listxattr(path); // what was written is in YoreFS first
      expect(dec(await volume.read(path, 0, 99))).toBe(yaml);
      expect(resolve(path)?.body ?? "").toBe("");
      expect(resolve(path)?.blob).toBeInstanceOf(Blob);
    }

    const marked = new Uint8Array([0xef, 0xbb, 0xbf, 0x41]); // a byte order mark
    await volume.create("/Home/Documents/c.sb", 0o644);
    await volume.write("/Home/Documents/c.sb", 0, marked);
    await volume.rename("/Home/Documents/c.sb", "/Home/Documents/c.csv");
    expect(resolve("/Home/Documents/c.csv")?.type).toBe("txt");
    expect([...(await volume.read("/Home/Documents/c.csv", 0, 9))]).toEqual([...marked]);
  });

  test("a rename holds when the file cannot be made text, and a large file stays bytes", async () => {
    const { volume, resolve, failNextPatch } = await setup();
    await volume.create("/Home/Documents/a.sb", 0o644);
    await volume.write("/Home/Documents/a.sb", 0, enc("Bye\n"));
    failNextPatch("/Home/Documents/a.txt");
    await volume.rename("/Home/Documents/a.sb", "/Home/Documents/a.txt");
    expect(resolve("/Home/Documents/a.txt")?.type).toBe("file");
    expect(dec(await volume.read("/Home/Documents/a.txt", 0, 9))).toBe("Bye\n");

    await volume.create("/Home/Documents/b.part", 0o644);
    await volume.write("/Home/Documents/b.part", 0, new Uint8Array(4 * 1024 * 1024 + 1).fill(0x41));
    await volume.rename("/Home/Documents/b.part", "/Home/Documents/b.csv");
    expect(resolve("/Home/Documents/b.csv")?.type).toBe("file");
    expect(resolve("/Home/Documents/b.csv")?.body).toBeUndefined();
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
    expect(resolve("/Home/Documents/note.txt")?.body).toBe("Saved\n");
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
    const id = resolve("/Home/Documents/note.txt")?.id ?? "";
    await files.patchById(id, { body: "edited" });
    const late = resolve("/Home/Documents/note.txt");
    if (late) late.modifiedAt = Number(late.modifiedAt) + 60_000;
    const stat = await volume.stat("/Home/Documents/note.txt");
    expect(stat.mtimeNs).toBe(BigInt(Number(late?.modifiedAt)) * 1_000_000n);
  });

  test("exchange swaps contents; each file keeps its id; a failure puts the first back", async () => {
    const { files, volume, resolve, failNextPatch } = await setup();
    await files.write("/Home/Documents/b.txt", text("b.txt", "B"));
    const a = (await volume.stat("/Home/Documents/note.txt")).id;
    const b = (await volume.stat("/Home/Documents/b.txt")).id;
    await volume.exchange("/Home/Documents/note.txt", "/Home/Documents/b.txt");
    expect(dec(await volume.read("/Home/Documents/note.txt", 0, 10))).toBe("B");
    expect(dec(await volume.read("/Home/Documents/b.txt", 0, 10))).toBe("Hello\n");
    expect((await volume.stat("/Home/Documents/note.txt")).id).toBe(a);
    expect((await volume.stat("/Home/Documents/b.txt")).id).toBe(b);
    failNextPatch("/Home/Documents/b.txt");
    expect(
      await rejects(volume.exchange("/Home/Documents/note.txt", "/Home/Documents/b.txt")),
    ).toBe(errno.ENOSPC);
    expect(resolve("/Home/Documents/note.txt")?.body).toBe("B");
    expect(resolve("/Home/Documents/b.txt")?.body).toBe("Hello\n");
  });

  test("a file's FinderInfo sets its type and creator, and comes back whole", async () => {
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

  test("a folder's FinderInfo is a FolderInfo: kept as given, no type or creator", async () => {
    const { volume, resolve } = await setup();
    const info = new Uint8Array(32);
    info.set([0, 10, 0, 20, 1, 44, 1, 144]); // a window rectangle, not a type
    await volume.setxattr("/Home/Documents", "com.apple.FinderInfo", info);
    const rec = resolve("/Home/Documents");
    expect(rec?.macType).toBeUndefined();
    expect(await volume.getxattr("/Home/Documents", "com.apple.FinderInfo")).toEqual(info);
    expect(await volume.listxattr("/Home/Documents")).toEqual(["com.apple.FinderInfo"]);
  });

  test("only what YoreFS lets a program change is writable; the Trash is locked", async () => {
    const { files, volume } = await setup();
    expect(await rejects(volume.create("/System/x", 0o644))).toBe(errno.EROFS);
    expect(await rejects(volume.mkdir("/x", 0o755))).toBe(errno.EROFS);
    expect(await rejects(volume.open("/System", true))).toBe(errno.EISDIR);
    expect((await volume.stat("/System")).mode).toBe(0o40555);
    expect((await volume.stat("/Home/Documents/note.txt")).mode).toBe(0o100644);
    await files.write("/Home/Trash/old.txt", text("old.txt", "gone"));
    expect((await volume.stat("/Home/Trash/old.txt")).mode).toBe(0o100444);
    expect(await rejects(volume.write("/Home/Trash/old.txt", 0, enc("x")))).toBe(errno.EACCES);
    expect(await rejects(volume.create("/Home/Trash/new.txt", 0o644))).toBe(errno.EACCES);
    expect(await rejects(volume.remove("/Home/Trash/old.txt"))).toBe(errno.EACCES);
  });

  test("the errors a file system gives", async () => {
    const { volume } = await setup();
    expect(await rejects(volume.stat("/Home/nope"))).toBe(errno.ENOENT);
    expect(await rejects(volume.create("/Home/Documents/note.txt", 0o644))).toBe(errno.EEXIST);
    expect(await rejects(volume.rmdir("/Home/Documents"))).toBe(errno.ENOTEMPTY);
    expect(await rejects(volume.remove("/Home/Documents"))).toBe(errno.EPERM);
    expect(await rejects(volume.rmdir("/"))).toBe(errno.EPERM);
    expect(await rejects(volume.list("/Home/Documents/note.txt"))).toBe(errno.ENOTDIR);
    expect(await rejects(volume.create("/Home/nope/x", 0o644))).toBe(errno.ENOENT);
  });

  test("YoreFS's own errors reach the guest as their errnos", () => {
    expect(errnoOf(new Error("EXDEV: across volumes"))).toBe(errno.EXDEV);
    expect(errnoOf(Object.assign(new Error("nope"), { code: "EEXIST" }))).toBe(errno.EEXIST);
    expect(errnoOf(new Error("ENOTEMPTY: /a"))).toBe(errno.ENOTEMPTY);
    expect(errnoOf(new Error("something else"))).toBe(errno.EIO);
  });

  test("names match whether composed or decomposed, both ways", async () => {
    const { files, volume } = await setup();
    const nfc = "Caf\u00e9.txt";
    const nfd = "Cafe\u0301.txt";
    await files.write("/Home/Documents/" + nfc, text(nfc, "x"));
    expect((await volume.stat("/Home/Documents/" + nfd)).size).toBe(1);
    // A Yore file whose name is decomposed: listed as stored, and found by it.
    await files.write("/Home/Documents/" + "Re\u0301sume\u0301.txt", text("r", "yy"));
    const listed = (await volume.list("/Home/Documents")).map((e) => e.name);
    expect(listed).toContain("Re\u0301sume\u0301.txt");
    expect((await volume.stat("/Home/Documents/R\u00e9sum\u00e9.txt")).size).toBe(2);
    expect((await volume.stat("/Home/Documents/Re\u0301sume\u0301.txt")).size).toBe(2);
    // A new file from the guest gets a composed name.
    await volume.create("/Home/Documents/Na\u0308ive.txt", 0o644);
    expect(await files.stat("/Home/Documents/N\u00e4ive.txt")).not.toBeNull();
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

  test("a deleted document goes to the Trash; made again, it is the same document", async () => {
    const { files, clock, resolve } = await setup();
    const kept = keptFiles(files, {
      folder: () => "/Home/Trash",
      put: async (path) => {
        const at = "/Home/Trash/" + path.slice(path.lastIndexOf("/") + 1);
        await files.move(path, at);
        return at;
      },
      restore: async (at) => {
        const path = "/Home/Documents/" + at.slice(at.lastIndexOf("/") + 1);
        await files.move(at, path);
        return path;
      },
      keepVersion: () => Promise.resolve(true),
    });
    const volume = createYoreVolume(kept, LIB, { now: clock, saveDelayMs: 0 });
    const note = "/Home/Documents/note.txt";
    const id = (await volume.stat(note)).id;
    await volume.remove(note);
    expect(resolve("/Home/Trash/note.txt")?.body).toBe("Hello\n");
    await volume.create("/Home/Documents/.note.sb", 0o644);
    await volume.write("/Home/Documents/.note.sb", 0, enc("Bye\n"));
    await volume.rename("/Home/Documents/.note.sb", note);
    expect((await volume.stat(note)).id).toBe(id);
    expect(resolve(note)).toMatchObject({ body: "Bye\n", hidden: false });
    expect(resolve("/Home/Trash/note.txt")).toBeUndefined();
  });

  test("numbers whose files are gone are let go", async () => {
    const y = fakeYore();
    for (const dir of ["/Home", "/Home/Library", LIB, "/Home/Documents"]) await y.files.mkdir(dir);
    await y.files.write("/Home/Documents/kept.txt", text("kept.txt", "k"));
    const kept = y.resolve("/Home/Documents/kept.txt")?.id ?? "";
    await y.files.write(LIB + "/volume-ids.json", {
      type: "txt",
      body: JSON.stringify({ version: 1, next: 42, ids: { "i:ghost": 40, ["i:" + kept]: 41 } }),
    });
    const volume = createYoreVolume(y.files, LIB, { now: y.clock, saveDelayMs: 0 });
    expect((await volume.stat("/Home/Documents/kept.txt")).id).toBe(41);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(await rejects(volume.pathOf(40n))).toBe(errno.ENOENT);
    await volume.flush();
    const saved = String(y.resolve(LIB + "/volume-ids.json")?.body);
    expect(saved).not.toContain("ghost");
    expect(saved).toContain('"next":42');
  });

  test("what cannot be saved is kept, told once, and saved when there is room", async () => {
    const y = await setup();
    const told: string[] = [];
    const volume = createYoreVolume(y.files, LIB, {
      now: y.clock,
      saveDelayMs: 0,
      retryMs: 5,
      onUnsaved: (path, error) => told.push(`${path} ${String(errnoOf(error))}`),
    });
    const note = "/Home/Documents/note.txt";
    y.fill(true);
    await volume.write(note, 0, enc("Jello"));
    await volume.flush().catch(() => {});
    // The program hears it at its next write, and reads what it wrote.
    expect(await rejects(volume.write(note, 5, enc("!")))).toBe(errno.ENOSPC);
    expect(dec(await volume.read(note, 0, 100))).toBe("Jello\n");
    expect(await rejects(volume.rename(note, "/Home/Documents/other.txt"))).toBe(errno.ENOSPC);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(told).toEqual([`${note} ${String(errno.ENOSPC)}`]);
    expect(y.resolve(note)?.body).toBe("Hello\n");
    y.fill(false);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(y.resolve(note)?.body).toBe("Jello\n");
    await volume.write(note, 0, enc("C"));
    await volume.flush();
    expect(y.resolve(note)?.body).toBe("Cello\n");
  });

  test("a program's fsync saves the file, and hears when that fails", async () => {
    const y = await setup();
    const note = "/Home/Documents/note.txt";
    await y.volume.write(note, 0, enc("Jello"));
    expect(y.resolve(note)?.body).toBe("Hello\n");
    await y.volume.sync(note);
    expect(y.resolve(note)?.body).toBe("Jello\n");
    y.calls.length = 0;
    await y.volume.sync(note);
    expect(y.calls.filter((call) => call.startsWith("patch"))).toEqual([]);
    y.fill(true);
    await y.volume.write(note, 0, enc("C"));
    expect(await rejects(y.volume.sync(note))).toBe(errno.ENOSPC);
    y.fill(false);
    await y.volume.sync(note);
    expect(y.resolve(note)?.body).toBe("Cello\n");
    expect(await rejects(y.volume.sync("/Home/Documents/none.txt"))).toBe(errno.ENOENT);
  });

  test("a late save never goes over what another program saved meanwhile", async () => {
    const y = await setup();
    const told: boolean[] = [];
    const volume = createYoreVolume(y.files, LIB, {
      now: y.clock,
      saveDelayMs: 0,
      retryMs: 5,
      onUnsaved: (_path, error) => told.push(isChanged(error)),
    });
    const note = "/Home/Documents/note.txt";
    y.fill(true);
    await volume.write(note, 0, enc("Jello"));
    await volume.flush().catch(() => {});
    y.fill(false);
    await y.files.write(note, text("note.txt", "newer"));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(y.resolve(note)?.body).toBe("newer");
    expect(volume.unsaved()).toEqual([note]);
    expect(told).toEqual([false, true]); // it can no longer be saved by making room
    volume.dropUnsaved();
    await volume.flush();
    expect(volume.unsaved()).toEqual([]);
    expect(y.resolve(note)?.body).toBe("newer");
  });

  test("bytes that are there from a try that failed after them are saved", async () => {
    const y = await setup();
    const note = "/Home/Documents/note.txt";
    await y.volume.write(note, 0, enc("Jello"));
    y.failNextPatch(note);
    await y.volume.flush().catch(() => {});
    await y.files.write(note, text("note.txt", "Jello\n"));
    await y.volume.flush();
    expect(y.volume.unsaved()).toEqual([]);
  });

  test("one file that cannot be saved holds up neither the others nor making room", async () => {
    const { files, volume, resolve, failNextPatch } = await setup();
    await files.write("/Home/Documents/b.txt", text("b.txt", "b"));
    await files.write("/Home/Documents/c.txt", text("c.txt", "c"));
    const note = "/Home/Documents/note.txt";
    await volume.write(note, 0, enc("J"));
    await volume.write("/Home/Documents/b.txt", 0, enc("B"));
    failNextPatch(note);
    await volume.flush().then(
      () => {
        throw new Error("did not refuse");
      },
      () => {},
    );
    expect(resolve("/Home/Documents/b.txt")?.body).toBe("B");
    await volume.remove("/Home/Documents/c.txt");
    expect(resolve("/Home/Documents/c.txt")).toBeUndefined();
    await volume.flush();
    expect(resolve(note)?.body).toBe("Jello\n");
  });

  test("a file too large to be held in memory is written where it is", async () => {
    const y = await setup();
    const big = "/Home/Documents/big.img";
    await y.files.write(big, { type: "file", blob: new Blob(["0123456789"]) });
    const content = new Map([[big, "0123456789"]]);
    const disk = diskOf(content);
    const readBlob = y.files.readBlob.bind(y.files);
    y.files.openWrite = disk.openWrite;
    y.files.readBlob = (path) =>
      content.has(path) ? Promise.resolve(diskBlob(content.get(path) ?? "")) : readBlob(path);
    y.calls.length = 0;
    await y.volume.write(big, 2, enc("XY"));
    expect(content.get(big)).toBe("01XY456789"); // at once
    expect(dec(await y.volume.read(big, 1, 4))).toBe("1XY4");
    await y.volume.truncate(big, 12);
    await y.volume.truncate(big, 5);
    expect(content.get(big)).toBe("01XY4");
    // The guest hears of an error at the write that failed.
    disk.fail(Object.assign(new Error("full"), { code: "ENOSPC" }));
    expect(await rejects(y.volume.write(big, 0, enc("a")))).toBe(errno.ENOSPC);
    // So it does at its fsync, which may be asked for again.
    expect(await rejects(y.volume.sync(big))).toBe(errno.ENOSPC);
    disk.fail(null);
    const synced = () => disk.done.filter((what) => what === "sync").length;
    expect(synced()).toBe(0);
    await y.volume.sync(big);
    expect(synced()).toBe(1);
    await y.volume.sync(big); // nothing was written since
    expect(synced()).toBe(1);
    await y.volume.write(big, 0, enc("b"));
    await y.volume.flush();
    expect(disk.done.at(-1)).toBe("close");
    await y.volume.sync(big); // also once it is closed
    expect(disk.done.slice(-3)).toEqual(["open", "sync", "close"]);
    expect(y.calls.filter((call) => call.includes(big))).toEqual([]); // its content was never put together anew
  });

  test("a file that is gone takes what was written to it along", async () => {
    const { volume, recs, resolve } = await setup();
    const note = "/Home/Documents/note.txt";
    await volume.write(note, 0, enc("J"));
    recs.delete(resolve(note)?.id ?? "");
    await volume.flush().catch(() => {});
    await volume.flush(); // nothing is left to save
  });

  test("the volume knows the paths it just changed, so a watcher can skip them", async () => {
    const { volume } = await setup();
    await volume.create("/Home/Documents/mine.txt", 0o644);
    expect(volume.changedByGuest("/Home/Documents/mine.txt")).toBe(true);
    expect(volume.changedByGuest("/Home/Documents/note.txt")).toBe(false);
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
