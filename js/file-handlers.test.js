// @ts-nocheck
import { test, expect } from "bun:test";
import {
  entryFilename,
  matchesOpener,
  appHandlesAsSecondary,
} from "./file-handlers.js";

test("entryFilename prefers origName, then name, then label, lowercased", () => {
  expect(entryFilename({ origName: "Game.ZIP", name: "x", label: "y" })).toBe("game.zip");
  expect(entryFilename({ name: "Doc.PAGE", label: "y" })).toBe("doc.page");
  expect(entryFilename({ label: "Untitled" })).toBe("untitled");
  expect(entryFilename({})).toBe("");
  expect(entryFilename(null)).toBe("");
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
