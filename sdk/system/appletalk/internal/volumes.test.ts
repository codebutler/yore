import { fixturePromise } from "../../../std/testing/promise.ts";
import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import type { MayServe } from "../../sharing/internal/where-it-leads.ts";
import { memoryVfs } from "./memory-vfs.fixture.ts";
import { fromMacName, macNamesFor, sameMacName, toMacName } from "./names.ts";
import { AFP, OP, RecordReader, RecordWriter, decodeRecord } from "./records.ts";
import {
  AFP2_MAX_BYTES,
  afpTime,
  childPath,
  MAX_FORK_BYTES,
  pathComponents,
  VolumeHost,
  volumeSpecs,
} from "./volumes.ts";

function setup(
  limits?: { fork?: number; buffered?: number; forks?: number },
  share: { live: boolean } = { live: true },
  files: { noHistory?: boolean } = {},
  mayServe?: MayServe,
) {
  const vfs = memoryVfs(
    {
      "/Home/Shared/Read Me.txt": "hello",
      "/Home/Shared/Café.txt": "nfd",
      "/Home/Shared/Folder/Inside.txt": "nested",
    },
    files,
  );
  vfs.records.set("/Home/Shared/Ghost.txt", {
    id: "ghost",
    name: "Ghost.txt",
    type: "file",
    size: 5,
    modifiedAt: 0,
    hidden: true,
    blob: new Blob(["ghost"]),
  });
  const volumes = volumeSpecs(["/Shared"], (p) => vfs.isWritablePath(p), "/Home");
  const warnings: string[] = [];
  const notices: string[] = [];
  const host = new VolumeHost({
    vfs,
    volumes,
    limits,
    isShared: () => share.live,
    mayServe,
    warn: (line) => warnings.push(line),
    tell: ({ text }) => notices.push(text),
    storeTimes: { quietMs: 100, latestMs: 300, retryMs: 50 },
  });
  let id = 1;
  async function call(op: number, fill: (w: RecordWriter) => RecordWriter = (w) => w) {
    const reply = decodeRecord(
      await host.handle({ id: id++, op, status: 0, payload: fill(new RecordWriter()).done() }),
    );
    return { status: reply.status, r: new RecordReader(reply.payload) };
  }
  const vol = (w: RecordWriter) => w.u16(1);
  const create = (name: string, dir = 2) =>
    call(OP.volumeCreateFile, (w) => vol(w).u32(dir).str(name));
  const open = async (path: string, mode: number, rsrc = 0) => {
    const { status, r } = await call(OP.forkOpen, (w) =>
      vol(w).u32(2).str(path).u8(rsrc).u16(mode),
    );
    return { status, handle: status === 0 ? r.u32() : 0 };
  };
  async function list(dir = 2) {
    const { status, r } = await call(OP.volumeEnumerate, (w) => vol(w).u32(dir).str(""));
    expect(status).toBe(0);
    return Array.from({ length: r.u16() }, () => {
      const node = r.u32();
      r.u32();
      const dirFlag = r.u8();
      r.u16();
      r.u32();
      r.u32();
      const info = r.bytes(32).slice();
      const data = r.u64();
      r.u64();
      r.u16();
      return { node, dir: dirFlag === 1, info, data, name: r.str() };
    });
  }
  return { vfs, host, call, create, open, list, warnings, notices };
}

