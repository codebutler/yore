// The archive library over real small archives: libarchive and the StuffIt
// decoder run in their own workers, and files land in a filesystem in memory.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { required } from "../std/testing/required.ts";
import { bindFileSystem, type FileSystemHost } from "../system/files/internal/files-binding.ts";
import { open, openFile, type ArchiveProgress, type ArchiveReader } from "./archive.ts";

type Stored = Record<string, unknown> & { type: string };

const fixture = (path: string): Blob =>
  new Blob([readFileSync(new URL(`../../test-fixtures/${path}`, import.meta.url))]);

let stored: Map<string, Stored>;
let release = () => {};
/** Called before each write lands. */
let onWrite: (path: string) => void;
const opened: ArchiveReader[] = [];

beforeEach(() => {
  onWrite = () => {};
  stored = new Map<string, Stored>([
    ["/Home", { type: "folder" }],
    ["/Home/Downloads", { type: "folder" }],
    ["/Home/Documents", { type: "folder" }],
    ["/Apps", { type: "folder" }],
    ["/Home/Downloads/notes.zip", { type: "file", blob: fixture("archive/notes.zip") }],
    ["/Home/Downloads/several.zip", { type: "file", blob: fixture("archive/several.zip") }],
  ]);
  const parentOf = (path: string) => path.slice(0, path.lastIndexOf("/"));
  const put = (path: string, record: Stored) => {
    if (stored.get(parentOf(path))?.type !== "folder") throw new Error(`ENOENT: ${path}`);
    stored.set(path, record);
  };
  const stat = (path: string) => {
    const record = stored.get(path);
    return Promise.resolve(record ? { ...record, path } : null);
  };
  release = bindFileSystem({
    stat,
    isWritablePath: (path: string) => path.startsWith("/Home"),
    readBlob: (path: string) => {
      const blob = stored.get(path)?.blob;
      return blob instanceof Blob
        ? Promise.resolve(blob)
        : Promise.reject(new Error(`ENOENT: ${path}`));
    },
    mkdir: async (path: string) => {
      const there = await stat(path);
      if (there && there.type !== "folder") throw new Error(`EEXIST: ${path}`);
      if (!there) put(path, { type: "folder" });
    },
    uniqueName: async (folder: string, name: string) => {
      for (let n = 1; ; n++) {
        const candidate = n === 1 ? name : `${name} (${String(n)})`;
        if (!(await stat(`${folder}/${candidate}`))) return candidate;
      }
    },
    write: async (path: string, record: Stored) => {
      onWrite(path);
      await Promise.resolve();
      put(path, record);
    },
  } as unknown as FileSystemHost);
});

afterEach(() => {
  for (const archive of opened.splice(0)) archive.close();
  release();
});

async function openFixture(path: string, signal?: AbortSignal): Promise<ArchiveReader> {
  const archive = await open(fixture(path), { signal });
  opened.push(archive);
  return archive;
}

/** The files under `folder` and their contents, sorted by path. */
async function filesIn(folder: string): Promise<[string, string][]> {
  const files: [string, string][] = [];
  for (const [path, record] of stored) {
    if (!path.startsWith(`${folder}/`) || record.type === "folder" || path.endsWith(".zip"))
      continue;
    const { body, blob } = record;
    files.push([
      path.slice(folder.length + 1),
      typeof body === "string" ? body : blob instanceof Blob ? await blob.text() : "",
    ]);
  }
  return files.sort(([a], [b]) => (a < b ? -1 : 1));
}

const codeOf = (work: Promise<unknown>): Promise<unknown> =>
  work.then(
    () => "no error",
    (error: unknown) => (error as { code?: unknown }).code,
  );

const text = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

test("openFile opens an archive by its path, and each entry says what it is", async () => {
  const zip = await openFile("/Home/Downloads/several.zip");
  opened.push(zip);
  const entries = await zip.entries();
  expect(entries.map((e) => e.path).sort()).toEqual(["notes/a.txt", "notes/b.txt", "plain.txt"]);
  const note = required(
    entries.find((e) => e.path === "notes/a.txt"),
    "notes/a.txt",
  );
  expect(note).toMatchObject({
    name: "a.txt",
    dir: "notes",
    size: 10,
    glyph: "file-text",
    typeName: "TXT File",
  });
  expect(text(await zip.read("notes/a.txt"))).toBe("first note");
  expect(await zip.isEncrypted()).toBe(false);
  expect(await codeOf(zip.read("nothing"))).toBe("ENOENT");
  expect(await zip.icon("plain.txt")).toBeNull();
});

test("bytes that are no archive fail as UNSUPPORTED; an empty archive lists nothing", async () => {
  const junk = await open(new Blob(["not an archive"]));
  opened.push(junk);
  expect(await codeOf(junk.entries())).toBe("UNSUPPORTED");
  const none = await open(new Blob([]));
  opened.push(none);
  expect(await codeOf(none.entries())).toBe("UNSUPPORTED");
  // An empty zip is its end-of-directory record alone.
  const empty = await open(new Blob([new Uint8Array([80, 75, 5, 6, ...new Uint8Array(18)])]));
  opened.push(empty);
  expect(await empty.entries()).toEqual([]);
});

