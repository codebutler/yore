// The archives of a test (Fake.archives): the reader is the library's own, so
// these hold what is made up here — the backend, where files go — to the real
// one, and run a program that extracts, asks for a password and cancels.

import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { open, type ArchiveProgress, type ArchiveReader } from "../../../lib/archive.ts";
import { addControl, setCode } from "../form-model.ts";
import { blankProject, replaceForm, type ProjectDoc } from "../project-model.ts";
import { wireByName } from "../test-wiring.ts";
import { createFakes } from "./fakes.ts";
import type { TestResult } from "./protocol.ts";
import { runTests } from "./runner.ts";

const ZIP = "/Home/Downloads/notes.zip";
const NOTES = {
  "notes/a.txt": "first note",
  "notes/b.txt": "second note",
  "plain.txt": "plain",
};

const opened: ArchiveReader[] = [];
afterEach(() => {
  for (const archive of opened.splice(0)) archive.close();
});

const keep = (archive: ArchiveReader): ArchiveReader => {
  opened.push(archive);
  return archive;
};

/** What a call came to: its value, or its error's code and message. */
const outcome = (work: Promise<unknown>): Promise<unknown> =>
  work.then(
    (value) => (value instanceof Uint8Array ? new TextDecoder().decode(value) : value),
    (error: unknown) => {
      const { code, message } = error as { code?: unknown; message: string };
      return { code, message };
    },
  );

/** The answers to the same calls, whichever archive gives them. */
async function answers(archive: ArchiveReader, inside: string) {
  const entries = (await archive.entries())
    .map(({ mtime: _mtime, ...entry }) => entry)
    .sort((a, b) => (a.path < b.path ? -1 : 1));
  const before = [
    entries,
    await outcome(archive.isEncrypted()),
    await outcome(archive.read(inside)),
    await outcome(archive.read("nothing")),
    await outcome(archive.resourceFork(inside)),
    await outcome(archive.url(inside)),
    await outcome(archive.url("nothing.png")),
    await outcome(archive.extract("/Home/Documents", { paths: ["note"] })),
    await outcome(archive.unlock("guess")),
    await outcome(archive.unlock("secret")),
    await outcome(archive.read(inside)),
    await outcome(archive.isEncrypted()),
  ];
  archive.close();
  return [
    ...before,
    await outcome(archive.entries()),
    await outcome(archive.read(inside)),
    await outcome(archive.icon(inside)),
    await outcome(archive.extractBeside(ZIP)),
  ];
}

for (const [fixture, files, password] of [
  ["several", NOTES, null],
  ["locked", { "notes/a.txt": "first note", "plain.txt": "plain" }, "secret"],
] as const)
  test(`a test's archive answers as ${fixture}.zip does`, async () => {
    const bytes = readFileSync(
      new URL(`../../../../test-fixtures/archive/${fixture}.zip`, import.meta.url),
    );
    const f = createFakes();
    f.archives.add(ZIP, files);
    if (password !== null) f.archives.lock(ZIP, password);
    const fake = keep(await f.hubs.archives.openFile(ZIP));
    const real = keep(await open(new Blob([bytes])));
    expect(await answers(fake, "notes/a.txt")).toEqual(await answers(real, "notes/a.txt"));
  });

test("a file that is no archive opens and then fails; a missing one does not open", async () => {
  const f = createFakes();
  f.files.write("/Home/letter.txt", "Dear Ada");
  const { archives } = f.hubs;
  const fake = keep(await archives.openFile("/Home/letter.txt"));
  const real = keep(await open(new Blob(["Dear Ada"])));
  expect(await outcome(fake.entries())).toEqual(await outcome(real.entries()));
  expect(await outcome(fake.entries())).toMatchObject({ code: "UNSUPPORTED" });
  expect(await outcome(archives.openFile("/Home/gone.zip"))).toMatchObject({
    message: "ENOENT: /Home/gone.zip",
  });
  expect(() => {
    f.archives.lock("/Home/letter.txt", "x");
  }).toThrow("There is no archive at /Home/letter.txt.");
});

