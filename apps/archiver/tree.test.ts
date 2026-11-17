import { test, expect } from "bun:test";
import {
  segs,
  childrenOf,
  summarize,
  formatSize,
  typeLabel,
  topLevelNames,
  baseNameNoExt,
  entryVisual,
  isRealOsType,
  type ArchiveEntry,
} from "./tree.ts";

function file(name: string, mac?: Partial<ArchiveEntry["mac"]> & { type?: string }): ArchiveEntry {
  return {
    name,
    dir: "",
    path: name,
    mac: mac
      ? { type: mac.type ?? "", creator: "", finderFlags: 0, rsrcLen: mac.rsrcLen ?? 0 }
      : undefined,
  };
}

// A small archive: README at root, src/main.js, src/lib/util.js,
// src/lib/deep/x.bin, docs/guide.md
const entries: ArchiveEntry[] = [
  { name: "README.md", size: 100, dir: "", path: "README.md" },
  { name: "main.js", size: 200, dir: "src", path: "src/main.js" },
  { name: "util.js", size: 300, dir: "src/lib", path: "src/lib/util.js" },
  { name: "x.bin", size: 400, dir: "src/lib/deep", path: "src/lib/deep/x.bin" },
  { name: "guide.md", size: 50, dir: "docs", path: "docs/guide.md" },
];

test("segs splits and cleans folder paths", () => {
  expect(segs("")).toEqual([]);
  expect(segs("/")).toEqual([]);
  expect(segs("src/lib/")).toEqual(["src", "lib"]);
});

test("childrenOf at root lists top folders + root files", () => {
  const { folders, files } = childrenOf(entries, []);
  expect(folders.map((f) => f.name)).toEqual(["docs", "src"]);
  expect(files.map((f) => f.name)).toEqual(["README.md"]);
});

test("folder rollup aggregates count + size beneath it", () => {
  const { folders } = childrenOf(entries, []);
  const src = folders.find((f) => f.name === "src");
  expect(src?.count).toBe(3); // main.js, util.js, x.bin
  expect(src?.size).toBe(900);
});

test("childrenOf descends into a subfolder", () => {
  const { folders, files } = childrenOf(entries, ["src"]);
  expect(folders.map((f) => f.name)).toEqual(["lib"]);
  expect(files.map((f) => f.name)).toEqual(["main.js"]);
});

test("childrenOf at a deep folder", () => {
  const { folders, files } = childrenOf(entries, ["src", "lib"]);
  expect(folders.map((f) => f.name)).toEqual(["deep"]);
  expect(files.map((f) => f.name)).toEqual(["util.js"]);
});

test("a prefix that is not a real folder boundary does not leak", () => {
  // "s" must not match "src/..." — startsWith works on the "s/" prefix only.
  const { folders, files } = childrenOf(entries, ["s"]);
  expect(folders).toEqual([]);
  expect(files).toEqual([]);
});

test("summarize totals the whole archive", () => {
  expect(summarize(entries)).toEqual({ count: 5, size: 1050 });
});

test("formatSize is human readable", () => {
  expect(formatSize(0)).toBe("0 B");
  expect(formatSize(1023)).toBe("1023 B");
  expect(formatSize(1024)).toBe("1.0 KB");
  expect(formatSize(1536)).toBe("1.5 KB");
  expect(formatSize(5 * 1024 * 1024)).toBe("5.0 MB");
});

test("typeLabel from extension", () => {
  expect(typeLabel("README.md")).toBe("MD File");
  expect(typeLabel("noext")).toBe("File");
  expect(typeLabel("a.tar.gz")).toBe("GZ File");
});

test("topLevelNames returns distinct top-level items", () => {
  // The shared fixture has three top-level items: README.md, src/, docs/.
  expect(topLevelNames(entries).sort()).toEqual(["README.md", "docs", "src"]);
});

test("topLevelNames: single wrapping folder → one item (extract alongside)", () => {
  const oneFolder: ArchiveEntry[] = [
    { name: "a.js", size: 1, dir: "proj", path: "proj/a.js" },
    { name: "b.js", size: 1, dir: "proj/lib", path: "proj/lib/b.js" },
  ];
  expect(topLevelNames(oneFolder)).toEqual(["proj"]);
});

test("topLevelNames: single loose file → one item", () => {
  const oneFile: ArchiveEntry[] = [{ name: "only.txt", size: 1, dir: "", path: "only.txt" }];
  expect(topLevelNames(oneFile)).toEqual(["only.txt"]);
});

test("baseNameNoExt strips one extension, defaults to 'archive'", () => {
  expect(baseNameNoExt("backup.zip")).toBe("backup");
  expect(baseNameNoExt("archive.tar.gz")).toBe("archive.tar");
  expect(baseNameNoExt("noext")).toBe("noext");
  expect(baseNameNoExt("")).toBe("archive");
});

test("isRealOsType ignores unset and Finder placeholders", () => {
  expect(isRealOsType("TEXT")).toBe(true);
  expect(isRealOsType("")).toBe(false);
  expect(isRealOsType("????")).toBe(false);
  expect(isRealOsType(undefined)).toBe(false);
});

test("entryVisual picks an icon + label from the extension first", () => {
  expect(entryVisual(file("photo.jpg"))).toEqual({ icon: "image", type: "JPG File" });
  expect(entryVisual(file("notes.txt"))).toEqual({ icon: "file-text", type: "TXT File" });
  expect(entryVisual(file("song.mp3"))).toEqual({ icon: "music", type: "MP3 File" });
  // Unknown extension → generic glyph, extension-derived label.
  expect(entryVisual(file("data.bin"))).toEqual({ icon: "file", type: "BIN File" });
});

test("entryVisual falls back to the classic-Mac OSType when there is no extension", () => {
  // A StuffIt "Test Text" (TEXT) or resource-fork image with a real type.
  expect(entryVisual(file("Test Text", { type: "TEXT" }))).toEqual({
    icon: "file-text",
    type: "Text",
  });
  expect(entryVisual(file("Some Photo", { type: "PICT" }))).toEqual({
    icon: "image",
    type: "Picture",
  });
  expect(entryVisual(file("SimpleText", { type: "APPL" }))).toEqual({
    icon: "apple",
    type: "Application",
  });
  // A real but unmapped OSType is surfaced verbatim rather than a bare "File".
  expect(entryVisual(file("Movie", { type: "SwVd" }))).toEqual({ icon: "file", type: "SwVd" });
  // No extension, no real type → generic file.
  expect(entryVisual(file("Test Image", { type: "????", rsrcLen: 9134 }))).toEqual({
    icon: "file",
    type: "File",
  });
});

test("foreign archive metadata keeps its established string and number coercion", () => {
  expect(baseNameNoExt(null)).toBe("archive");
  expect(baseNameNoExt(42)).toBe("42");
  expect(baseNameNoExt({ toString: () => "Legacy.sit" })).toBe("Legacy");
  expect(segs(null)).toEqual([]);
  expect(segs({ toString: () => "/one/two/" })).toEqual(["one", "two"]);
  expect(formatSize("1024")).toBe("1.0 KB");
  let conversions = 0;
  expect(
    formatSize({
      valueOf() {
        conversions++;
        return 2048;
      },
    }),
  ).toBe("2.0 KB");
  expect(conversions).toBe(1);
});
