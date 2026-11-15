import { fixturePromise } from "../../../std/testing/promise.ts";
import { required } from "../../../std/testing/required.ts";
import { test, expect, describe } from "bun:test";
import {
  FINDER_INVISIBLE,
  collectExtfsSeed,
  finderFields,
  finfHelperBytes,
  keepsFinderInfo,
  foldExtfsFiles,
  foldExtfsFolders,
  mergeExtfsSeeds,
  type ExtfsSeedEntry,
} from "./basilisk-extfs-seed.ts";

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
const dec = (b: Uint8Array): string => new TextDecoder().decode(b);

/** The engine's 32-byte .finf helper: type, creator, flags, location, rest 0. */
function finf(
  type: string,
  creator: string,
  flags: number,
  loc: [number, number] = [0, 0],
): Uint8Array {
  const b = new Uint8Array(32);
  for (let i = 0; i < 4; i++) {
    b[i] = type.charCodeAt(i);
    b[4 + i] = creator.charCodeAt(i);
  }
  b[8] = flags >> 8;
  b[9] = flags & 0xff;
  b[10] = loc[0] >> 8;
  b[11] = loc[0] & 0xff;
  b[12] = loc[1] >> 8;
  b[13] = loc[1] & 0xff;
  return b;
}

test("walks a synthetic tree into relative seed paths", async () => {
  const tree: Record<string, ExtfsSeedEntry[]> = {
    "/Home/Documents": [
      { path: "/Home/Documents/a.txt", type: "file", name: "a.txt" },
      { path: "/Home/Documents/sub", type: "folder", name: "sub" },
    ],
    "/Home/Documents/sub": [{ path: "/Home/Documents/sub/b.txt", type: "file", name: "b.txt" }],
  };
  const files: Record<string, Uint8Array> = {
    "/Home/Documents/a.txt": enc("A"),
    "/Home/Documents/sub/b.txt": enc("BB"),
  };
  const out = await collectExtfsSeed(
    "/Home/Documents",
    (p: string) => fixturePromise(() => tree[p] ?? []),
    (p: string) => fixturePromise(() => files[p] ?? null),
  );
  expect(out.map((f) => f.relPath).sort()).toEqual(["a.txt", "sub/b.txt"]);
  expect(
    dec(required(out.find((f) => f.relPath === "a.txt")?.bytes, "seed must contain a.txt")),
  ).toBe("A");
});