describe("names", () => {
  test("map both ways, mangle what a Mac cannot hold", () => {
    expect(toMacName("Q3: plan")).toBe("Q3/ plan");
    expect(fromMacName("A/B")).toBe("A:B");
    expect(toMacName("Café.txt")).toBe("Café.txt");
    const long = toMacName("x".repeat(40) + ".txt");
    expect(Array.from(long).length).toBe(31);
    expect(long).toMatch(/^x+#[0-9A-F]{4}\.txt$/);
    expect(toMacName("日本.txt")).toMatch(/^_#[0-9A-F]{4}\.txt$/);
    expect(toMacName("日本.txt")).toBe(toMacName("日本.txt"));
    // The examples in names.ts: a run of unmapped characters is one '_',
    // the hash keeps them apart.
    expect(toMacName("日本語 notes.txt")).toBe("_ notes#E8A6.txt");
    expect(toMacName("rocket 🚀.txt")).toBe("rocket _#BCA5.txt");
    expect(toMacName("日本語 notes.txt")).not.toBe(toMacName("中文 notes.txt"));
    // Accents MacRoman lacks are dropped; real underscores stay as they are.
    expect(toMacName("Gödöllő.txt")).toMatch(/^Gödöllo#[0-9A-F]{4}\.txt$/);
    expect(toMacName("a__b ł.txt")).toMatch(/^a__b _#[0-9A-F]{4}\.txt$/);
    // A name that fits is never touched.
    expect(toMacName("Résumé (final).txt")).toBe("Résumé (final).txt");
    expect(macNamesFor(["a.txt", "A.txt"])).toEqual(["a.txt", "A 2.txt"]);
    expect(sameMacName("READ me.TXT", "Read Me.txt")).toBe(true);
  });

  test("childPath refuses traversal, separators and reserved names", () => {
    expect(childPath("/Home/Shared", "Notes")).toBe("/Home/Shared/Notes");
    expect(childPath("/Home/Shared", "a/b")).toBe("/Home/Shared/a:b");
    for (const bad of ["", ".", "..", "a:b", "x\u0001", "x".repeat(32), "../etc"])
      expect(() => childPath("/Home/Shared", bad), JSON.stringify(bad)).toThrow();
    for (const reserved of [".rsrc", ".finf", ".secret", "..."])
      expect(() => childPath("/Home/Shared", reserved), reserved).toThrow();
  });

  test("pathnames: NUL separates, an extra NUL climbs", () => {
    expect(pathComponents("")).toEqual([]);
    expect(pathComponents("a/b")).toEqual(["a/b"]);
    expect(pathComponents("\0a\0b").length).toBe(2);
    expect(pathComponents("a\0\0b")[1]).not.toBe("");
    expect(afpTime(Date.UTC(2000, 0, 1))).toBe(0);
  });
});

describe("volume sizes", () => {
  async function sizes(t: ReturnType<typeof setup>) {
    const { status, r } = await t.call(OP.volumeInfo, (w) => w.u16(1));
    expect(status).toBe(0);
    r.u16();
    r.u32();
    r.u32();
    const free = r.u64();
    const total = r.u64();
    // What the Finder shows: "<total − free> in disk, <free> available".
    return { free, total, inDisk: total - free };
  }

  test("in disk is what is in the folder; available is what one copy may use", async () => {
    const t = setup();
    t.vfs.freeBytes = () => fixturePromise(() => 5 * 1024 ** 3); // a big store
    // A note keeps its text inline, with no size of its own.
    t.vfs.records.set("/Home/Shared/Note", {
      id: "note",
      name: "Note",
      type: "note",
      body: "Grüße",
      modifiedAt: 0,
    });
    // Read Me (5) + Café (3) + Folder/Inside (6) + Note (7 bytes of UTF-8);
    // the hidden Ghost is not counted.
    expect(await sizes(t)).toEqual({
      free: MAX_FORK_BYTES,
      total: 21 + MAX_FORK_BYTES,
      inDisk: 21,
    });
    // Little room left in the store: that is what is offered.
    const asked: string[] = [];
    t.vfs.freeBytes = (path) => {
      asked.push(path);
      return fixturePromise(() => 1000);
    };
    expect((await sizes(t)).free).toBe(1000);
    expect(asked).toEqual(["/Home/Shared"]);
    // A Mac's new file is counted at once, not after the cache runs out.
    expect((await t.create("New.txt")).status).toBe(0);
    const { handle } = await t.open("New.txt", 0x03);
    await t.call(OP.forkWrite, (w) => w.u32(handle).u64(0).bytes(new Uint8Array(100)));
    expect((await t.call(OP.forkClose, (w) => w.u32(handle))).status).toBe(0);
    expect((await sizes(t)).inDisk).toBe(121);
  });

  test("a folder over AFP 2.x's 2 GB shows full to the limit, never a wrapped number", async () => {
    const t = setup();
    requiredFixtureValue(
      t.vfs.records.get("/Home/Shared/Read Me.txt"),
      "Expected fixture value in volumes.test.ts",
    ).size = 3 * 1024 ** 3;
    t.vfs.freeBytes = () => fixturePromise(() => null);
    const { free, total, inDisk } = await sizes(t);
    expect(total).toBe(AFP2_MAX_BYTES);
    expect(free).toBe(MAX_FORK_BYTES);
    expect(inDisk).toBe(AFP2_MAX_BYTES - MAX_FORK_BYTES);
  });
});

describe("what is a fault", () => {
  test("a Finder's ordinary refusals are not warnings; a VFS error is", async () => {
    const { vfs, call, create, open, warnings } = setup();
    // What a System 7.5 Finder asks of every volume, and the drop box.
    expect((await open(".Timbuktu Host", 0x33)).status).toBe(AFP.objectNotFound);
    expect((await open("Read Me.txt", 0x33)).status).toBe(AFP.accessDenied);
    expect((await create("Read Me.txt")).status).toBe(AFP.objectExists);
    expect((await call(OP.volumeCreateDirectory, (w) => w.u16(1).u32(2).str("New"))).status).toBe(
      AFP.accessDenied,
    );
    expect(warnings).toEqual([]);
    vfs.stat = () => Promise.reject(new Error("EIO: the store went away"));
    expect((await open("Read Me.txt", 0x01)).status).toBe(AFP.miscErr);
    expect(warnings).toEqual(["forkOpen failed: EIO: the store went away"]);
  });
});

describe("drop box", () => {
  test("hidden records are not listed, and cannot be overwritten through their name", async () => {
    const { vfs, create, list } = setup();
    const names = (await list()).map((e) => e.name);
    expect(names).not.toContain("Ghost.txt");
    expect((await create("Ghost.txt")).status).toBe(AFP.objectExists);
    expect((await create("ghost.TXT")).status).toBe(AFP.objectExists);
    expect(
      requiredFixtureValue(
        vfs.records.get("/Home/Shared/Ghost.txt"),
        "Expected fixture value in volumes.test.ts",
      ).blob,
    ).toBeDefined();
    expect(await vfs.bytes("/Home/Shared/Ghost.txt")).toEqual(new TextEncoder().encode("ghost"));
  });

  test("existence is asked of the VFS, not of a cached listing", async () => {
    const { vfs, create, list } = setup();
    await list(); // caches the root
    await vfs.write("/Home/Shared/Late.txt", { type: "file", blob: new Blob(["late"]) });
    expect((await create("Late.txt")).status).toBe(AFP.objectExists);
    expect(await vfs.bytes("/Home/Shared/Late.txt")).toEqual(new TextEncoder().encode("late"));
  });

  test("case and normalization collisions are refused", async () => {
    const { create } = setup();
    expect((await create("read me.txt")).status).toBe(AFP.objectExists);
    expect((await create("Café.txt")).status).toBe(AFP.objectExists);
  });

  test("names that leave the folder or are reserved are refused", async () => {
    const { vfs, create } = setup();
    const before = [...vfs.records.keys()].slice().sort();
    for (const bad of ["..", ".", "", ".rsrc", "x:y"])
      expect((await create(bad)).status, JSON.stringify(bad)).not.toBe(0);
    expect([...vfs.records.keys()].slice().sort()).toEqual(before);
  });

  test("new files only directly in the folder; nothing there may be changed", async () => {
    const { create, list, open, call } = setup();
    const folder = requiredFixtureValue(
      (await list()).find((e) => e.name === "Folder"),
      "Expected fixture value in volumes.test.ts",
    );
    expect((await create("New.txt", folder.node)).status).toBe(AFP.accessDenied);
    expect((await open("Read Me.txt", 3)).status).toBe(AFP.accessDenied);
    const del = await call(OP.volumeDelete, (w) => w.u16(1).u32(2).str("Read Me.txt"));
    expect(del.status).toBe(AFP.accessDenied);
    const mk = await call(OP.volumeCreateDirectory, (w) => w.u16(1).u32(2).str("Sub"));
    expect(mk.status).toBe(AFP.accessDenied);
  });

  test("a renamed dropped file may not land on an existing or hidden name", async () => {
    const { create, call } = setup();
    expect((await create("Mine.txt")).status).toBe(0);
    const rename = (to: string) =>
      call(OP.volumeRename, (w) => w.u16(1).u32(2).str("Mine.txt").str(to));
    expect((await rename("Ghost.txt")).status).toBe(AFP.objectExists);
    expect((await rename("READ ME.txt")).status).toBe(AFP.objectExists);
    expect((await rename("..")).status).not.toBe(0);
    expect((await rename("Theirs.txt")).status).toBe(0);
  });

  test("Finder info of the Mac's own file is kept; Invisible stays a Finder flag", async () => {
    const { vfs, create, call, list } = setup();
    vfs.records.set("/Home/Shared/.env", {
      id: "dot",
      name: ".env",
      type: "file",
      size: 1,
      modifiedAt: 0,
      blob: new Blob(["x"]),
    });
    expect((await create("Desktop")).status).toBe(0);
    const info = new Uint8Array(32);
    info.set([...new TextEncoder().encode("FNDRERIK")], 0);
    info[8] = 0x41; // Invisible + has-been-inited
    info[9] = 0x00;
    const set = (path: string) =>
      call(OP.volumeSetInfo, (w) =>
        w
          .u16(1)
          .u32(2)
          .str(path)
          .u16(1 << 5)
          .u16(0)
          .u32(0)
          .u32(0)
          .bytes(info),
      );
    expect((await set("Desktop")).status).toBe(0);
    const record = requiredFixtureValue(
      vfs.records.get("/Home/Shared/Desktop"),
      "Expected fixture value in volumes.test.ts",
    );
    expect([record.macType, record.macCreator, record.finderFlags]).toEqual([
      "FNDR",
      "ERIK",
      0x4000,
    ]);
    // Yore's Filer still shows it: a Mac cannot hide a file from Yore.
    expect(record.hidden).toBeUndefined();
    // Listed to the Mac, as invisible.
    const desktop = requiredFixtureValue(
      (await list()).find((e) => e.name === "Desktop"),
      "Expected fixture value in volumes.test.ts",
    );
    expect(
      requiredFixtureValue(desktop.info[8], "Expected fixture value in volumes.test.ts") & 0x40,
    ).toBe(0x40);
    // So is a file of the user's with a dot at its start, and no other.
    const isInvisible = async (name: string) =>
      ((await list()).find((e) => e.name === name)?.info[8] ?? 0) & 0x40;
    expect(await isInvisible(".env")).toBe(0x40);
    expect(await isInvisible("Read Me.txt")).toBe(0);
    // Not the Mac's: acknowledged (the Finder gives up a copy otherwise),
    // nothing kept.
    const before = {
      ...requiredFixtureValue(
        vfs.records.get("/Home/Shared/Read Me.txt"),
        "Expected fixture value in volumes.test.ts",
      ),
    };
    expect((await set("Read Me.txt")).status).toBe(0);
    expect(vfs.records.get("/Home/Shared/Read Me.txt")).toEqual(before);
  });

  test("a file is invisible for the dot in its name only while it has one", async () => {
    const { vfs, create, call, list } = setup();
    const infoOf = async (name: string) =>
      requiredFixtureValue(
        (await list()).find((e) => e.name === name),
        "Expected fixture value in volumes.test.ts",
      ).info;
    const isInvisible = async (name: string) => (((await infoOf(name))[8] ?? 0) & 0x40) !== 0;
    /** The Finder sends back what it was told of a file. */
    const sendBack = async (name: string, change: (info: Uint8Array) => void = () => {}) => {
      const info = Uint8Array.from(await infoOf(name));
      change(info);
      const { status } = await call(OP.volumeSetInfo, (w) =>
        w
          .u16(1)
          .u32(2)
          .str(name)
          .u16(1 << 5)
          .u16(0)
          .u32(0)
          .u32(0)
          .bytes(info),
      );
      expect(status).toBe(0);
    };
    // One the Mac itself hides stays hidden from Macs, whatever its name was.
    for (const isHiddenByMac of [false, true]) {
      const name = isHiddenByMac ? "Desktop" : "Notes";
      expect((await create(name)).status).toBe(0);
      if (isHiddenByMac)
        await sendBack(name, (info) => {
          info[8] = 0x40;
        });
      // The user renames it, and the Mac looks again.
      await vfs.rename(`/Home/Shared/${name}`, `/Home/Shared/.${name}`);
      expect((await create(`After ${name}`)).status).toBe(0);
      expect(await isInvisible(`.${name}`)).toBe(true);
      await sendBack(`.${name}`);
      await vfs.rename(`/Home/Shared/.${name}`, `/Home/Shared/${name}`);
      expect(await isInvisible(name)).toBe(isHiddenByMac);
    }
  });
});

describe("sizes and counts from the wire", () => {
  test("set-length and sparse writes over the fork limit are refused before allocating", async () => {
    const { host, create, open, call } = setup({ fork: 1000, buffered: 4000 });
    await create("Big.bin");
    const { handle } = await open("Big.bin", 3);
    const setLength = (n: number | bigint) =>
      call(OP.forkSetLength, (w) => {
        w.u32(handle);
        const b = new Uint8Array(8);
        new DataView(b.buffer).setBigUint64(0, BigInt(n), true);
        return w.bytes(b);
      });
    expect((await setLength(1001)).status).toBe(AFP.diskFull);
    expect((await setLength(2n ** 62n)).status).toBe(AFP.paramErr);
    expect((await setLength(2n ** 64n - 1n)).status).toBe(AFP.paramErr);
    const sparse = await call(OP.forkWrite, (w) =>
      w.u32(handle).u64(999).bytes(Uint8Array.of(1, 2)),
    );
    expect(sparse.status).toBe(AFP.diskFull);
    expect(host.bufferedBytes).toBeLessThanOrEqual(1000);
    expect((await setLength(1000)).status).toBe(0);
    await call(OP.forkClose, (w) => w.u32(handle));
    expect(host.bufferedBytes).toBe(0);
  });

  test("open forks and buffered bytes are capped across the server", async () => {
    const { host, create, open, call } = setup({ fork: 1000, buffered: 1500, forks: 3 });
    for (const name of ["a", "b", "c"]) await create(name);
    const a = await open("a", 3);
    const b = await open("b", 3);
    const length = (handle: number, n: number) =>
      call(OP.forkSetLength, (w) => w.u32(handle).u64(n));
    expect((await length(a.handle, 1000)).status).toBe(0);
    expect((await length(b.handle, 1000)).status).toBe(AFP.diskFull);
    await open("Read Me.txt", 1);
    expect((await open("c", 3)).status).toBe(AFP.tooManyFilesOpen);
    // A server stop releases everything.
    await host.close();
    expect(host.bufferedBytes).toBe(0);
    expect(host.openForks).toBe(0);
  });

  test("reads past the end return what there is", async () => {
    const { open, call } = setup();
    const { handle } = await open("Read Me.txt", 1);
    const read = await call(OP.forkRead, (w) => w.u32(handle).u64(3).u32(100));
    expect(read.status).toBe(0);
    expect(new TextDecoder().decode(read.r.rest())).toBe("lo");
    const far = await call(OP.forkRead, (w) =>
      w
        .u32(handle)
        .u64(2 ** 40)
        .u32(100),
    );
    expect([far.status, far.r.remaining]).toEqual([0, 0]);
  });
});

describe("hidden records and the guest", () => {
  test("a host-hidden record stays unlisted whatever its creator, and cannot be revealed", async () => {
    const { vfs, list, call } = setup();
    vfs.records.set("/Home/Shared/Disguised", {
      id: "disguised",
      name: "Disguised",
      type: "file",
      size: 1,
      modifiedAt: 0,
      hidden: true,
      creator: "appletalk",
      blob: new Blob(["x"]),
    });
    expect((await list()).map((e) => e.name)).not.toContain("Disguised");
    expect((await list()).map((e) => e.name)).not.toContain("Ghost.txt");
    const info = new Uint8Array(32);
    const set = await call(OP.volumeSetInfo, (w) =>
      w
        .u16(1)
        .u32(2)
        .str("Disguised")
        .u16(1 << 5)
        .u16(0)
        .u32(0)
        .u32(0)
        .bytes(info),
    );
    expect(set.status).toBe(AFP.objectNotFound);
    expect(
      requiredFixtureValue(
        vfs.records.get("/Home/Shared/Disguised"),
        "Expected fixture value in volumes.test.ts",
      ).hidden,
    ).toBe(true);
  });
});

describe("one call at a time", () => {
  test("concurrent opens over the fork cap: exactly the cap succeed", async () => {
    const { open } = setup({ forks: 4 });
    const results = await Promise.all(Array.from({ length: 12 }, () => open("Read Me.txt", 1)));
    expect(results.filter((r) => r.status === 0)).toHaveLength(4);
    expect(results.filter((r) => r.status === AFP.tooManyFilesOpen)).toHaveLength(8);
  });

  test("concurrent large writes cannot exceed the byte budget", async () => {
    const { host, create, open, call } = setup({ fork: 1000, buffered: 2500 });
    const handles: number[] = [];
    for (const name of ["a", "b", "c", "d"]) {
      await create(name);
      handles.push((await open(name, 3)).handle);
    }
    const results = await Promise.all(
      handles.map((h) => call(OP.forkSetLength, (w) => w.u32(h).u64(1000))),
    );
    expect(results.filter((r) => r.status === 0).length).toBeLessThanOrEqual(2);
    expect(host.bufferedBytes).toBeLessThanOrEqual(2500);
  });

  test("a stuck call is answered in time, then keeps nothing; calls never overlap", async () => {
    const vfs = memoryVfs({ "/Home/Shared/a.txt": "a" });
    const real = vfs.readBlob.bind(vfs);
    let release!: () => void;
    let calls = 0;
    vfs.readBlob = (path) =>
      ++calls === 1
        ? new Promise<Blob>((resolve) => (release = () => void real(path).then(resolve)))
        : real(path);
    const host = new VolumeHost({
      vfs,
      volumes: volumeSpecs(["/Shared"], () => true, "/Home"),
      callTimeoutMs: 50,
    });
    const openCall = (id: number) =>
      host.handle({
        id,
        op: OP.forkOpen,
        status: 0,
        payload: new RecordWriter().u16(1).u32(2).str("a.txt").u8(0).u16(1).done(),
      });
    expect(decodeRecord(await openCall(1)).status).toBe(AFP.miscErr);
    release();
    await new Promise((r) => setTimeout(r, 20));
    // The abandoned open finished but registered no fork.
    expect(host.openForks).toBe(0);
    expect(decodeRecord(await openCall(2)).status).toBe(0);
    expect(host.openForks).toBe(1);
  });
});

describe("authorization is decided at use time", () => {
  test("a folder that leads elsewhere now is not served", async () => {
    let isGiven = true;
    const host = new VolumeHost({
      vfs: memoryVfs({ "/Home/Shared/a.txt": "a" }),
      volumes: volumeSpecs(["/Shared"], () => true, "/Home"),
      mayServe: () => Promise.resolve(isGiven),
    });
    let id = 1;
    const open = async () =>
      decodeRecord(
        await host.handle({
          id: id++,
          op: OP.forkOpen,
          status: 0,
          payload: new RecordWriter().u16(1).u32(2).str("a.txt").u8(0).u16(1).done(),
        }),
      ).status;
    expect(await open()).toBe(0);
    isGiven = false;
    expect(await open()).toBe(AFP.objectNotFound);
  });

  test("a link in a share that leads out of it is not there", async () => {
    const out = ["/Home/Shared/docs", "/Home/Shared/key"];
    const t = setup(undefined, undefined, undefined, (root, path = root) =>
      Promise.resolve(!out.some((link) => path === link || path.startsWith(`${link}/`))),
    );
    const add = (path: string, type: string, linkTarget?: string) =>
      t.vfs.records.set(path, {
        id: path,
        name: path.slice(path.lastIndexOf("/") + 1),
        type,
        modifiedAt: 0,
        ...(type === "file" ? { size: 7, blob: new Blob(["private"]) } : {}),
        ...(linkTarget ? { linkTarget } : {}),
      });
    add("/Home/Shared/docs", "folder", "/Home/Documents");
    add("/Home/Shared/docs/b.txt", "file");
    add("/Home/Shared/key", "file", "/Home/Documents/key");
    add("/Home/Shared/near.txt", "file", "/Home/Shared/Read Me.txt");
    const names = (await t.list()).map((item) => item.name);
    expect(names).toContain("near.txt");
    expect(names).not.toContain("docs");
    expect(names).not.toContain("key");
    expect((await t.open("docs\0b.txt", 1)).status).toBe(AFP.objectNotFound);
    expect((await t.open("key", 1)).status).toBe(AFP.objectNotFound);

    // A folder on the way becomes such a link once a file in it is open.
    const { handle } = await t.open("Folder\0Inside.txt", 1);
    const read = () => t.call(OP.forkRead, (w) => w.u32(handle).u64(0).u32(6));
    expect((await read()).status).toBe(0);
    out.push("/Home/Shared/Folder");
    expect((await read()).status).toBe(AFP.objectNotFound);
  });

  async function prepared() {
    const share = { live: true };
    const h = setup(undefined, share);
    const folder = requiredFixtureValue(
      (await h.list()).find((e) => e.name === "Folder"),
      "Expected fixture value in volumes.test.ts",
    );
    const fork = await h.open("Read Me.txt", 1);
    expect(fork.status).toBe(0);
    const read = () => h.call(OP.forkRead, (w) => w.u32(fork.handle).u64(0).u32(10));
    const enumerate = (dir: number) => h.call(OP.volumeEnumerate, (w) => w.u16(1).u32(dir).str(""));
    const info = (path: string) => h.call(OP.volumeGetInfo, (w) => w.u16(1).u32(2).str(path));
    return { ...h, share, folder, fork, read, enumerate, info };
  }

  test("a hidden record: open handle closed, open/get-info/enumerate refused", async () => {
    const t = await prepared();
    expect((await t.read()).status).toBe(0);
    requiredFixtureValue(
      t.vfs.records.get("/Home/Shared/Read Me.txt"),
      "Expected fixture value in volumes.test.ts",
    ).hidden = true;
    requiredFixtureValue(
      t.vfs.records.get("/Home/Shared/Folder"),
      "Expected fixture value in volumes.test.ts",
    ).hidden = true;
    expect((await t.read()).status).toBe(AFP.objectNotFound);
    expect(t.host.openForks).toBe(0); // the handle was closed
    expect((await t.read()).status).toBe(AFP.paramErr); // and stays closed
    expect((await t.open("Read Me.txt", 1)).status).toBe(AFP.objectNotFound);
    expect((await t.info("Read Me.txt")).status).toBe(AFP.objectNotFound);
    expect((await t.enumerate(t.folder.node)).status).toBe(AFP.objectNotFound);
    expect((await t.info("Folder\0Inside.txt")).status).toBe(AFP.objectNotFound);
  });

  test("a record moved out of the share is refused, never followed", async () => {
    const t = await prepared();
    const record = requiredFixtureValue(
      t.vfs.records.get("/Home/Shared/Read Me.txt"),
      "Expected fixture value in volumes.test.ts",
    );
    t.vfs.records.delete("/Home/Shared/Read Me.txt");
    t.vfs.records.set("/Home/Elsewhere", {
      id: "else",
      name: "Elsewhere",
      type: "folder",
      modifiedAt: 0,
    });
    t.vfs.records.set("/Home/Elsewhere/Read Me.txt", record);
    expect((await t.read()).status).toBe(AFP.objectNotFound);
    expect(t.host.openForks).toBe(0);
  });

  test("a rename in place by the host is followed", async () => {
    const t = await prepared();
    const record = requiredFixtureValue(
      t.vfs.records.get("/Home/Shared/Read Me.txt"),
      "Expected fixture value in volumes.test.ts",
    );
    t.vfs.records.delete("/Home/Shared/Read Me.txt");
    record.name = "Renamed.txt";
    t.vfs.records.set("/Home/Shared/Renamed.txt", record);
    const read = await t.read();
    expect(read.status).toBe(0);
    expect(new TextDecoder().decode(read.r.rest())).toBe("hello");
  });

  test("an unshared folder: every op refused at once", async () => {
    const t = await prepared();
    t.share.live = false;
    expect((await t.read()).status).toBe(AFP.accessDenied);
    expect((await t.enumerate(2)).status).toBe(AFP.accessDenied);
    expect((await t.call(OP.volumeInfo, (w) => w.u16(1))).status).toBe(AFP.accessDenied);
    expect((await t.create("New.txt")).status).toBe(AFP.accessDenied);
  });

  test("deleted and recreated at the same path: the old ids are dead", async () => {
    const t = await prepared();
    await t.vfs.remove("/Home/Shared/Read Me.txt");
    await t.vfs.write("/Home/Shared/Read Me.txt", { type: "file", blob: new Blob(["other"]) });
    t.vfs.records.delete("/Home/Shared/Folder/Inside.txt");
    await t.vfs.remove("/Home/Shared/Folder");
    t.vfs.records.set("/Home/Shared/Folder", {
      id: "new-folder",
      name: "Folder",
      type: "folder",
      modifiedAt: 0,
    });
    expect((await t.read()).status).toBe(AFP.objectNotFound);
    expect((await t.enumerate(t.folder.node)).status).toBe(AFP.objectNotFound);
  });

  test("the Mac's own dropped file, hidden by the host: rename, delete, set info refused", async () => {
    const t = await prepared();
    expect((await t.create("Mine.txt")).status).toBe(0);
    requiredFixtureValue(
      t.vfs.records.get("/Home/Shared/Mine.txt"),
      "Expected fixture value in volumes.test.ts",
    ).hidden = true;
    const rename = await t.call(OP.volumeRename, (w) =>
      w.u16(1).u32(2).str("Mine.txt").str("Other.txt"),
    );
    const del = await t.call(OP.volumeDelete, (w) => w.u16(1).u32(2).str("Mine.txt"));
    const set = await t.call(OP.volumeSetInfo, (w) =>
      w
        .u16(1)
        .u32(2)
        .str("Mine.txt")
        .u16(1 << 5)
        .u16(0)
        .u32(0)
        .u32(0)
        .bytes(new Uint8Array(32)),
    );
    expect([rename.status, del.status, set.status]).toEqual([
      AFP.objectNotFound,
      AFP.objectNotFound,
      AFP.objectNotFound,
    ]);
    expect(
      requiredFixtureValue(
        t.vfs.records.get("/Home/Shared/Mine.txt"),
        "Expected fixture value in volumes.test.ts",
      ).hidden,
    ).toBe(true);
  });
});

describe("a fork is stored only after the use-time check", () => {
  async function writing() {
    const share = { live: true };
    const h = setup(undefined, share);
    expect((await h.create("Drop.bin")).status).toBe(0);
    const { handle } = await h.open("Drop.bin", 3);
    const write = await h.call(OP.forkWrite, (w) =>
      w
        .u32(handle)
        .u64(0)
        .bytes(Uint8Array.of(1, 2, 3)),
    );
    expect(write.status).toBe(0);
    const writesBefore = h.vfs.writes.length;
    const close = () => h.call(OP.forkClose, (w) => w.u32(handle));
    return { ...h, share, handle, writesBefore, close };
  }

  test("a clean close commits once", async () => {
    const t = await writing();
    expect((await t.close()).status).toBe(0);
    expect(t.vfs.writes.length - t.writesBefore).toBe(1);
    expect(await t.vfs.bytes("/Home/Shared/Drop.bin")).toEqual(Uint8Array.of(1, 2, 3));
    expect(t.host.openForks).toBe(0);
  });

  test("hidden by the host before the close: nothing written, error, handle gone", async () => {
    const t = await writing();
    requiredFixtureValue(
      t.vfs.records.get("/Home/Shared/Drop.bin"),
      "Expected fixture value in volumes.test.ts",
    ).hidden = true;
    expect((await t.close()).status).toBe(AFP.objectNotFound);
    expect(t.vfs.writes.length).toBe(t.writesBefore);
    expect(t.host.openForks).toBe(0);
    expect(t.host.bufferedBytes).toBe(0);
    // The Mac's bytes are lost: that is never silent.
    expect(t.notices).toEqual(["“Drop.bin” was not saved. Save it again on the machine."]);
  });

  test("unshared before the close: refused, but what was taken before is kept", async () => {
    const t = await writing();
    t.share.live = false;
    expect((await t.close()).status).toBe(AFP.accessDenied);
    expect(await t.vfs.bytes("/Home/Shared/Drop.bin")).toEqual(Uint8Array.of(1, 2, 3));
    expect(t.host.openForks).toBe(0);
    await t.host.close();
    expect(t.notices).toEqual(["“Drop.bin” may be incomplete."]);
  });

  test("replaced by another record at the same path: the other record is untouched", async () => {
    const t = await writing();
    await t.vfs.remove("/Home/Shared/Drop.bin");
    await t.vfs.write("/Home/Shared/Drop.bin", { type: "file", blob: new Blob(["theirs"]) });
    const writes = t.vfs.writes.length;
    expect((await t.close()).status).toBe(AFP.objectNotFound);
    expect(t.vfs.writes.length).toBe(writes);
    expect(new TextDecoder().decode(await t.vfs.bytes("/Home/Shared/Drop.bin"))).toBe("theirs");
    expect(t.host.openForks).toBe(0);
  });

  test("moved out by the host before the close: nothing written", async () => {
    const t = await writing();
    const record = requiredFixtureValue(
      t.vfs.records.get("/Home/Shared/Drop.bin"),
      "Expected fixture value in volumes.test.ts",
    );
    t.vfs.records.delete("/Home/Shared/Drop.bin");
    t.vfs.records.set("/Home/Elsewhere", {
      id: "else",
      name: "Elsewhere",
      type: "folder",
      modifiedAt: 0,
    });
    t.vfs.records.set("/Home/Elsewhere/Drop.bin", record);
    expect((await t.close()).status).toBe(AFP.objectNotFound);
    expect(t.vfs.writes.length).toBe(t.writesBefore);
  });

  test("a server stop stores what a Mac left open", async () => {
    const t = await writing();
    await t.host.close();
    expect(await t.vfs.bytes("/Home/Shared/Drop.bin")).toEqual(Uint8Array.of(1, 2, 3));
    expect(t.host.openForks).toBe(0);
    expect(t.host.bufferedBytes).toBe(0);
    expect(t.notices).toEqual(["“Drop.bin” may be incomplete."]);
  });

  test("an offset of 2^63 is refused before any arithmetic", async () => {
    const t = await writing();
    const huge = await t.call(OP.forkWrite, (w) => {
      w.u32(t.handle);
      const b = new Uint8Array(8);
      new DataView(b.buffer).setBigUint64(0, 2n ** 63n, true);
      return w.bytes(b).bytes(Uint8Array.of(9));
    });
    expect(huge.status).toBe(AFP.paramErr);
    const past = await t.call(OP.forkWrite, (w) =>
      w
        .u32(t.handle)
        .u64(2 ** 40)
        .bytes(Uint8Array.of(9)),
    );
    expect(past.status).toBe(AFP.diskFull);
    expect(t.host.bufferedBytes).toBeLessThan(1 << 20);
  });
});

describe("a document that stays open on the Mac", () => {
  const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
  /** A Mac with "Letter" open, saved once and closed before ("old"). */
  async function editing(files: { noHistory?: boolean } = {}) {
    const t = setup(undefined, undefined, files);
    const write = (handle: number, at: number, data: string) =>
      t.call(OP.forkWrite, (w) => w.u32(handle).u64(at).bytes(new TextEncoder().encode(data)));
    const setLength = (handle: number, length: number) =>
      t.call(OP.forkSetLength, (w) => w.u32(handle).u64(length));
    const close = (handle: number) => t.call(OP.forkClose, (w) => w.u32(handle));
    await t.create("Letter");
    const rsrc = (await t.open("Letter", 3, 1)).handle;
    await write(rsrc, 0, "styles");
    await close(rsrc);
    const first = (await t.open("Letter", 3)).handle;
    await write(first, 0, "old");
    await close(first);
    t.vfs.kept.length = 0;
    const { handle } = await t.open("Letter", 3);
    const stored = async () => text(await t.vfs.bytes("/Home/Shared/Letter"));
    return { ...t, write, setLength, close, handle, stored };
  }
  async function until(check: () => boolean): Promise<void> {
    const end = Date.now() + 5000;
    while (!check()) {
      if (Date.now() > end) throw new Error("timed out waiting");
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  test("a save reaches the file by itself, with its resource fork beside it", async () => {
    const t = await editing();
    await t.setLength(t.handle, 0);
    await t.write(t.handle, 0, "new letter");
    expect(t.host.filesBeingWritten).toBe(1);
    await until(() => t.host.filesBeingWritten === 0);
    expect(await t.stored()).toBe("new letter");
    expect(t.host.filesBeingWritten).toBe(0);
    expect(
      text(
        new Uint8Array(
          await requiredFixtureValue(
            await t.vfs.readFork("/Home/Shared/Letter", "rsrc"),
            "the resource fork",
          ).arrayBuffer(),
        ),
      ),
    ).toBe("styles");
    expect(t.vfs.kept).toEqual(["old"]);
    // Switched off with the document open: nothing to say about it.
    await t.host.close();
    expect(await t.stored()).toBe("new letter");
    expect(t.notices).toEqual([]);
    // Both saves are one session of the file.
    expect(t.vfs.sessions.filter(({ path }) => path === "/Home/Shared/Letter")).toHaveLength(1);
  });

  test("switched off after it emptied the file: the old contents stay", async () => {
    const t = await editing();
    await t.setLength(t.handle, 0);
    await new Promise((resolve) => setTimeout(resolve, 400));
    await t.host.close();
    expect(await t.stored()).toBe("old");
  });

  test("a full disk: the Mac's next write fails, and the save lands when there is room", async () => {
    const t = await editing();
    let isFull = true;
    t.vfs.quotaShortfall = () => Promise.resolve(isFull ? "The disk is full." : null);
    await t.setLength(t.handle, 0);
    await t.write(t.handle, 0, "new");
    await until(() => t.notices.length > 0);
    expect((await t.write(t.handle, 3, "er")).status).toBe(AFP.diskFull);
    expect(await t.stored()).toBe("old");
    expect(t.notices).toEqual(["“Letter” was not saved. Delete files to make room."]);
    isFull = false;
    await until(() => t.host.filesBeingWritten === 0);
    expect(await t.stored()).toBe("new");
    expect((await t.write(t.handle, 3, "er")).status).toBe(0);
    expect((await t.close(t.handle)).status).toBe(0);
    expect(await t.stored()).toBe("newer");
  });

  test("no history: a save waits beside the old file until the Mac closes it", async () => {
    const t = await editing({ noHistory: true });
    await t.setLength(t.handle, 0);
    await t.write(t.handle, 0, "new");
    await until(() => t.host.filesBeingWritten === 0);
    const beside = "/Home/Shared/Letter (incomplete)";
    expect(await t.stored()).toBe("old");
    expect(text(await t.vfs.bytes(beside))).toBe("new");
    // Whole, with the fork that was not written to.
    expect((await t.vfs.readFork(beside, "rsrc"))?.size).toBe(6);
    expect((await t.close(t.handle)).status).toBe(0);
    expect(await t.stored()).toBe("new");
    expect(t.vfs.records.has(beside)).toBe(false);
  });

  test("no history: what the user takes of it meanwhile is left alone", async () => {
    const t = await editing({ noHistory: true });
    const beside = "/Home/Shared/Letter (incomplete)";
    const isStored = (data: string) => async () =>
      t.vfs.records.has(beside) && text(await t.vfs.bytes(beside)) === data;
    const wait = async (check: () => Promise<boolean>) => {
      for (let i = 0; i < 500 && !(await check()); i++)
        await new Promise((resolve) => setTimeout(resolve, 10));
      expect(await check()).toBe(true);
    };
    await t.setLength(t.handle, 0);
    await t.write(t.handle, 0, "one");
    await wait(isStored("one"));
    // Moved out of the shared folder: the next save goes into a new one, whole.
    await t.vfs.rename(beside, "/Home/Mine");
    await t.write(t.handle, 3, " two");
    await wait(isStored("one two"));
    expect((await t.vfs.readFork(beside, "rsrc"))?.size).toBe(6);
    // Edited: it stays when the Mac closes the file.
    await t.vfs.write(beside, { type: "file", blob: new Blob(["my own"]), size: 6 });
    expect((await t.close(t.handle)).status).toBe(0);
    expect(await t.stored()).toBe("one two");
    expect(text(await t.vfs.bytes("/Home/Mine"))).toBe("one");
    expect(text(await t.vfs.bytes(beside))).toBe("my own");
    expect(t.notices).toEqual([]);
  });

  test("no history: a new one beside the file has the newest of both forks", async () => {
    const t = await editing({ noHistory: true });
    const beside = "/Home/Shared/Letter (incomplete)";
    const rsrc = (await t.open("Letter", 3, 1)).handle;
    await t.write(rsrc, 0, "STYLES");
    await t.write(t.handle, 0, "new");
    await until(() => t.host.filesBeingWritten === 0);
    await t.vfs.rename(beside, "/Home/Mine");
    await t.write(t.handle, 3, "er");
    await until(() => t.host.filesBeingWritten === 0);
    expect(text(await t.vfs.bytes(beside))).toBe("newer");
    const fork = await t.vfs.readFork(beside, "rsrc");
    expect(text(new Uint8Array((await fork?.arrayBuffer()) ?? new ArrayBuffer(0)))).toBe("STYLES");
  });

  test("no history, and switched off: both are there", async () => {
    const t = await editing({ noHistory: true });
    await t.setLength(t.handle, 0);
    await t.write(t.handle, 0, "ne");
    await t.host.close();
    expect(await t.stored()).toBe("old");
    expect(text(await t.vfs.bytes("/Home/Shared/Letter (incomplete)"))).toBe("ne");
  });

  test("a save by way of a second file: the finished one takes the name", async () => {
    // How a program saves where the server cannot exchange two files: it
    // writes a new one, deletes the old one, and renames.
    const t = await editing();
    await t.close(t.handle);
    await t.create("Temp");
    const temp = (await t.open("Temp", 3)).handle;
    await t.write(temp, 0, "new");
    // Switched off here, the old one is untouched.
    expect(await t.stored()).toBe("old");
    await t.close(temp);
    const vol = (w: RecordWriter) => w.u16(1).u32(2);
    expect((await t.call(OP.volumeDelete, (w) => vol(w).str("Letter"))).status).toBe(0);
    expect((await t.call(OP.volumeRename, (w) => vol(w).str("Temp").str("Letter"))).status).toBe(0);
    const again = (await t.open("Letter", 3)).handle;
    await t.write(again, 3, "er");
    await until(() => t.host.filesBeingWritten === 0);
    expect(await t.stored()).toBe("newer");
  });
});

describe("a disk that hangs", () => {
  /** Two shared folders; `hang` stops all writing into the first one's disk. */
  async function two(callTimeoutMs = 60) {
    const vfs = memoryVfs({ "/Home/Usb/old.txt": "u", "/Home/Public/old.txt": "p" });
    const write = vfs.writeById.bind(vfs);
    let disk: Promise<void> | null = null;
    let answer = () => {};
    vfs.writeById = async (id, record, options) => {
      if ((await vfs.pathFor(id))?.startsWith("/Home/Usb/")) await disk;
      return write(id, record, options);
    };
    const notices: string[] = [];
    const server = () =>
      new VolumeHost({
        vfs,
        volumes: volumeSpecs(["/Usb", "/Public"], () => true, "/Home"),
        callTimeoutMs,
        warn: () => {},
        tell: ({ title, text }) => notices.push(`${title}: ${text}`),
        storeTimes: { quietMs: 10_000, latestMs: 10_000, retryMs: 10_000 },
      });
    const host = server();
    let id = 1;
    const call = async (op: number, fill: (w: RecordWriter) => RecordWriter) =>
      decodeRecord(
        await host.handle({ id: id++, op, status: 0, payload: fill(new RecordWriter()).done() }),
      );
    /** Makes a file on a volume and writes to it; answers its fork. */
    const letter = async (volume: number) => {
      await call(OP.volumeCreateFile, (w) => w.u16(volume).u32(2).str("Letter"));
      const opened = await call(OP.forkOpen, (w) =>
        w.u16(volume).u32(2).str("Letter").u8(0).u16(3),
      );
      const fork = new RecordReader(opened.payload).u32();
      await call(OP.forkWrite, (w) => w.u32(fork).u64(0).bytes(new TextEncoder().encode("Dear")));
      return fork;
    };
    const forks = [await letter(1), await letter(2)] as const;
    const has = async (path: string) => new TextDecoder().decode(await vfs.bytes(path));
    return {
      host,
      server,
      notices,
      forks,
      has,
      close: async (fork: number) => (await call(OP.forkClose, (w) => w.u32(fork))).status,
      hang: () => {
        ({ promise: disk, resolve: answer } = Promise.withResolvers<void>());
      },
      answer: () => {
        answer();
      },
    };
  }

  test("a save on it fails in time, and one on another disk is stored", async () => {
    const t = await two();
    t.hang();
    const [usb, home] = t.forks;
    const closing = t.close(usb);
    expect(await t.close(home)).toBe(0);
    expect(await t.has("/Home/Public/Letter")).toBe("Dear");
    expect(await closing).toBe(AFP.miscErr);
    t.answer();
    await t.host.stored();
    expect(await t.has("/Home/Usb/Letter")).toBe("Dear");
    expect(t.host.openForks).toBe(0);
  });

  test("the stop stores what the others hold, and tells of what it does not", async () => {
    const t = await two();
    t.hang();
    await t.host.close();
    expect(await t.has("/Home/Public/Letter")).toBe("Dear");
    expect(await t.has("/Home/Usb/Letter")).toBe("");
    expect(t.notices.filter((text) => text.startsWith("Not Saved"))).toEqual([
      "Not Saved: “Letter” was not saved. Save it again on the machine.",
    ]);
    t.answer();
    await t.server().stored();
  });

  test("who does not wait has the end of a stop at once, and hears what is lost", async () => {
    const t = await two(60_000);
    t.hang();
    const closed = t.host.close();
    while ((await t.has("/Home/Public/Letter")) !== "Dear")
      await new Promise((next) => setTimeout(next, 1));
    expect(t.host.saving).toBe("“Letter”");
    // One that asks meanwhile whether all is stored tells of nothing too early.
    const stored = t.host.stored();
    expect(t.notices).toEqual([]);
    t.host.giveUp();
    await Promise.all([closed, stored]);
    expect(t.host.saving).toBeNull();
    expect(t.notices.filter((text) => text.startsWith("Not Saved"))).toEqual([
      "Not Saved: “Letter” was not saved. Save it again on the machine.",
    ]);
    t.answer();
    await t.server().stored();
  });

  test("the stop tells of one that is being closed when it comes", async () => {
    const t = await two();
    t.hang();
    expect(await t.close(t.forks[0])).toBe(AFP.miscErr);
    await t.host.close();
    expect(t.notices.filter((text) => text.startsWith("Not Saved"))).toEqual([
      "Not Saved: “Letter” was not saved. Save it again on the machine.",
    ]);
    t.answer();
    await t.server().stored();
  });
});
