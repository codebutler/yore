import { expect, test } from "bun:test";
import { entryType, isRealOsType } from "./entry-type.ts";
import { folderNameFor, safeSegments, topLevelNames } from "./extract.ts";
import type { ArchiveEntry } from "../../archive.ts";

const at = (path: string): ArchiveEntry => ({
  name: path.slice(path.lastIndexOf("/") + 1),
  dir: path.slice(0, Math.max(0, path.lastIndexOf("/"))),
  path,
  size: 1,
  mtime: 0,
  glyph: "file",
  typeName: "File",
});

test("isRealOsType ignores unset and Finder placeholders", () => {
  expect(isRealOsType("TEXT")).toBe(true);
  expect(isRealOsType("")).toBe(false);
  expect(isRealOsType("????")).toBe(false);
  expect(isRealOsType(undefined)).toBe(false);
});

test("entryType goes by the extension first", () => {
  expect(entryType("photo.jpg")).toEqual({ glyph: "image", typeName: "JPG File" });
  expect(entryType("notes.txt", "PICT")).toEqual({ glyph: "file-text", typeName: "TXT File" });
  expect(entryType("song.mp3")).toEqual({ glyph: "music", typeName: "MP3 File" });
  // An unknown extension gets the plain glyph; so does one Object has a member for.
  expect(entryType("data.bin")).toEqual({ glyph: "file", typeName: "BIN File" });
  expect(entryType("a.constructor")).toEqual({ glyph: "file", typeName: "CONSTRUCTOR File" });
});

test("entryType falls back to the classic Mac type when there is no extension", () => {
  expect(entryType("Test Text", "TEXT")).toEqual({ glyph: "file-text", typeName: "Text" });
  expect(entryType("Some Photo", "PICT")).toEqual({ glyph: "image", typeName: "Picture" });
  expect(entryType("SimpleText", "APPL")).toEqual({ glyph: "apple", typeName: "Application" });
  // A real type nothing knows is shown as it is, not as a bare "File".
  expect(entryType("Movie", "SwVd")).toEqual({ glyph: "file", typeName: "SwVd" });
  expect(entryType("Test Image", "????")).toEqual({ glyph: "file", typeName: "File" });
});

test("safeSegments keeps every entry inside the folder", () => {
  expect(safeSegments("a/b.txt")).toEqual(["a", "b.txt"]);
  expect(safeSegments("/etc//./passwd")).toEqual(["etc", "passwd"]);
  expect(safeSegments("../a")).toBeNull();
  expect(safeSegments("a/../../b")).toBeNull();
  expect(safeSegments("a/..")).toBeNull();
  expect(safeSegments("")).toBeNull();
});

test("topLevelNames gives each top item once", () => {
  expect(topLevelNames(["README.md", "src/main.js", "src/lib/x.bin"].map(at))).toEqual([
    "README.md",
    "src",
  ]);
  expect(topLevelNames(["proj/a.js", "proj/lib/b.js"].map(at))).toEqual(["proj"]);
  expect(topLevelNames(["only.txt"].map(at))).toEqual(["only.txt"]);
  // One that would climb out is never written, so it is no top item.
  expect(topLevelNames(["proj/a.js", "../out.txt"].map(at))).toEqual(["proj"]);
});

test("folderNameFor takes one extension off, and never names a dot folder", () => {
  expect(folderNameFor("/Home/backup.zip")).toBe("backup");
  expect(folderNameFor("/Home/archive.tar.gz")).toBe("archive.tar");
  expect(folderNameFor("/Home/noext")).toBe("noext");
  expect(folderNameFor("/Home/.zip")).toBe("archive");
  expect(folderNameFor("/Home/..zip")).toBe("archive");
});