describe("seed: records become the engine's helpers", () => {
  const tree: Record<string, ExtfsSeedEntry[]> = {
    "/D": [
      {
        path: "/D/Note",
        type: "file",
        name: "Note",
        finder: { macType: "TEXT", macCreator: "ttxt", finderFlags: 0x0400 },
      },
      { path: "/D/plain.txt", type: "file", name: "plain.txt" },
      {
        path: "/D/Teapot.obj",
        type: "file",
        name: "Teapot.obj",
        finder: { macType: "", macCreator: "", finderFlags: 0 },
      },
      { path: "/D/.Mac Invisible Items", type: "folder", name: ".Mac Invisible Items" },
      { path: "/D/sub", type: "folder", name: "sub" },
    ],
    "/D/sub": [
      {
        path: "/D/sub/Pic",
        type: "file",
        name: "Pic",
        finder: { macType: "PICT", macCreator: "ttxt", finderFlags: 0 },
      },
    ],
  };
  const data: Record<string, Uint8Array> = {
    "/D/Note": enc("hello"),
    "/D/plain.txt": enc("x"),
    "/D/Teapot.obj": enc("v"),
    "/D/sub/Pic": enc(""),
  };
  const forks: Record<string, Uint8Array> = {
    "/D/Note": enc("RSRC"),
    "/D/sub/Pic": enc("PICT-RSRC"),
  };

  test("a Mac file seeds its data, a .finf and a .rsrc; a plain one just its data", async () => {
    const out = await collectExtfsSeed(
      "/D",
      (p) => fixturePromise(() => tree[p] ?? []),
      (p) => fixturePromise(() => data[p] ?? null),
      {
        readRsrc: (p) => fixturePromise(() => forks[p] ?? null),
        skip: (p) => p === "/D/.Mac Invisible Items",
      },
    );
    const byPath = Object.fromEntries(out.map((f) => [f.relPath, f.bytes]));
    expect(Object.keys(byPath).sort()).toEqual([
      ".finf/Note",
      ".rsrc/Note",
      "Note",
      "Teapot.obj",
      "plain.txt",
      "sub/.finf/Pic",
      "sub/.rsrc/Pic",
      "sub/Pic",
    ]);
    const note = byPath[".finf/Note"];
    expect(note.length).toBe(32);
    expect(dec(note.subarray(0, 8))).toBe("TEXTttxt");
    expect((note[8] << 8) | note[9]).toBe(0x0400); // kHasBeenInited clear: the Finder places it
    expect([...note.subarray(10, 14)]).toEqual([0xff, 0xff, 0xff, 0xff]);
    expect(dec(byPath[".rsrc/Note"])).toBe("RSRC");
    // A resource-only file still seeds its (empty) data file.
    expect(byPath["sub/Pic"].length).toBe(0);
  });

  test("a record's helpers replace an older run's loose ones; a loose one still seeds", async () => {
    const old: Record<string, ExtfsSeedEntry[]> = {
      "/O": [
        { path: "/O/.finf", type: "folder", name: ".finf" },
        {
          path: "/O/Note",
          type: "file",
          name: "Note",
          finder: { macType: "TEXT", macCreator: "ttxt", finderFlags: 0 },
        },
        { path: "/O/Old", type: "file", name: "Old" },
      ],
      "/O/.finf": [
        { path: "/O/.finf/Note", type: "file", name: "Note" },
        { path: "/O/.finf/Old", type: "file", name: "Old" },
      ],
    };
    const bytes: Record<string, Uint8Array> = {
      "/O/Note": enc("n"),
      "/O/Old": enc("o"),
      "/O/.finf/Note": finf("ttro", "ttxt", 0),
      "/O/.finf/Old": finf("APPL", "????", 0),
    };
    const out = await collectExtfsSeed(
      "/O",
      (p) => fixturePromise(() => old[p] ?? []),
      (p) => fixturePromise(() => bytes[p] ?? null),
    );
    const byPath = Object.fromEntries(out.map((f) => [f.relPath, f.bytes]));
    expect(dec(byPath[".finf/Note"].subarray(0, 4))).toBe("TEXT");
    expect(dec(byPath[".finf/Old"].subarray(0, 4))).toBe("APPL");
    expect(out.filter((f) => f.relPath === ".finf/Note").length).toBe(1);
  });

  test("an invisible file with blank codes still carries its flag", () => {
    const b = finfHelperBytes({ macType: "", macCreator: "", finderFlags: FINDER_INVISIBLE });
    expect((b[8] << 8) | b[9]).toBe(FINDER_INVISIBLE);
  });
});

