import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { crc32, deflateRawSync } from "node:zlib";
import { wordsAround } from "./around.ts";
import { isBusy } from "./daemon.ts";
import { createIndexer } from "./indexer.ts";
import { bytesOf } from "./reader.ts";
import { walkFiles, type SeenFile } from "./walk.ts";
import { openWordsDb, wordsIn } from "./words-db.ts";
import { fileKind, plainText, unmarked, wordsOf } from "./words-of.ts";

const folders: string[] = [];
const temporary = () => {
  const made = mkdtempSync(join(tmpdir(), "yore-search-"));
  folders.push(made);
  return made;
};
afterEach(() => {
  for (const each of folders.splice(0)) rmSync(each, { recursive: true, force: true });
});
const bytes = (text: string) => new TextEncoder().encode(text);
const noPdf = () => Promise.resolve(null);

/** A zip as Word writes one. */
function zip(parts: Readonly<Record<string, string>>): Uint8Array {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let at = 0;
  for (const [name, text] of Object.entries(parts)) {
    const packed = deflateRawSync(text);
    const head = Buffer.alloc(26);
    head.writeUInt16LE(20, 0);
    head.writeUInt16LE(8, 4);
    head.writeUInt32LE(crc32(text), 10);
    head.writeUInt32LE(packed.length, 14);
    head.writeUInt32LE(Buffer.byteLength(text), 18);
    head.writeUInt16LE(name.length, 22);
    locals.push(Buffer.from("PK\x03\x04", "latin1"), head, Buffer.from(name), packed);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(at, 10);
    central.push(Buffer.from("PK\x01\x02\x14\x00", "latin1"), head, tail, Buffer.from(name));
    at += 30 + name.length + packed.length;
  }
  const list = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.write("PK\x05\x06", "latin1");
  end.writeUInt16LE(Object.keys(parts).length, 8);
  end.writeUInt16LE(Object.keys(parts).length, 10);
  end.writeUInt32LE(list.length, 12);
  end.writeUInt32LE(at, 16);
  return new Uint8Array(Buffer.concat([...locals, list, end]));
}

test("the words of a Word document are its text's, whole ones too", async () => {
  const file = zip({
    "[Content_Types].xml": "<x>nothing</x>",
    "word/document.xml":
      "<w:p><w:r><w:t>Har</w:t></w:r><w:r><w:t>bour &amp; caf&#233;</w:t></w:r></w:p><w:p>lights</w:p>",
  });
  expect((await wordsOf("a.docx", file, noPdf))?.trim().split(/\s+/)).toEqual([
    "Harbour",
    "&",
    "café",
    "lights",
  ]);
  // Cut off, or no zip at all: no words, and no fall.
  for (let cut = 0; cut < file.length; cut += 7) await wordsOf("a.docx", file.slice(0, cut), noPdf);
  expect(await wordsOf("a.docx", bytes("no zip"), noPdf)).toBeNull();
});

test("what is no text has no words, and a private key is left alone", async () => {
  expect(plainText(new Uint8Array([1, 0, 2]))).toBeNull();
  expect(plainText(new Uint8Array([0xff, 0xfe, 0x41, 0]))).toBe("A");
  expect(plainText(new Uint8Array([0x63, 0x61, 0x66, 0xe9]))).toBe("café");
  expect(plainText(bytes("café").slice(0, -1))).toBe("caf");
  expect(await wordsOf("id", bytes("-----BEGIN OPENSSH PRIVATE KEY-----\nabc"), noPdf)).toBeNull();
  expect(await wordsOf("server.key", bytes("abc"), noPdf)).toBeNull();
  expect(["a.JPG", "a.pdf", "notes", "x.kdbx"].map(fileKind)).toEqual([
    "none",
    "document",
    "plain",
    "none",
  ]);
  expect(unmarked("<style>p{}</style><p>a<b>b</b></p><p>c</p>").trim().split(/\s+/)).toEqual([
    "ab",
    "c",
  ]);
});

test("files are found by the beginnings of their words, the newest first, where they are", () => {
  const path = join(temporary(), "a/words.db");
  let db = openWordsDb(path);
  const put = (name: string, modified: number, words: string | null) => {
    db.put(name, { modified, size: 1 }, words);
  };
  put("/h/old.txt", 1, "The Harbour lights, déjà vu");
  put("/h/sub/new.txt", 2, "harbours at night");
  put("/h-other/x.txt", 3, "harbour");
  put("/h/none.bin", 4, null);
  const find = (typed: string, folder = "/h") => db.find(wordsIn(typed), folder, 10);
  expect(find("harb")).toEqual(["/h/sub/new.txt", "/h/old.txt"]);
  expect(find("LIGHT harbour")).toEqual(["/h/old.txt"]);
  expect(find("deja")).toEqual(["/h/old.txt"]);
  expect(find("harb", "/h/sub")).toEqual(["/h/sub/new.txt"]);
  expect(find("harb", "/")).toHaveLength(3);
  // Nothing that is typed is a command to the database.
  for (const typed of ['"', "a OR b", "*", "NEAR(a b)", "'; drop table files", "path:x", ""])
    expect(() => find(typed)).not.toThrow();
  put("/h/old.txt", 5, "something else");
  expect(find("harbour")).toEqual(["/h/sub/new.txt"]);
  expect([db.count(), db.files().size]).toEqual([3, 4]);
  db.close();
  // One that is broken is begun anew.
  writeFileSync(path, "no database, but long enough to look like one".repeat(200));
  db = openWordsDb(path);
  expect(db.count()).toBe(0);
  db.close();
});