test("extract writes everything under a folder, keeping the inner folders", async () => {
  const zip = await openFixture("archive/several.zip");
  const heard: ArchiveProgress[] = [];
  const done = await zip.extract("/Home/Documents/", {}, (p) => heard.push(p));
  expect(done).toEqual({ folder: "/Home/Documents", extracted: 3, failed: 0, cancelled: false });
  expect(await filesIn("/Home/Documents")).toEqual([
    ["notes/a.txt", "first note"],
    ["notes/b.txt", "second note"],
    ["plain.txt", "plain"],
  ]);
  expect(heard.map((p) => [p.done, p.total])).toEqual([
    [1, 3],
    [2, 3],
    [3, 3],
  ]);
});

test("extract takes files and folders of the archive", async () => {
  const zip = await openFixture("archive/several.zip");
  await zip.extract("/Home/Documents", { paths: ["notes/b.txt"] });
  expect(await filesIn("/Home/Documents")).toEqual([["notes/b.txt", "second note"]]);
  const both = await zip.extract("/Home/Documents", { paths: ["notes/", "notes/a.txt"] });
  expect(both.extracted).toBe(2);
  // "note" is no folder of the archive, though "notes/…" starts with it.
  expect(await codeOf(zip.extract("/Home/Documents", { paths: ["note"] }))).toBe("ENOENT");
});

test("extract refuses a folder that is missing, not a folder, or read-only", async () => {
  const zip = await openFixture("archive/notes.zip");
  expect(await codeOf(zip.extract("/Home/Missing"))).toBe("ENOENT");
  expect(await codeOf(zip.extract("/Home/Downloads/notes.zip"))).toBe("ENOTDIR");
  expect(await codeOf(zip.extract("/Apps"))).toBe("EROFS");
});

test("a file that cannot be written counts as failed and the rest go on", async () => {
  stored.set("/Home/Documents/plain.txt", { type: "folder" });
  onWrite = (path) => {
    if (path.endsWith("/a.txt")) throw new Error("disk trouble");
  };
  const zip = await openFixture("archive/several.zip");
  const done = await zip.extract("/Home/Documents");
  expect(done).toMatchObject({ extracted: 1, failed: 2, cancelled: false });
  expect(await filesIn("/Home/Documents")).toEqual([["notes/b.txt", "second note"]]);
  // A folder is never replaced by a file of its name.
  expect(stored.get("/Home/Documents/plain.txt")?.type).toBe("folder");
});

test("no entry is written outside the folder", async () => {
  const zip = await openFixture("archive/climbing.zip");
  const before = new Set(stored.keys());
  const done = await zip.extract("/Home/Documents");
  expect(done).toMatchObject({ extracted: 2, failed: 2 });
  expect([...stored.keys()].filter((path) => !before.has(path)).sort()).toEqual([
    "/Home/Documents/absolute",
    "/Home/Documents/absolute/a.txt",
    "/Home/Documents/ok",
    "/Home/Documents/ok/b.txt",
  ]);
});

test("extractBeside puts a single top item beside the archive under a free name", async () => {
  const zip = await openFixture("archive/notes.zip");
  const first = await zip.extractBeside("/Home/Downloads/notes.zip");
  expect(first).toMatchObject({ folder: "/Home/Downloads", extracted: 2 });
  await zip.extractBeside("/Home/Downloads/notes.zip");
  expect((await filesIn("/Home/Downloads")).map(([path]) => path)).toEqual([
    "notes (2)/a.txt",
    "notes (2)/b.txt",
    "notes/a.txt",
    "notes/b.txt",
  ]);
});

test("extractBeside gives several top items a folder named after the archive", async () => {
  const zip = await openFixture("archive/several.zip");
  const done = await zip.extractBeside("/Home/Downloads/several.zip");
  expect(done.folder).toBe("/Home/Downloads/several");
  expect((await filesIn("/Home/Downloads")).map(([path]) => path)).toEqual([
    "several/notes/a.txt",
    "several/notes/b.txt",
    "several/plain.txt",
  ]);
});

for (const name of ["locked", "partly-locked"])
  test(`${name}.zip needs its password before anything is written`, async () => {
    const zip = await openFixture(`archive/${name}.zip`);
    const before = stored.size;
    expect(await zip.isEncrypted()).toBe(true);
    expect((await zip.entries()).length).toBe(2);
    expect(await codeOf(zip.read("notes/a.txt"))).toBe("ENCRYPTED");
    expect(await codeOf(zip.extractBeside("/Home/Downloads/x.zip"))).toBe("ENCRYPTED");
    expect(stored.size).toBe(before);

    expect(await codeOf(zip.unlock("guess"))).toBe("WRONG_PASSWORD");
    expect(await codeOf(zip.read("notes/a.txt"))).toBe("ENCRYPTED");
    await zip.unlock("secret");
    expect(text(await zip.read("notes/a.txt"))).toBe("first note");
    const done = await zip.extractBeside("/Home/Downloads/x.zip");
    expect(done).toMatchObject({ folder: "/Home/Downloads/x", extracted: 2, failed: 0 });
    expect(await filesIn("/Home/Downloads/x")).toEqual([
      ["notes/a.txt", "first note"],
      ["plain.txt", "plain"],
    ]);
  });

