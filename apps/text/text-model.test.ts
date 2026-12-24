import { test, expect } from "bun:test";
import {
  pathLabel,
  previewKindForPath,
  languageForPath,
  statusCounts,
  lineColLabel,
  wordsLabel,
  charsLabel,
  linesFit,
  LONG_LINE_LIMIT_UNITS,
  LONG_LINES_LIMIT_UNITS,
  markdownPreviewNotice,
  MARKDOWN_AUTO_PREVIEW_LIMIT_BYTES,
} from "./text-model.ts";

test("pathLabel takes the basename, falls back to 'Text'", () => {
  expect(pathLabel("/Home/Documents/notes.md")).toBe("notes.md");
  expect(pathLabel("/Home/a/b/README")).toBe("README");
  expect(pathLabel("")).toBe("Text");
  expect(pathLabel(null)).toBe("Text");
});

test("previewKindForPath keys off the extension (path or bare name)", () => {
  expect(previewKindForPath("/x/notes.md")).toBe("md");
  expect(previewKindForPath("notes.MD")).toBe("md"); // case-insensitive
  expect(previewKindForPath("page.html")).toBe("html");
  expect(previewKindForPath("readme.txt")).toBe(null);
  expect(previewKindForPath("")).toBe(null);
  expect(previewKindForPath(null)).toBe(null);
});

test("languageForPath mirrors the preview kind", () => {
  expect(languageForPath("a.md")).toBe("markdown");
  expect(languageForPath("a.html")).toBe("html");
  expect(languageForPath("a.txt")).toBe(null);
  expect(languageForPath("prefs.JSON")).toBe("json");
  expect(languageForPath("hello.wren")).toBe("wren");
});

test("statusCounts counts words + chars, keeps the caret", () => {
  const c = statusCounts("Hello toolkit Text. This is a plain draft.", 1, 43);
  expect(c).toEqual({ line: 1, col: 43, words: 8, chars: 42 });
  const empty = statusCounts("", 1, 1);
  expect(empty.words).toBe(0);
  expect(empty.chars).toBe(0);
  // Whitespace-only is zero words but real chars.
  const ws = statusCounts("   \n ", 2, 2);
  expect(ws.words).toBe(0);
  expect(ws.chars).toBe(5);
});

test("count labels pluralize", () => {
  expect(lineColLabel(statusCounts("x", 3, 5))).toBe("Line 3, Col 5");
  expect(wordsLabel(statusCounts("one", 1, 1))).toBe("1 word");
  expect(wordsLabel(statusCounts("one two", 1, 1))).toBe("2 words");
  expect(charsLabel(statusCounts("x", 1, 1))).toBe("1 char");
  expect(charsLabel(statusCounts("xy", 1, 1))).toBe("2 chars");
  const large = statusCounts("word ".repeat(30_000), 4, 2);
  expect(large.words).toBeNull();
  expect(wordsLabel(large)).toBe("Word count paused");
});

test("large and binary Markdown starts with preview off but ordinary Markdown does not", () => {
  expect(markdownPreviewNotice("# Notes\n\nSome prose.\n")).toBeNull();
  expect(markdownPreviewNotice("a".repeat(MARKDOWN_AUTO_PREVIEW_LIMIT_BYTES))).toBeNull();
  expect(markdownPreviewNotice("a".repeat(MARKDOWN_AUTO_PREVIEW_LIMIT_BYTES + 1))).toContain(
    "large",
  );
  expect(markdownPreviewNotice("界".repeat(175_000))).toContain("large");
  expect(markdownPreviewNotice("# Notes\u0000data")).toContain("does not look like text");
  expect(markdownPreviewNotice("a".repeat(9000) + "\ufffd" + "b".repeat(9000))).toBeNull();
  expect(markdownPreviewNotice("a".repeat(2047) + "😀界" + "b".repeat(2047))).toBeNull();
  expect(markdownPreviewNotice("# Notes\fNew page")).toBeNull();
  expect(markdownPreviewNotice("# Notes\n\nA tab\tand a line.\n")).toBeNull();
});

test("only lines that are too long keep a file out, however large it is", () => {
  const limit = LONG_LINE_LIMIT_UNITS;
  expect(linesFit("a".repeat(limit))).toBe(true);
  expect(linesFit("a".repeat(limit + 1))).toBe(false);
  expect(linesFit("short\n" + "a".repeat(limit + 1) + "\nshort\n")).toBe(false);
  // Several long ones may show together.
  const together = LONG_LINES_LIMIT_UNITS / limit;
  expect(together).toBeGreaterThan(1);
  expect(linesFit(("a".repeat(limit) + "\n").repeat(together))).toBe(true);
  expect(linesFit(("a".repeat(limit) + "\n").repeat(together + 1))).toBe(false);
  // A tab is drawn as up to four spaces.
  expect(linesFit("\t".repeat(limit / 4))).toBe(true);
  expect(linesFit("\t".repeat(limit / 4 + 1))).toBe(false);
  expect(linesFit("a\t".repeat(limit / 4))).toBe(false);
  // Ordinary lines, whatever ends them.
  for (const end of ["\n", "\r\n", "\r"])
    expect(linesFit(("a".repeat(120) + end).repeat(40_000))).toBe(true);
});