test("an archive is its file: renamed it still opens, written over it is none", async () => {
  const f = createFakes();
  f.archives.add(ZIP, NOTES);
  f.documents.files.move(ZIP, "/Home/moved.zip");
  const moved = keep(await f.hubs.archives.openFile("/Home/moved.zip"));
  expect(await outcome(moved.read("plain.txt"))).toBe("plain");
  const bytes = new TextEncoder().encode(f.files.read("/Home/moved.zip") ?? "");
  expect(await keep(f.hubs.archives.open(bytes)).entries()).toHaveLength(3);
  f.files.write("/Home/moved.zip", "something else");
  const other = keep(await f.hubs.archives.openFile("/Home/moved.zip"));
  expect(await outcome(other.entries())).toMatchObject({ code: "UNSUPPORTED" });
});

test("extracting puts files and folders in the test's files", async () => {
  const f = createFakes();
  f.archives.add(ZIP, NOTES);
  const zip = keep(await f.hubs.archives.openFile(ZIP));
  const heard: ArchiveProgress[] = [];
  expect(await zip.extract("/Home/Documents", {}, (p) => heard.push(p))).toEqual({
    folder: "/Home/Documents",
    extracted: 3,
    failed: 0,
    cancelled: false,
  });
  expect(heard.map((p) => [p.done, p.total, p.path])).toEqual([
    [1, 3, "notes/a.txt"],
    [2, 3, "notes/b.txt"],
    [3, 3, "plain.txt"],
  ]);
  expect(f.files.type("/Home/Documents/notes")).toBe("folder");
  expect(f.files.list("/Home/Documents")).toEqual([
    "/Home/Documents/notes",
    "/Home/Documents/plain.txt",
  ]);
  expect(f.files.read("/Home/Documents/notes/b.txt")).toBe("second note");

  expect(await zip.extractBeside(ZIP)).toMatchObject({ folder: "/Home/Downloads/notes" });
  expect(await zip.extractBeside(ZIP)).toMatchObject({ folder: "/Home/Downloads/notes (2)" });

  expect(await outcome(zip.extract("/Home/Missing"))).toMatchObject({ code: "ENOENT" });
  expect(await outcome(zip.extract(ZIP))).toMatchObject({ code: "ENOTDIR" });
  f.files.write("/Apps/a.txt", "");
  expect(await outcome(zip.extract("/Apps"))).toMatchObject({ code: "EROFS" });
});

test("a failed write counts as failed, and nothing leaves the folder", async () => {
  const f = createFakes();
  f.archives.add(ZIP, { "../up.txt": "out", "a.txt": "a", "b.txt": "b" });
  const zip = keep(await f.hubs.archives.openFile(ZIP));
  f.files.failNext("write", "disk full");
  expect(await zip.extract("/Home/Documents")).toMatchObject({ extracted: 1, failed: 2 });
  expect(f.files.list("/Home/Documents")).toEqual(["/Home/Documents/b.txt"]);
  expect(f.files.exists("/Home/up.txt")).toBe(false);
});

test("icons and URLs are what the test gave, once the archive is unlocked", async () => {
  const f = createFakes();
  f.archives.add(ZIP, { "cat.png": "meow", "chess.exe": "", "page.html": "" });
  f.archives.icon(ZIP, "chess.exe", "data:image/png;base64,AAAA");
  f.archives.lock(ZIP, "secret");
  const zip = keep(await f.hubs.archives.openFile(ZIP));
  expect(await zip.icon("chess.exe")).toBeNull();
  expect(await outcome(zip.url("cat.png"))).toMatchObject({ code: "ENCRYPTED" });
  await zip.unlock("secret");
  expect(await zip.icon("chess.exe")).toBe("data:image/png;base64,AAAA");
  expect(await zip.icon("cat.png")).toBeNull();
  expect(await zip.url("cat.png")).toBe(`fake-archive:${ZIP}/cat.png`);
  expect(await outcome(zip.url("page.html"))).toMatchObject({ code: "UNSUPPORTED" });
  expect(() => {
    f.archives.icon(ZIP, "gone.exe", "x");
  }).toThrow('There is no "gone.exe" in the archive');
});