test("the files of a partly locked archive that need no password extract without it", async () => {
  const zip = await openFixture("archive/partly-locked.zip");
  const done = await zip.extract("/Home/Documents", { paths: ["plain.txt"] });
  expect(done).toMatchObject({ extracted: 1, failed: 0 });
});

test("a wrong password given before anything was read is still refused", async () => {
  const zip = await openFixture("archive/partly-locked.zip");
  expect(await codeOf(zip.unlock("guess"))).toBe("WRONG_PASSWORD");
  await zip.unlock("secret");
  expect(text(await zip.read("notes/a.txt"))).toBe("first note");
});

test("cancel stops after the file being written; what is written stays", async () => {
  const zip = await openFixture("archive/several.zip");
  const done = await zip.extract("/Home/Documents", {}, () => {
    zip.cancel();
  });
  expect(done).toMatchObject({ extracted: 1, failed: 0, cancelled: true });
  expect((await filesIn("/Home/Documents")).length).toBe(1);
  // The archive is still open.
  expect((await zip.extract("/Home/Documents")).extracted).toBe(3);
});

test("url gives a picture its type, and refuses whatever could run a script", async () => {
  const zip = await openFixture("archive/pictures.zip");
  const picture = await (await fetch(await zip.url("dot.png"))).blob();
  expect(picture.type).toBe("image/png");
  expect(new Uint8Array(await picture.arrayBuffer())).toEqual(
    new Uint8Array(await zip.read("dot.png")),
  );
  for (const name of ["x.svg", "X.SVG", "x.html", "x.pdf"]) {
    expect(await codeOf(zip.url(name))).toBe("UNSUPPORTED");
    expect((await zip.read(name)).length).toBeGreaterThan(0);
  }
  expect(await codeOf(zip.url("nothing.png"))).toBe("ENOENT");
  expect(await codeOf(zip.url("locked.png"))).toBe("ENCRYPTED");
  await zip.unlock("secret");
  expect((await (await fetch(await zip.url("locked.png"))).blob()).type).toBe("image/png");
});

test("an archive closes with its program: a running extraction ends and URLs go", async () => {
  const program = new AbortController();
  const zip = await openFixture("archive/pictures.zip", program.signal);
  const url = await zip.url("dot.png");
  expect(await zip.url("dot.png")).toBe(url);
  await fetch(url);
  const pictures = { paths: ["dot.png", "x.svg"] };
  const done = await zip.extract("/Home/Documents", pictures, () => {
    program.abort();
  });
  expect(done).toMatchObject({ extracted: 1, cancelled: true });
  expect(await codeOf(zip.entries())).toBe("CLOSED");
  expect(await codeOf(zip.read("dot.png"))).toBe("CLOSED");
  expect(
    await fetch(url).then(
      () => "still there",
      () => "revoked",
    ),
  ).toBe("revoked");
});

test("a read under way ends when the archive closes", async () => {
  const zip = await openFixture("archive/several.zip");
  await zip.entries();
  const reading = codeOf(zip.read("plain.txt"));
  zip.close();
  expect(await reading).toBe("CLOSED");
});

test("a StuffIt file keeps its forks, type and creator", async () => {
  const sit = await openFixture("stuffit/classic.sit");
  const entry = required(
    (await sit.entries()).find((e) => e.name === "Test Text"),
    "Test Text",
  );
  expect(entry).toMatchObject({ glyph: "file-text", typeName: "Text" });
  const done = await sit.extract("/Home/Documents");
  expect(done.failed).toBe(0);

  const note = required(stored.get(`/Home/Documents/${entry.path}`), "extracted Test Text");
  expect(note).toMatchObject({
    type: "file",
    creator: "executor",
    macType: "TEXT",
    macCreator: "ttxt",
    origName: "Test Text",
  });
  expect(await (note.blob as Blob).text()).toBe("Testing 123");
  const { rsrc } = note.forks as { rsrc: Blob };
  expect(rsrc.size).toBe(required(entry.mac, "Mac info").rsrcLen);

  // Without a resource fork it is an ordinary picture that keeps its type.
  const picture = required(
    [...stored.values()].find((r) => r.origName === "testfile.jpg"),
    "extracted testfile.jpg",
  );
  expect(picture).toMatchObject({ macType: "JPEG" });
  expect(picture.forks).toBeUndefined();
});
