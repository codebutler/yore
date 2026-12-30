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
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { createXdgTrash } from "../../../sdk/platform/native/linux/trash.ts";
import { bunRenameNew } from "../../../sdk/platform/native/real-file-rename.ts";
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
  told = [];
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

const bin = () => createXdgTrash({ home: join(root, "Trash"), uid: userInfo().uid });
let told: string[] = [];
/** Where what is not put back goes. */
const aside = () => ({
  renameNew: null,
  trash: bin(),
  notify: (text: string) => {
    told.push(text);
  },
});
const trashed = () =>
  existsSync(join(root, "Trash")) ? readdirSync(join(root, "Trash", "files")).sort() : [];

/** A Mac with the folder mounted. */
function mount(change = true, keeps = true) {
  const shares: RealShare[] = [{ name: "Papers", path: papers, change }];
  const files = macFiles({ shares: () => shares, ...aside() });
  const vfs = keeps ? files : { ...files, keepOld: () => Promise.resolve(false) };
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
    /** What was written is stored, with the files open. */
    stored: () => host.stored(),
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
    ...aside(),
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

test("another program's file beside the new name stays, and so does the moved file", async () => {
  for (const renameNew of [null, bunRenameNew()]) {
    const files = macFiles({
      shares: () => [{ name: "Papers", path: papers, change: true }],
      ...aside(),
      renameNew,
    });
    const move = async (entry: { id?: string } | null, name: string) =>
      files.whole?.moveById(entry?.id ?? "", join(papers, name)).then(() => "moved", String);
    const made = await files.write(join(papers, "drawing"), {
      macType: "PICT",
      macCreator: "ttxt",
    });
    writeFileSync(join(papers, "._new"), "not a Mac's");
    expect(await move(made, "new")).toContain("another program's file");
    expect(onDisk("._new")).toBe("not a Mac's");
    expect(existsSync(join(papers, "new"))).toBe(false);
    expect(await files.stat(join(papers, "drawing"))).toMatchObject({ macType: "PICT" });
    // One with nothing beside it can go there.
    const note = await files.stat(join(papers, "note.txt"));
    expect(await move(note, "new")).toBe("moved");
    expect(onDisk("._new")).toBe("not a Mac's");
    // And when it is empty and deleted, the other's file is still not its own.
    writeFileSync(join(papers, "new"), "");
    await files.removeById(note?.id ?? "");
    expect(existsSync(join(papers, "new"))).toBe(false);
    expect(onDisk("._new")).toBe("not a Mac's");
    // Without it both go.
    rmSync(join(papers, "._new"));
    expect(await move(made, "new")).toBe("moved");
    expect(await files.stat(join(papers, "new"))).toMatchObject({ macType: "PICT" });
    expect(readdirSync(papers).filter((name) => name.includes("drawing"))).toEqual([]);
    rmSync(join(papers, "new"));
    rmSync(join(papers, "._new"));
    writeFileSync(join(papers, "note.txt"), "what the owner wrote");
  }
});

test("a file whose other half cannot be moved stays where it is", async () => {
  // Another program is quicker, once.
  const rename = bunRenameNew();
  const files = macFiles({
    shares: () => [{ name: "Papers", path: papers, change: true }],
    ...aside(),
    renameNew: (from, to) => {
      if (to.endsWith("/._new")) writeFileSync(to, "not a Mac's");
      return rename?.(from, to) ?? null;
    },
  });
  const made = await files.write(join(papers, "drawing"), { macType: "PICT", macCreator: "ttxt" });
  const moved = files.whole?.moveById(made.id ?? "", join(papers, "new"));
  expect(await moved?.then(() => "moved", String)).toContain("EEXIST");
  expect(onDisk("._new")).toBe("not a Mac's");
  expect(existsSync(join(papers, "new"))).toBe(false);
  expect(await files.stat(join(papers, "drawing"))).toMatchObject({ macType: "PICT" });
});

test("only the disk that a file goes to is asked for its room, and not for long", async () => {
  const other = join(root, "Other");
  mkdirSync(other);
  const asked: string[] = [];
  let answer = (_space: { bavail: number; bsize: number }) => {};
  const files = macFiles({
    shares: () => [
      { name: "Papers", path: papers, change: true },
      { name: "Other", path: other, change: true },
    ],
    ...aside(),
    spaceMs: 5,
    spaceOf: (path) => {
      asked.push(path);
      if (path === papers) return Promise.resolve({ bavail: 10, bsize: 512 });
      return new Promise((resolve) => {
        answer = resolve;
      });
    },
  });
  expect(await files.freeBytes?.(papers)).toBe(5120);
  expect(await files.quotaShortfall?.(5121, papers)).toBe("The disk is full.");
  expect(await files.quotaShortfall?.(5120, papers)).toBeNull();
  expect(asked).toEqual([papers, papers, papers]);
  // One that hangs says nothing, and gets one question.
  asked.length = 0;
  expect(await files.freeBytes?.(other)).toBeNull();
  expect(await files.quotaShortfall?.(5121, other)).toBeNull();
  expect(await files.freeBytes?.(papers)).toBe(5120);
  expect(asked).toEqual([other, papers]);
  answer({ bavail: 1, bsize: 512 });
  await new Promise((resolve) => setTimeout(resolve));
  const again = files.freeBytes?.(other);
  answer({ bavail: 2, bsize: 512 });
  expect(await again).toBe(1024);
});

test("a folder is not moved with one in it that is shared to look at only", async () => {
  const inner = join(papers, "Old", "Kept");
  mkdirSync(inner);
  const files = macFiles({
    shares: () => [
      { name: "Papers", path: papers, change: true },
      { name: "Kept", path: inner, change: false },
    ],
    ...aside(),
  });
  const folder = await files.stat(join(papers, "Old"));
  const moved = files.whole?.moveById(folder?.id ?? "", join(papers, "New"));
  expect(await moved?.then(() => "moved", String)).toContain("EACCES");
  expect(existsSync(inner)).toBe(true);
});

test("what is beside a file that was cut short has both its forks", async () => {
  const mac = mount(true, false);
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

test("a file that could not be made whole is not left there", async () => {
  const files = macFiles({
    shares: () => [{ name: "Papers", path: papers, change: true }],
    ...aside(),
  });
  const rsrc = { arrayBuffer: () => Promise.reject(new Error("the disk is full")) };
  const made = files.write(join(papers, "new.txt"), { type: "file", forks: { rsrc } } as never);
  expect(await made.catch(String)).toBe("Error: the disk is full");
  expect(readdirSync(papers)).not.toContain("new.txt");

  // Nor is a part of what belongs beside it.
  const handle = await open(join(papers, "note.txt"));
  const writing = spyOn(Object.getPrototypeOf(handle), "writeFile");
  await handle.close();
  writing.mockRejectedValueOnce(new Error("the disk is full"));
  try {
    const whole = { type: "file", forks: { rsrc: new Blob(["styles"]) } } as never;
    const again = files.write(join(papers, "new.txt"), whole);
    expect(await again.catch(String)).toBe("Error: the disk is full");
    expect(readdirSync(papers).filter((name) => name.includes("new.txt"))).toEqual([]);
  } finally {
    writing.mockRestore();
  }
});

const inTrash = (name: string) => readFileSync(join(root, "Trash", "files", name), "utf8");
const hidden = () => readdirSync(papers).filter((name) => name.startsWith(".yore-write-"));

test("what a Mac deletes is in the Trash, with its resource fork", async () => {
  const mac = mount();
  await mac.write("note.txt", "styles", true);
  writeFileSync(join(papers, "empty"), "");
  for (const name of ["note.txt", "empty"])
    expect((await mac.named(OP.volumeDelete, ROOT, name)).status).toBe(0);
  expect(readdirSync(papers).sort()).toEqual(["Old", "up", "way-out"]);
  expect(trashed()).toEqual(["._note.txt", "note.txt"]);
  expect(inTrash("note.txt")).toBe("what the owner wrote");
});

test("a file that can't go in the Trash is not deleted", async () => {
  const mac = mount();
  writeFileSync(join(root, "Trash"), "no folder");
  expect((await mac.named(OP.volumeDelete, ROOT, "note.txt")).status).not.toBe(0);
  expect(onDisk("note.txt")).toBe("what the owner wrote");
});

test("what an open file held is kept until the Mac closes it", async () => {
  const mac = mount();
  const { fork } = await mac.open("note.txt", CHANGE, false, ROOT);
  for (const text of ["WHAT", "Whoa"]) {
    await mac.call(OP.forkWrite, (w) => w.u32(fork).u64(0).bytes(new TextEncoder().encode(text)));
    await mac.stored();
    expect(onDisk("note.txt")).toBe(`${text} the owner wrote`);
    expect(hidden()).toHaveLength(1);
  }
  await mac.call(OP.forkClose, (w) => w.u32(fork));
  expect(hidden()).toEqual([]);
  expect(trashed()).toEqual([]);
});

test("what a Mac empties and closes is in the Trash", async () => {
  const said = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const mac = mount();
    const { fork } = await mac.open("note.txt", CHANGE, false, ROOT);
    await mac.call(OP.forkSetLength, (w) => w.u32(fork).u64(0));
    expect((await mac.call(OP.forkClose, (w) => w.u32(fork))).status).toBe(0);
    expect(onDisk("note.txt")).toBe("");
    expect(hidden()).toEqual([]);
    expect(trashed()).toEqual(["note.txt"]);
    expect(inTrash("note.txt")).toBe("what the owner wrote");
  } finally {
    said.mockRestore();
  }
});

test("what no Trash takes stays beside the file, and the user is told once", async () => {
  const said = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const mac = mount();
    expect(await mac.write("note.txt", "old styles", true)).toBe(0);
    writeFileSync(join(root, "Trash"), "no folder");
    const data = await mac.open("note.txt", CHANGE, false, ROOT);
    const styles = await mac.open("note.txt", CHANGE, true, ROOT);
    for (const { fork } of [data, styles])
      await mac.call(OP.forkWrite, (w) =>
        w.u32(fork).u64(0).bytes(new TextEncoder().encode("NEW")),
      );
    await mac.stop();
    const stay = hidden();
    expect(stay).toHaveLength(2);
    expect(stay.every((name) => name.startsWith(".yore-write-old-"))).toBe(true);
    const held = stay.flatMap((name) => readdirSync(join(papers, name)));
    expect(held.sort()).toEqual(["._note.txt", "note.txt"]);
    expect(told).toHaveLength(1);
    for (const name of stay) expect(told[0]).toContain(name);
    expect(told[0]).not.toContain("._");
  } finally {
    said.mockRestore();
  }
});

test("a save of one fork does not cost the last whole save of the other", async () => {
  const said = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const mac = mount();
    expect(await mac.write("note.txt", "old styles", true)).toBe(0);
    const data = await mac.open("note.txt", CHANGE, false, ROOT);
    const styles = await mac.open("note.txt", CHANGE, true, ROOT);
    const put = (fork: number, text: string) =>
      mac.call(OP.forkWrite, (w) => w.u32(fork).u64(0).bytes(new TextEncoder().encode(text)));
    // Half of the data, then the styles.
    await put(data.fork, "WHAT");
    await mac.stored();
    await put(styles.fork, "new styles");
    await mac.stored();
    await mac.stop();
    expect(trashed()).toEqual(["._note.txt", "note.txt"]);
    expect(inTrash("note.txt")).toBe("what the owner wrote");
    expect(inTrash("._note.txt")).toContain("old styles");
  } finally {
    said.mockRestore();
  }
});