describe("flush: the engine's files fold into documents", () => {
  const files = [
    { relPath: "Read Me", bytes: enc("text") },
    { relPath: ".finf/Read Me", bytes: finf("ttro", "ttxt", 0x0100, [52, 0]) },
    { relPath: ".rsrc/Read Me", bytes: enc("styl") },
    { relPath: "AppleShare PDS", bytes: new Uint8Array(16384) },
    { relPath: ".finf/AppleShare PDS", bytes: finf("BTFL", "pds ", 0x7000, [-1, -1]) },
    { relPath: ".rsrc/AppleShare PDS", bytes: new Uint8Array(822) },
    // The Finder's Desktop file: an empty host file and a resource fork.
    { relPath: "Desktop", bytes: new Uint8Array(0) },
    { relPath: ".finf/Desktop", bytes: finf("FNDR", "ERIK", 0x4100, [-1, -1]) },
    { relPath: ".rsrc/Desktop", bytes: new Uint8Array(26904) },
    // A plain host file the Finder stamped with a zero type.
    { relPath: "Teapot.obj", bytes: enc("v") },
    { relPath: ".finf/Teapot.obj", bytes: finf("\0\0\0\0", "\0\0\0\0", 0x0100, [0, 128]) },
    // An invisible folder and a file in it; a visible folder and its file.
    { relPath: "Trash/old", bytes: enc("o") },
    { relPath: ".finf/Trash", bytes: finf("\0\0\0\0", "\0\0\0\0", 0x4000) },
    { relPath: "Work/Plan", bytes: enc("p") },
    { relPath: ".finf/Work", bytes: finf("\0\0\0\0", "\0\0\0\0", 0x0100) },
    { relPath: "Work/.finf/Plan", bytes: finf("TEXT", "ttxt", 0x0100) },
    // An orphan helper (its file is gone) and an empty file.
    { relPath: ".rsrc/Gone", bytes: new Uint8Array(0) },
    { relPath: "empty", bytes: new Uint8Array(0) },
  ];
  const dirs = [".finf", ".rsrc", "Trash", "Work", "Work/.finf"];
  const docs = foldExtfsFiles(files, dirs);
  const by = Object.fromEntries(docs.map((d) => [d.relPath, d]));

  test("no helper becomes a document", () => {
    expect(docs.map((d) => d.relPath)).toEqual([
      "AppleShare PDS",
      "Desktop",
      "Read Me",
      "Teapot.obj",
      "Trash/old",
      "Work/Plan",
      "empty",
    ]);
  });

  test("an ordinary Mac file keeps its fork and Finder info, visibly", () => {
    const d = by["Read Me"];
    expect(d.invisible).toBe(false);
    expect(dec(d.data)).toBe("text");
    expect(dec(d.rsrc)).toBe("styl");
    expect(finderFields(d.finder)).toEqual({ macType: "ttro", macCreator: "ttxt", finderFlags: 0 });
    expect(by["Work/Plan"].finder.macType).toBe("TEXT");
    expect(by["Work/Plan"].invisible).toBe(false);
  });

  test("invisibility is the Finder flag, the file's own or a folder's", () => {
    expect(by["AppleShare PDS"].invisible).toBe(true);
    expect(by["Desktop"].invisible).toBe(true);
    expect(by["Trash/old"].invisible).toBe(true);
    expect(by["Teapot.obj"].invisible).toBe(false);
    expect(by["empty"].invisible).toBe(false);
  });

  test("a resource-only file is a record with an empty body", () => {
    expect(by["Desktop"].data.length).toBe(0);
    expect(by["Desktop"].rsrc.length).toBe(26904);
    expect(finderFields(by["Desktop"].finder)).toEqual({
      macType: "FNDR",
      macCreator: "ERIK",
      finderFlags: 0x4000,
    });
  });

  test("only a Mac file keeps its Finder info as Mac fields", () => {
    const pdf = foldExtfsFiles(
      [
        { relPath: "Guide.pdf", bytes: enc("%PDF") },
        { relPath: ".finf/Guide.pdf", bytes: finf("PDF ", "CARO", 0x0100) },
      ],
      [".finf"],
    )[0];
    // A host PDF the Finder stamped with its extension's type stays a PDF…
    expect(keepsFinderInfo(pdf, { exists: true, macFields: false })).toBe(false);
    // …while a file the Mac made, or one already a Mac file, keeps it.
    expect(keepsFinderInfo(pdf, { exists: false, macFields: false })).toBe(true);
    expect(keepsFinderInfo(pdf, { exists: true, macFields: true })).toBe(true);
    // A resource fork or the invisible flag make it a Mac file.
    expect(keepsFinderInfo(by["Read Me"], { exists: true, macFields: false })).toBe(true);
    expect(keepsFinderInfo(by["Desktop"], { exists: true, macFields: false })).toBe(true);
  });

  test("a zero type is not kept; an empty fork is none", () => {
    expect(finderFields(by["Teapot.obj"].finder)).toEqual({});
    expect(by["Teapot.obj"].rsrc).toBeNull();
    expect(finderFields(null)).toEqual({});
  });

  test("a document's name is never taken for a rule (an invisible flag is)", () => {
    const named = foldExtfsFiles([{ relPath: "AppleShare PDS", bytes: enc("mine") }], []);
    expect(named[0].invisible).toBe(false);
  });
});

