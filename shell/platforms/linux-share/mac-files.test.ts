// The shared folders as an old Mac asks for them: volume calls over real files.
import { afterEach, beforeEach, expect, spyOn, test as anywhere } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AFP,
  decodeRecord,
  OP,
  RecordReader,
  RecordWriter,
} from "../../../sdk/system/appletalk/internal/records.ts";
import { VolumeHost, volumeSpecs } from "../../../sdk/system/appletalk/internal/volumes.ts";
import { macFiles } from "./mac-files.ts";
import type { RealShare } from "./real-shares.ts";

// (Files are reached through /proc.)
const test = anywhere.skipIf(process.platform !== "linux");
const [READ, CHANGE] = [1, 3];
const ROOT = 2;

let root = "";
let papers = "";
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "yore-macs-")));
  papers = join(root, "Papers");
  mkdirSync(join(papers, "Old"), { recursive: true });
  writeFileSync(join(papers, "note.txt"), "what the owner wrote");
  writeFileSync(join(root, "secret.txt"), "nobody's business");
  symlinkSync(join(root, "secret.txt"), join(papers, "way-out"));
  symlinkSync(root, join(papers, "up"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** A Mac with the folder mounted. */
function mount(change = true) {
  const shares: RealShare[] = [{ name: "Papers", path: papers, change }];
  const vfs = macFiles({ shares: () => shares, renameNew: null });
  const host = new VolumeHost({
    vfs,
    volumes: volumeSpecs([papers], (path) => vfs.isWritablePath(path), ""),
    isShared: () => true,
  });
  async function call(op: number, fill: (w: RecordWriter) => RecordWriter) {
    const reply = decodeRecord(
      await host.handle({ id: 1, op, status: 0, payload: fill(new RecordWriter()).done() }),
    );
    return { status: reply.status, r: new RecordReader(reply.payload) };
  }
  const named = (op: number, dir: number, name: string) =>
    call(op, (w) => w.u16(1).u32(dir).str(name));
  async function open(name: string, mode: number, resource: boolean, dir: number) {
    const { status, r } = await call(OP.forkOpen, (w) =>
      w
        .u16(1)
        .u32(dir)
        .str(name)
        .u8(resource ? 1 : 0)
        .u16(mode),
    );
    return status ? { status, fork: 0 } : { status, fork: r.u32() };
  }
  return {
    call,
    named,
    open,
    /** The server stops, with whatever is open. */
    stop: () => host.close(),
    async list(dir = ROOT) {
      const { status, r } = await named(OP.volumeEnumerate, dir, "");
      expect(status).toBe(0);
      return Array.from({ length: r.u16() }, () => {
        const id = r.u32();
        r.u32();
        const isFolder = r.u8() === 1;
        r.u16();
        r.u32();
        r.u32();
        const finder = new TextDecoder("latin1").decode(r.bytes(32).slice(0, 8));
        const [data, resource] = [r.u64(), r.u64()];
        r.u16();
        return { id, isFolder, finder, data, resource, name: r.str() };
      });
    },
    async read(name: string, resource = false) {
      const { status, fork } = await open(name, READ, resource, ROOT);
      if (status) return status;
      const { r } = await call(OP.forkRead, (w) => w.u32(fork).u64(0).u32(1000));
      await call(OP.forkClose, (w) => w.u32(fork));
      return new TextDecoder().decode(r.rest());
    },
    async write(name: string, text: string, resource = false, dir = ROOT) {
      const { status, fork } = await open(name, CHANGE, resource, dir);
      if (status) return status;
      await call(OP.forkSetLength, (w) => w.u32(fork).u64(0));
      await call(OP.forkWrite, (w) => w.u32(fork).u64(0).bytes(new TextEncoder().encode(text)));
      return (await call(OP.forkClose, (w) => w.u32(fork))).status;
    },
  };
}

const onDisk = (name: string) => readFileSync(join(papers, name), "utf8");

test("a Mac sees what is shared, and no links", async () => {
  const mac = mount();
  expect((await mac.list()).map(({ name }) => name).sort()).toEqual(["Old", "note.txt"]);
  expect(await mac.read("note.txt")).toBe("what the owner wrote");
  expect(await mac.read("way-out")).toBe(AFP.objectNotFound);
});

test("it changes what is there, where it may", async () => {
  const mac = mount();
  expect(await mac.write("note.txt", "shorter")).toBe(0);
  expect(onDisk("note.txt")).toBe("shorter");

  const { status, r } = await mac.named(OP.volumeCreateDirectory, ROOT, "New");
  expect(status).toBe(0);
  const folder = r.u32();
  expect((await mac.named(OP.volumeCreateFile, folder, "in it")).status).toBe(0);
  expect(await mac.write("in it", "hello", false, folder)).toBe(0);
  expect(onDisk("New/in it")).toBe("hello");
  expect((await mac.named(OP.volumeDelete, ROOT, "New")).status).toBe(AFP.dirNotEmpty);

  expect((await mac.named(OP.volumeDelete, ROOT, "note.txt")).status).toBe(0);
  expect(existsSync(join(papers, "note.txt"))).toBe(false);
  expect((await mac.named(OP.volumeDelete, ROOT, "")).status).toBe(AFP.accessDenied);
});

test("looking is all it may do elsewhere", async () => {
  const mac = mount(false);
  expect(await mac.read("note.txt")).toBe("what the owner wrote");
  expect(await mac.write("note.txt", "x")).toBe(AFP.volLocked);
  for (const op of [OP.volumeCreateFile, OP.volumeCreateDirectory])
    expect((await mac.named(op, ROOT, "New")).status).toBe(AFP.volLocked);
  expect((await mac.named(OP.volumeDelete, ROOT, "note.txt")).status).toBe(AFP.volLocked);
  expect(readdirSync(papers).sort()).toEqual(["Old", "note.txt", "up", "way-out"]);
});

test("the resource fork and the Finder's part stay with their file", async () => {
  const mac = mount();
  expect(await mac.write("note.txt", "the resource fork", true)).toBe(0);
  const finder = new Uint8Array(32);
  finder.set(new TextEncoder().encode("TEXTttxt"));
  const { status } = await mac.call(OP.volumeSetInfo, (w) =>
    w.u16(1).u32(ROOT).str("note.txt").u16(0x20).u16(0).u32(0).u32(0).bytes(finder),
  );
  expect(status).toBe(0);
  expect(readFileSync(join(papers, "._note.txt")).readUInt32BE(0)).toBe(0x00051607);

  const old = (await mac.list()).find(({ name }) => name === "Old");
  const move = await mac.call(OP.volumeMove, (w) =>
    w
      .u16(1)
      .u32(ROOT)
      .str("note.txt")
      .u32(old?.id ?? 0)
      .str("moved.txt"),
  );
  expect(move.status).toBe(0);
  expect(readdirSync(join(papers, "Old")).sort()).toEqual(["._moved.txt", "moved.txt"]);
  const [moved] = await mac.list(old?.id);
  expect(moved).toMatchObject({ name: "moved.txt", finder: "TEXTttxt", data: 20, resource: 17 });

  expect((await mac.named(OP.volumeDelete, old?.id ?? 0, "moved.txt")).status).toBe(0);
  expect(readdirSync(join(papers, "Old"))).toEqual([]);
});

test("a folder that became a link meanwhile leads nowhere", async () => {
  const mac = mount();
  const old = (await mac.list()).find(({ name }) => name === "Old");
  renameSync(join(papers, "Old"), join(root, "Older"));
  symlinkSync(root, join(papers, "Old"));
  const made = await mac.named(OP.volumeCreateFile, old?.id ?? 0, "planted");
  expect(made.status).not.toBe(0);
  expect(existsSync(join(root, "planted"))).toBe(false);
});

test("a file that is moved does not get what another left beside its new name", async () => {
  const files = macFiles({
    shares: () => [{ name: "Papers", path: papers, change: true }],
    renameNew: null,
  });
  const type = async (name: string) =>
    ((await files.stat(join(papers, name))) as { macType?: string } | null)?.macType;
  const old = await files.write(join(papers, "old"), { macType: "PICT", macCreator: "ttxt" });
  expect(await type("old")).toBe("PICT");
  rmSync(join(papers, "old"));
  const note = await files.stat(join(papers, "note.txt"));
  await files.whole?.moveById(note?.id ?? "", old.path ?? "");
  expect(await type("old")).toBeUndefined();
  expect(existsSync(join(papers, "._old"))).toBe(false);
});

test("a folder is not moved with one in it that is shared to look at only", async () => {
  const inner = join(papers, "Old", "Kept");
  mkdirSync(inner);
  const files = macFiles({
    shares: () => [
      { name: "Papers", path: papers, change: true },
      { name: "Kept", path: inner, change: false },
    ],
    renameNew: null,
  });
  const folder = await files.stat(join(papers, "Old"));
  const moved = files.whole?.moveById(folder?.id ?? "", join(papers, "New"));
  expect(await moved?.then(() => "moved", String)).toContain("EACCES");
  expect(existsSync(inner)).toBe(true);
});

test("what is beside a file that was cut short has both its forks", async () => {
  const mac = mount();
  expect(await mac.write("note.txt", "old styles", true)).toBe(0);
  const { fork } = await mac.open("note.txt", CHANGE, true, ROOT);
  await mac.call(OP.forkWrite, (w) =>
    w.u32(fork).u64(0).bytes(new TextEncoder().encode("new styles")),
  );
  await mac.stop();
  const again = mount();
  expect(await again.read("note (incomplete).txt")).toBe("what the owner wrote");
  expect(await again.read("note (incomplete).txt", true)).toBe("new styles");
  expect(await again.read("note.txt")).toBe("what the owner wrote");
  expect(await again.read("note.txt", true)).toBe("old styles");
});

test("a save that fails half way leaves what was there", async () => {
  const files = macFiles({
    shares: () => [{ name: "Papers", path: papers, change: true }],
    renameNew: null,
  });
  const note = await files.stat(join(papers, "note.txt"));
  const id = note?.id ?? "";
  const handle = await open(join(papers, "note.txt"));
  const handles = Object.getPrototypeOf(handle) as typeof handle;
  await handle.close();
  // The old bytes are written over by then.
  const cut = spyOn(handles, "truncate").mockImplementationOnce(() =>
    Promise.reject(new Error("the disk is full")),
  );
  try {
    const saved = files.writeById(id, { blob: new Blob(["new"]) } as never);
    expect(await saved.then(() => "saved", String)).toContain("the disk is full");
  } finally {
    cut.mockRestore();
  }
  expect(readFileSync(join(papers, "note.txt"), "utf8")).toBe("what the owner wrote");
  // And one that goes well leaves nothing else, in the same file.
  const saved = await files.writeById(id, { blob: new Blob(["new"]) } as never);
  expect(saved.id).toBe(id);
  expect(readFileSync(join(papers, "note.txt"), "utf8")).toBe("new");
  expect(readdirSync(papers).filter((name) => name.startsWith("."))).toEqual([]);
});
