import { afterEach, expect, setSystemTime, test } from "bun:test";
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { crc32, deflateRawSync } from "node:zlib";
import { wordsAround } from "./around.ts";
import { askedFolder, createPlaces, isBusy } from "./daemon.ts";
import { createIndexer } from "./indexer.ts";
import { openToRead } from "./open-file.ts";
import { createReader } from "./reader.ts";
import { walkFiles, type SeenFile } from "./walk.ts";
import { openWordsDb, wordsIn } from "./words-db.ts";
import { fileKind, MOST_TEXT, plainText, unmarked, wordsOf } from "./words-of.ts";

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
  expect(plainText(bytes("café").slice(0, -1), true)).toBe("caf");
  expect(await wordsOf("id", bytes("-----BEGIN OPENSSH PRIVATE KEY-----\nabc"), noPdf)).toBeNull();
  expect(await wordsOf("server.key", bytes("abc"), noPdf)).toBeNull();
  const key = "-----BEGIN PRIVATE KEY-----";
  for (const text of [
    `<cert>\n${"MIIC\n".repeat(3000)}</cert>\n<key>\n${key}\nMIIE\n`,
    JSON.stringify({ type: "service_account", private_key: `${key}\nMIIE` }),
  ])
    expect(await wordsOf("a.ovpn.txt", bytes(text), noPdf)).toBeNull();
  // One that only names it has none.
  expect(await wordsOf("a.ts", bytes(`starts("${key}")`), noPdf)).toContain("starts");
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

test("no file has more words than are kept", async () => {
  const pdf = (_: Uint8Array, most: number) => Promise.resolve(`${"a".repeat(most)}\n`);
  for (const [name, holds] of [
    ["a.pdf", ""],
    ["a.txt", "a".repeat(MOST_TEXT + 1)],
  ] as const)
    expect(await wordsOf(name, bytes(holds), pdf)).toHaveLength(MOST_TEXT);
});