test("round trip: what the seed writes, the flush folds back unchanged", async () => {
  const tree: Record<string, ExtfsSeedEntry[]> = {
    "/D": [
      {
        path: "/D/Letter",
        type: "file",
        name: "Letter",
        finder: { macType: "TEXT", macCreator: "ttxt", finderFlags: 0x0400 },
      },
    ],
  };
  const seed = await collectExtfsSeed(
    "/D",
    (p) => fixturePromise(() => tree[p] ?? []),
    () => fixturePromise(() => enc("Dear")),
    { readRsrc: () => fixturePromise(() => enc("styl")) },
  );
  const [doc] = foldExtfsFiles(seed, [".finf", ".rsrc"]);
  expect(doc.relPath).toBe("Letter");
  expect(dec(doc.data)).toBe("Dear");
  expect(dec(doc.rsrc)).toBe("styl");
  expect(finderFields(doc.finder)).toEqual({
    macType: "TEXT",
    macCreator: "ttxt",
    finderFlags: 0x0400,
  });
});

describe("a file is seeded whole or not at all", () => {
  const tree: Record<string, ExtfsSeedEntry[]> = {
    "/D": [{ path: "/D/F", type: "file", name: "F" }],
  };
  test("a resource fork over the cap leaves the file out", async () => {
    const out = await collectExtfsSeed(
      "/D",
      (p) => fixturePromise(() => tree[p] ?? []),
      () => fixturePromise(() => enc("data")),
      { maxFileBytes: 8, readRsrc: () => fixturePromise(() => new Uint8Array(9)) },
    );
    expect(out).toEqual([]);
  });
  test("a fork that cannot be read leaves the file out", async () => {
    const out = await collectExtfsSeed(
      "/D",
      (p) => fixturePromise(() => tree[p] ?? []),
      () => fixturePromise(() => enc("data")),
      {
        readRsrc: () => Promise.reject(new Error("io")),
      },
    );
    expect(out).toEqual([]);
  });
});

test("an invisible folder stays invisible across flush → records → seed → flush", async () => {
  // Boot 1: the Mac has an invisible folder with a file in it.
  const first = [
    { relPath: "Trash/old", bytes: enc("o") },
    { relPath: ".finf/Trash", bytes: finf("\0\0\0\0", "\0\0\0\0", 0x4100) },
    { relPath: "Note", bytes: enc("n") },
  ];
  const dirs1 = [".finf", "Trash"];
  const docs1 = foldExtfsFiles(first, dirs1);
  expect(docs1.find((d) => d.relPath === "Trash/old").invisible).toBe(true);
  const folders1 = foldExtfsFolders(first, dirs1);
  expect(folders1).toEqual([{ relPath: "Trash", finderFlags: 0x4000 }]);

  // What the flush stores in the hidden folder, as records the seed walks.
  const hiddenTree: Record<string, ExtfsSeedEntry[]> = {
    "/H": [
      {
        path: "/H/Trash",
        type: "folder",
        name: "Trash",
        finder: { macType: "", macCreator: "", finderFlags: 0x4000 },
      },
    ],
    "/H/Trash": [{ path: "/H/Trash/old", type: "file", name: "old" }],
  };
  const seed = await collectExtfsSeed(
    "/H",
    (p) => fixturePromise(() => hiddenTree[p] ?? []),
    () => fixturePromise(() => enc("o")),
  );
  const helper = seed.find((f) => f.relPath === ".finf/Trash");
  expect(helper).toBeDefined();
  expect((helper.bytes[8] << 8) | helper.bytes[9]).toBe(0x4000);

  // Boot 2: the engine hands back what it was seeded; the file is still the Mac's.
  const docs2 = foldExtfsFiles(seed, ["Trash", ".finf"]);
  expect(docs2.find((d) => d.relPath === "Trash/old").invisible).toBe(true);
});

describe("merging the hidden folder into the seed", () => {
  test("hidden files go back to their place and win over an older visible copy", () => {
    const visible = [
      { relPath: "Letter", bytes: enc("v") },
      { relPath: "AppleShare PDS", bytes: enc("old") },
      { relPath: ".finf/AppleShare PDS", bytes: enc("old-finf") },
      { relPath: ".rsrc/AppleShare PDS", bytes: enc("old-rsrc") },
    ];
    const hidden = [
      { relPath: "AppleShare PDS", bytes: enc("new") },
      { relPath: ".finf/AppleShare PDS", bytes: enc("new-finf") },
    ];
    const out = Object.fromEntries(
      mergeExtfsSeeds(visible, hidden).map((f) => [f.relPath, dec(f.bytes)]),
    );
    expect(out).toEqual({
      Letter: "v",
      "AppleShare PDS": "new",
      ".finf/AppleShare PDS": "new-finf",
    });
  });
});