test("where the Mac never closes the file, what it held is in the Trash", async () => {
  const said = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const mac = mount();
    const { fork } = await mac.open("note.txt", CHANGE, false, ROOT);
    await mac.call(OP.forkWrite, (w) => w.u32(fork).u64(0).bytes(new TextEncoder().encode("WHAT")));
    await mac.stop();
    expect(onDisk("note.txt")).toBe("WHAT the owner wrote");
    expect(hidden()).toEqual([]);
    expect(trashed()).toEqual(["note.txt"]);
    expect(inTrash("note.txt")).toBe("what the owner wrote");
  } finally {
    said.mockRestore();
  }
});

test("a save that fails half way leaves what was there", async () => {
  const files = macFiles({
    shares: () => [{ name: "Papers", path: papers, change: true }],
    ...aside(),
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
  // Where the old ones can't be put back either, it says where they are.
  const never = spyOn(handles, "truncate").mockImplementation(() =>
    Promise.reject(new Error("the disk is full")),
  );
  let why = "";
  try {
    const saved = files.writeById(id, { blob: new Blob(["new"]) } as never);
    why = await saved.then(() => "saved", String);
  } finally {
    never.mockRestore();
  }
  const [kept = ""] = hidden();
  expect(why).toContain(`what it held is in ${join(papers, kept)}`);
  expect(why).toContain(`${join(papers, "note.txt")} could not be written`);
  expect(why).not.toContain("/proc/");
  expect(readFileSync(join(papers, kept, "note.txt"), "utf8")).toBe("what the owner wrote");
  rmSync(join(papers, kept), { recursive: true });
  // And one that goes well leaves nothing else, in the same file.
  const saved = await files.writeById(id, { blob: new Blob(["new"]) } as never);
  expect(saved.id).toBe(id);
  expect(readFileSync(join(papers, "note.txt"), "utf8")).toBe("new");
  expect(readdirSync(papers).filter((name) => name.startsWith("."))).toEqual([]);
});