test("only what the user keeps is walked through", async () => {
  const home = temporary();
  const write = (path: string) => {
    mkdirSync(dirname(join(home, path)), { recursive: true });
    writeFileSync(join(home, path), "x");
  };
  for (const path of [
    "a.txt",
    "Documents/b.md",
    "Documents/c.jpg",
    ".secret/d.txt",
    ".e",
    "Library/f.txt",
    "work/node_modules/g.js",
    "work/target/CACHEDIR.TAG",
    "work/target/h.txt",
    "work/i.txt",
  ])
    write(path);
  writeFileSync(join(home, "empty.txt"), "");
  symlinkSync(join(home, ".secret"), join(home, "link"));
  symlinkSync(join(home, ".secret/d.txt"), join(home, "link.txt"));
  const seen: string[] = [];
  for await (const { path } of walkFiles(home, [join(home, "Library")]))
    seen.push(path.slice(home.length + 1));
  expect(seen.sort()).toEqual(["Documents/b.md", "a.txt", "work/i.txt"]);
});

test("a file is not read when a folder above it leads somewhere else by now", () => {
  const top = temporary();
  const real = join(top, "real");
  for (const folder of ["Documents", ".ssh"]) {
    mkdirSync(join(real, folder), { recursive: true });
    writeFileSync(join(real, folder, "a.txt"), folder);
  }
  // (The home folder itself may be reached over a link.)
  const home = join(top, "home");
  symlinkSync(real, home);
  const read = (path: string) => {
    const held = bytesOf(join(home, path), home);
    return held && new TextDecoder().decode(held);
  };
  expect(read("Documents/a.txt")).toBe("Documents");
  expect(read(".ssh/a.txt")).toBeNull();
  renameSync(join(real, "Documents"), join(real, "Old"));
  symlinkSync(join(real, ".ssh"), join(real, "Documents"));
  expect(read("Documents/a.txt")).toBeNull();
  symlinkSync(join(real, "Old/a.txt"), join(real, "b.txt"));
  expect(read("b.txt")).toBeNull();
  expect(bytesOf(join(top, "real/Old/a.txt"), join(real, ".ssh"))).toBeNull();
});

test("what is new is read, what is gone forgotten, and nothing while it should wait", async () => {
  const db = openWordsDb(join(temporary(), "words.db"));
  let files: SeenFile[] = [
    { path: "/h/a", modified: 1, size: 1 },
    { path: "/h/b", modified: 2, size: 1 },
  ];
  const read: string[] = [];
  let waits: "" | "battery" = "battery";
  const pauses: number[] = [];
  const indexer = createIndexer({
    db,
    reader: {
      read: (path) => {
        read.push(path);
        return Promise.resolve(`word ${path.slice(-1)}`);
      },
    },
    async *walk() {
      yield* files;
    },
    waits: () => waits,
    changed: () => {},
    pause: (ms) => {
      pauses.push(ms);
      if (ms >= 1000) {
        expect(indexer.state()).toMatchObject({ left: 2, waits: "battery" });
        expect(read).toEqual([]);
        waits = "";
      }
      return Promise.resolve();
    },
  });
  await indexer.look();
  expect(read).toEqual(["/h/b", "/h/a"]);
  expect(pauses.filter((ms) => ms >= 1000)).toHaveLength(1);
  expect(indexer.state()).toMatchObject({ files: 2, left: 0, waits: "" });
  files = [{ path: "/h/a", modified: 9, size: 1 }];
  await indexer.look();
  expect(read).toEqual(["/h/b", "/h/a", "/h/a"]);
  expect(db.find(["word"], "/h", 9)).toEqual(["/h/a"]);
  db.close();
});

test("what is shown is around the word, on one line", () => {
  expect(wordsAround("one\ntwo\tThree four", "thr")).toBe("one two Three four");
  const long = `${"before ".repeat(20)}Déjà vu${" after".repeat(40)}`;
  const around = wordsAround(long, "deja");
  expect(around).toStartWith("…before");
  expect(around).toContain("Déjà vu");
  expect(around).toEndWith("…");
  expect(wordsAround("nothing", "x")).toBe("");
});

test("others come first", () => {
  expect(isBusy("some avg10=35.10 avg60=1.00 avg300=0.00 total=1\n", 0, 4)).toBe(true);
  expect(isBusy("some avg10=3.10 avg60=90.00 avg300=0.00 total=1\n", 9, 4)).toBe(false);
  expect(isBusy(null, 5, 4)).toBe(true);
});