test("files are found by the beginnings of their words, the newest first, where they are", () => {
  const path = join(temporary(), "a/words.db");
  let db = openWordsDb(path);
  const put = (name: string, modified: number, words: string | null) => {
    db.put(name, { modified, changed: 1, size: 1 }, words);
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

test("a folder that a link leads to is asked for as the one it is", async () => {
  const top = temporary();
  const home = join(top, "home");
  mkdirSync(join(home, "Desktop"), { recursive: true });
  mkdirSync(join(home, "Documents"));
  mkdirSync(join(top, "elsewhere"));
  symlinkSync(home, join(home, "Desktop/Home"));
  const file = join(home, "Documents/a.txt");
  const ask = async (folder: string) => {
    const asked = await askedFolder(folder, home);
    return asked && [asked.folder, asked.named(file)];
  };
  expect(await ask(join(home, "Desktop/Home"))).toEqual([
    home,
    join(home, "Desktop/Home/Documents/a.txt"),
  ]);
  expect(await ask(join(home, "Desktop/Home/Documents"))).toEqual([
    join(home, "Documents"),
    join(home, "Desktop/Home/Documents/a.txt"),
  ]);
  expect(await ask(home)).toEqual([home, file]);
  expect(await ask(top)).toEqual([home, file]);
  expect(await ask(join(top, "elsewhere"))).toBeNull();
  expect(await ask(join(top, "gone"))).toBeNull();
});

test("a folder whose server is gone is given up, and asked about once", async () => {
  const asked: string[] = [];
  let answers = () => {};
  const placeOf = createPlaces((folder) => {
    asked.push(folder);
    if (!folder.startsWith("/gone")) return Promise.resolve(folder);
    return new Promise((resolve) => {
      answers = () => {
        resolve(folder);
      };
    });
  }, 20);
  const both = [askedFolder("/gone", "/home/a", placeOf), askedFolder("/gone", "/home/a", placeOf)];
  expect(await Promise.all(both)).toEqual([null, null]);
  expect(await askedFolder("/gone", "/home/a", placeOf)).toBeNull();
  expect(await askedFolder("/gone/inside", "/home/a", placeOf)).toBeNull();
  expect(asked).toEqual(["/gone"]);
  // The others are searched meanwhile.
  expect((await askedFolder("/home/a/b", "/home/a", placeOf))?.folder).toBe("/home/a/b");
  // It is back.
  answers();
  await Bun.sleep(0);
  const back = placeOf("/gone");
  answers();
  expect(await back).toBe("/gone");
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
    const held = openToRead(join(home, path), home);
    if (!held) return null;
    const text = readFileSync(held.file, "utf8");
    closeSync(held.file);
    return text;
  };
  expect(read("Documents/a.txt")).toBe("Documents");
  expect(read(".ssh/a.txt")).toBeNull();
  renameSync(join(real, "Documents"), join(real, "Old"));
  symlinkSync(join(real, ".ssh"), join(real, "Documents"));
  expect(read("Documents/a.txt")).toBeNull();
  symlinkSync(join(real, "Old/a.txt"), join(real, "b.txt"));
  expect(read("b.txt")).toBeNull();
  expect(openToRead(join(top, "real/Old/a.txt"), join(real, ".ssh"))).toBeNull();
});

const program = (folder: string, script: string) => {
  const path = join(folder, "program");
  writeFileSync(path, `#!/bin/sh\n${script}\n`);
  chmodSync(path, 0o755);
  return path;
};

test("no file is given the words of another, whatever is in them", async () => {
  const home = temporary();
  const reader = createReader(
    [
      program(
        home,
        `exec "${process.execPath}" -e 'import { runReader } from "${join(import.meta.dir, "reader.ts")}"; await runReader();'`,
      ),
    ],
    home,
  );
  const long = `\u2028third \u2029${"more words ".repeat(80_000)}`;
  const files = { "1.txt": "first", "2.txt": long, "3\u2028.txt": "last\u2028one", "4.txt": "end" };
  for (const [name, text] of Object.entries(files)) writeFileSync(join(home, name), text);
  const read = await Promise.all(Object.keys(files).map((name) => reader.read(join(home, name))));
  expect(read).toEqual(Object.values(files));
  reader.close();
});

test("a reader that answers something else is ended", async () => {
  const home = temporary();
  for (const said of ['[9,"no"]', "words", "[1]", '"words"']) {
    const reader = createReader([program(home, `echo '[0,null]'; echo '${said}'; cat <&3`)], home);
    writeFileSync(join(home, "a.txt"), "words ".repeat(200_000));
    expect(await reader.read(join(home, "a.txt"))).toBeNull();
    reader.close();
  }
});

test("a reader that says more than any file has is ended", async () => {
  const home = temporary();
  writeFileSync(join(home, "a.txt"), "words");
  for (const says of [
    // Without an end, and an answer that is too long.
    "exec head -c 50000000 /dev/zero",
    `printf '[1,"'; head -c 1000001 /dev/zero | tr '\\0' a; echo '"]'; cat <&3`,
  ]) {
    const reader = createReader([program(home, `echo '[0,null]'; ${says}`)], home);
    expect(await reader.read(join(home, "a.txt"))).toBeNull();
    reader.close();
  }
});

test("where the reader cannot be shut in no file is taken for one without words", async () => {
  const home = temporary();
  writeFileSync(join(home, "a.txt"), "words");
  for (const command of [[program(home, "exit 126")], [join(home, "nothing")]]) {
    const reader = createReader(command, home);
    const [began, read] = await Promise.allSettled([
      reader.begin(),
      reader.read(join(home, "a.txt")),
    ]);
    expect(String(began.status === "rejected" && began.reason)).toContain(
      "isn't available on this computer",
    );
    expect(read.status).toBe("rejected");
    // One that is closed only stops.
    reader.close();
    expect(await reader.read(join(home, "a.txt"))).toBeNull();
  }
});

/** Whether the disk has `word`. */
const onDisk = (path: string, word: string) =>
  ["", "-wal"].some((end) => {
    const file = path + end;
    // (The list writes only how a word differs from the one before it.)
    return existsSync(file) && readFileSync(file).includes(word.slice(2));
  });

test("the words of what is gone are erased from the disk", () => {
  const path = join(temporary(), "words.db");
  const db = openWordsDb(path);
  const has = (word: string) => onDisk(path, word);
  for (let i = 0; i < 300; i++) {
    const words = `common word${String(i)} ${i === 7 ? "zebrafinch" : ""}`;
    db.put(`/h/${String(i)}`, { modified: i, changed: 1, size: 1 }, words);
  }
  db.drop("/h/7");
  expect(db.find(["zebrafinch"], "/h", 9)).toEqual([]);
  expect(has("zebrafinch")).toBe(true);
  // Not at once: all of the list is written again for it.
  expect(db.hasToErase()).toBe(false);
  setSystemTime(Date.now() + 25 * 60 * 60 * 1000);
  expect(db.hasToErase()).toBe(true);
  while (db.erase());
  setSystemTime();
  expect([has("zebrafinch"), db.hasToErase()]).toEqual([false, false]);
  expect(db.find(["common"], "/h", 999)).toHaveLength(299);
  db.close();
});

test("what is dropped while words are erased is not forgotten, nor by a new start", () => {
  const path = join(temporary(), "words.db");
  let db = openWordsDb(path);
  const nextDay = () => setSystemTime(Date.now() + 25 * 60 * 60 * 1000);
  // (Enough that it is not erased in one step.)
  db.together(() => {
    for (let i = 0; i < 200; i++) {
      const words = Array.from({ length: 1000 }, (_, n) => `w${String(i * 1000 + n)}`);
      db.put(`/h/${String(i)}`, { modified: i, changed: 1, size: 1 }, words.join(" "));
    }
    db.put("/h/bird", { modified: 1, changed: 1, size: 1 }, "zebrafinch");
  });
  db.drop("/h/8");
  nextDay();
  expect([db.erase(), db.erase()]).toEqual([true, true]);
  db.close();
  db = openWordsDb(path);
  db.drop("/h/bird");
  while (db.erase());
  nextDay();
  expect(db.hasToErase()).toBe(true);
  while (db.erase());
  setSystemTime();
  expect([onDisk(path, "zebrafinch"), db.hasToErase()]).toEqual([false, false]);
  db.close();
});

test("what is new is read, what is gone forgotten, and nothing while it should wait", async () => {
  const db = openWordsDb(join(temporary(), "words.db"));
  let files: SeenFile[] = [
    { path: "/h/a", modified: 1, changed: 1, size: 1 },
    { path: "/h/b", modified: 2, changed: 1, size: 1 },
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
      await Promise.resolve();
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
  files = [{ path: "/h/a", modified: 9, changed: 1, size: 1 }];
  await indexer.look();
  expect(read).toEqual(["/h/b", "/h/a", "/h/a"]);
  expect(db.find(["word"], "/h", 9)).toEqual(["/h/a"]);
  // Who may read it is another now.
  files = [{ path: "/h/a", modified: 9, changed: 2, size: 1 }];
  await indexer.look();
  expect(read).toHaveLength(4);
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
