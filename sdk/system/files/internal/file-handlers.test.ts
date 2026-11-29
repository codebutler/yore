import { test, expect } from "bun:test";
import {
  entryFilename,
  matchesOpener,
  appHandlesAsSecondary,
  appFileActions,
} from "./file-handlers.ts";

test("entryFilename prefers origName, then name, then label, lowercased", () => {
  expect(entryFilename({ origName: "Game.ZIP", name: "x", label: "y" })).toBe("game.zip");
  expect(entryFilename({ name: "Doc.PAGE", label: "y" })).toBe("doc.page");
  expect(entryFilename({ label: "Untitled" })).toBe("untitled");
  expect(entryFilename({})).toBe("");
  expect(entryFilename(null)).toBe("");
  expect(entryFilename(undefined)).toBe("");
  expect(entryFilename({ label: { toString: () => "Legacy.ZIP" } })).toBe("legacy.zip");
  expect(entryFilename({ label: {} })).toBe("[object object]");
});

test("string matcher is a type-code match", () => {
  expect(matchesOpener("music", { type: "music" })).toBe(true);
  expect(matchesOpener("music", { type: "image" })).toBe(false);
});

test("object type matcher matches the type code", () => {
  expect(matchesOpener({ type: "file" }, { type: "file" })).toBe(true);
  expect(matchesOpener({ type: "file" }, { type: "music" })).toBe(false);
});

test("ext matcher matches the filename extension, dot optional", () => {
  expect(matchesOpener({ ext: "zip" }, { name: "Game.zip" })).toBe(true);
  expect(matchesOpener({ ext: ".zip" }, { name: "Game.ZIP" })).toBe(true);
  expect(matchesOpener({ ext: "zip" }, { name: "Game.tar" })).toBe(false);
  expect(matchesOpener({ ext: ["zip", "rar"] }, { name: "x.rar" })).toBe(true);
  // No false-positive on a substring that isn't the extension.
  expect(matchesOpener({ ext: "zip" }, { name: "zippy.txt" })).toBe(false);
});

test("ext matcher reads origName over name", () => {
  expect(matchesOpener({ ext: "zip" }, { origName: "Real.zip", name: "blob123" })).toBe(true);
});

test("combined type+ext matcher requires both", () => {
  const m = { type: "file", ext: "zip" };
  expect(matchesOpener(m, { type: "file", name: "g.zip" })).toBe(true);
  expect(matchesOpener(m, { type: "image", name: "g.zip" })).toBe(false);
  expect(matchesOpener(m, { type: "file", name: "g.tar" })).toBe(false);
});

test("under confines an extension action to a folder and its descendants", () => {
  const match = { ext: "ics", under: "/Neighbors" };
  expect(matchesOpener(match, { name: "a.ics", path: "/Neighbors" })).toBe(true);
  expect(matchesOpener(match, { name: "a.ics", path: "/Neighbors/A/Shared/a.ics" })).toBe(true);
  expect(matchesOpener(match, { name: "a.ics", path: "/NeighborsX/a.ics" })).toBe(false);
  expect(matchesOpener(match, { name: "a.ics", path: "/Home/a.ics" })).toBe(false);
  expect(matchesOpener(match, { name: "a.txt", path: "/Neighbors/A/a.txt" })).toBe(false);
});

test("empty / malformed matchers match nothing", () => {
  expect(matchesOpener({}, { type: "file", name: "g.zip" })).toBe(false);
  expect(matchesOpener(null, { type: "file" })).toBe(false);
  expect(matchesOpener("file", null)).toBe(false);
  expect(matchesOpener({ ext: "" }, { name: "g." })).toBe(false);
});

test("appHandlesAsSecondary scans the secondaryOpens list", () => {
  const dosbox = { secondaryOpens: [{ type: "file", ext: ["zip", "exe"] }] };
  expect(appHandlesAsSecondary(dosbox, { type: "file", name: "doom.zip" })).toBe(true);
  expect(appHandlesAsSecondary(dosbox, { type: "file", name: "doom.iso" })).toBe(false);
  expect(appHandlesAsSecondary({}, { type: "file", name: "doom.zip" })).toBe(false);
  expect(appHandlesAsSecondary({ secondaryOpens: ["music"] }, { type: "music" })).toBe(true);
});

test("appFileActions returns matching file-action specs in declaration order", () => {
  const archiver = {
    fileActions: [
      { id: "extract", label: "Extract", match: { type: "file", ext: ["zip", "rar", "sit"] } },
    ],
  };
  const got = appFileActions(archiver, { type: "file", name: "backup.zip" });
  expect(got.map((a) => a.id)).toEqual(["extract"]);
  expect(got[0].label).toBe("Extract");
  // Non-archive file: no action offered.
  expect(appFileActions(archiver, { type: "file", name: "notes.txt" })).toEqual([]);
  // Wrong type (a folder named like an archive) doesn't match.
  expect(appFileActions(archiver, { type: "folder", name: "backup.zip" })).toEqual([]);
});

test("appFileActions supports an array of matchers (any match wins) and no field", () => {
  const app = {
    fileActions: [{ id: "x", label: "X", match: [{ ext: "zip" }, "music"] }],
  };
  expect(appFileActions(app, { type: "file", name: "a.zip" }).map((a) => a.id)).toEqual(["x"]);
  expect(appFileActions(app, { type: "music", name: "song" }).map((a) => a.id)).toEqual(["x"]);
  expect(appFileActions(app, { type: "file", name: "a.png" })).toEqual([]);
  expect(appFileActions({}, { type: "file", name: "a.zip" })).toEqual([]);
  expect(appFileActions(null, { type: "file", name: "a.zip" })).toEqual([]);
});