test("reset closes what is open and forgets the archives", async () => {
  const f = createFakes();
  f.archives.add(ZIP, NOTES);
  const zip = await f.hubs.archives.openFile(ZIP);
  f.reset();
  expect(await outcome(zip.entries())).toMatchObject({ code: "CLOSED" });
  expect(f.files.exists(ZIP)).toBe(false);
  expect(() => {
    f.archives.lock(ZIP, "x");
  }).toThrow("There is no archive");
});

/** A program that extracts an archive beside itself: `go` all of it, `one`
 *  until its first file is done. */
function extractor(): ProjectDoc {
  const p = blankProject();
  let doc = p.forms[0].doc;
  for (const [name, y] of [
    ["go", 10],
    ["one", 40],
  ] as const)
    doc = addControl(doc, "Button", { rect: { x: 10, y, width: 80, height: 24 }, name }).doc;
  for (const [name, y] of [
    ["status", 10],
    ["progress", 40],
  ] as const)
    doc = addControl(doc, "Text", { rect: { x: 100, y, width: 300, height: 24 }, name }).doc;
  doc = setCode(
    doc,
    `import "gui/toolkit" for Window
import "system/files" for Files
import "system/dialog" for Dialog
import "lib/archive" for Archive
class Window1 is Window {
  extract_(stopping) {
    var path = Files.folder("home") + "/Downloads/notes.zip"
    var zip = Archive.openFile(path)
    if (zip.isEncrypted()) zip.unlock(Dialog.prompt("Password"))
    var said = []
    var done = zip.extractBeside(path) {|p|
      said.add("%(p.done)/%(p.total)")
      if (stopping) zip.cancel()
    }
    zip.close()
    progress.text = said.join(" ")
    status.text = "%(done.extracted) %(done.cancelled)"
  }
  go_Click() { extract_(false) }
  one_Click() { extract_(true) }
}
`,
  );
  return wireByName(replaceForm(p, "f_1", doc));
}

test("a program extracts, asks for the password and cancels; each test starts with none", async () => {
  const results: TestResult[] = [];
  const code = String.raw`import "wren-testie/testie" for Testie, Expect
import "system/testing" for TestRun, Fake
var Zip = "/Home/Downloads/notes.zip"
var Notes = {"notes/a.txt": "first note", "notes/b.txt": "second note", "plain.txt": "plain"}
Testie.test("Archives") {|it|
  it.should("extract") {
    Fake.archives.add(Zip, Notes)
    var win = TestRun.start()
    win.click("go")
    Expect.value(win["status"].text).toEqual("3 false")
    Expect.value(win["progress"].text).toEqual("1/3 2/3 3/3")
    Expect.value(Fake.files.read("/Home/Downloads/notes/notes/b.txt")).toEqual("second note")
  }
  it.should("ask for the password") {
    Fake.archives.add(Zip, {"a.txt": "secret note"})
    Fake.archives.lock(Zip, "secret")
    Fake.dialogs.answer("Password", "secret")
    TestRun.start().click("go")
    Expect.value(Fake.files.read("/Home/Downloads/a.txt")).toEqual("secret note")
  }
  it.should("stop when the program cancels") {
    Fake.archives.add(Zip, Notes)
    var win = TestRun.start()
    win.click("one")
    Expect.value(win["status"].text).toEqual("1 true")
    Expect.value(Fake.files.exists("/Home/Downloads/notes/plain.txt")).toBe(false)
  }
  it.should("start with no archives") {
    Expect.value(Fake.files.exists(Zip)).toBe(false)
  }
}
`;
  await runTests({
    project: extractor(),
    files: [{ id: "t", name: "T", code }],
    onResult: (r) => results.push(r),
  }).done;
  expect(results.map((r) => [r.path.at(-1), r.status, r.failure?.message])).toEqual([
    ["extract", "pass", undefined],
    ["ask for the password", "pass", undefined],
    ["stop when the program cancels", "pass", undefined],
    ["start with no archives", "pass", undefined],
  ]);
}, 20000);
