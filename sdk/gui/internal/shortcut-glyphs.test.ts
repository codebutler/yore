import { expect, test } from "bun:test";
import { Run } from "../styled-text.ts";
import { shortcutContent } from "./shortcut-glyphs.ts";

/** A part as a short string: the text, or `[icon]` for a glyph. */
const parts = (hint: string) =>
  shortcutContent(hint).map((part) => (part instanceof Run ? part.toString() : part));

test("a Mac hint's key symbols are pixel glyphs; letters stay text", () => {
  expect(parts("⇧⌘Z")).toEqual(["[key-shift]", "[key-command]", "Z"]);
  expect(parts("⌃⌥⇧←")).toEqual(["[key-control]", "[key-option]", "[key-shift]", "[key-left]"]);
  expect(parts("⌘↩")).toEqual(["[key-command]", "[key-return]"]);
});

test("a hint with no key symbols is its text", () => {
  expect(parts("Ctrl+Shift+P")).toEqual(["Ctrl+Shift+P"]);
  expect(parts("F5")).toEqual(["F5"]);
});
