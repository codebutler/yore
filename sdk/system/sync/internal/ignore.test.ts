import { describe, expect, test } from "bun:test";
import { compileSyncIgnore, EMPTY_SYNC_IGNORE, letOut } from "./ignore.ts";

describe(".syncignore pattern matching", () => {
  test("empty or comment-only files ignore nothing", () => {
    expect(EMPTY_SYNC_IGNORE.ruleCount).toBe(0);
    expect(EMPTY_SYNC_IGNORE.isIgnored("notes.txt")).toBe(false);

    const m = compileSyncIgnore("\n# comment\n   \n# another\n");
    expect(m.ruleCount).toBe(0);
    expect(m.isIgnored("notes.txt")).toBe(false);
  });

  test("unanchored basename globs match at any depth", () => {
    const m = compileSyncIgnore("*.tmp\n.DS_Store\n?a.txt\n");
    expect(m.ruleCount).toBe(3);
    expect(m.isIgnored("draft.tmp")).toBe(true);
    expect(m.isIgnored("deep/nested/draft.tmp")).toBe(true);
    expect(m.isIgnored("a/b/.DS_Store")).toBe(true);
    expect(m.isIgnored("xa.txt")).toBe(true);
    expect(m.isIgnored("sub/1a.txt")).toBe(true);
    expect(m.isIgnored("xxa.txt")).toBe(false);
    expect(m.isIgnored("keep.txt")).toBe(false);
  });

  test("directory-only patterns ignore directories and their descendants, not files", () => {
    const m = compileSyncIgnore("node_modules/\nbuild/\n");
    expect(m.isIgnored("node_modules", true)).toBe(true);
    expect(m.isIgnored("node_modules", false)).toBe(false);
    expect(m.isIgnored("node_modules/pkg/index.js", false)).toBe(true);
    expect(m.isIgnored("packages/app/build", true)).toBe(true);
    expect(m.isIgnored("packages/app/build/out.js", false)).toBe(true);
    expect(m.isIgnored("build", false)).toBe(false);
  });

  test("root-anchored patterns (leading or interior slash) match from root only", () => {
    const m = compileSyncIgnore("/secret.txt\ndocs/drafts/*.md\n");
    expect(m.isIgnored("secret.txt")).toBe(true);
    expect(m.isIgnored("sub/secret.txt")).toBe(false);
    expect(m.isIgnored("docs/drafts/wip.md")).toBe(true);
    expect(m.isIgnored("other/docs/drafts/wip.md")).toBe(false);
  });

  test("double-star globs and character classes", () => {
    const m = compileSyncIgnore("**/cache/**\na/**/z.txt\nfile[0-9].bak\n[!a-z].log\n");
    expect(m.isIgnored("cache/x.bin")).toBe(true);
    expect(m.isIgnored("foo/cache/bar/baz.bin")).toBe(true);
    expect(m.isIgnored("a/z.txt")).toBe(true);
    expect(m.isIgnored("a/b/c/z.txt")).toBe(true);
    expect(m.isIgnored("file4.bak")).toBe(true);
    expect(m.isIgnored("filea.bak")).toBe(false);
    expect(m.isIgnored("1.log")).toBe(true);
    expect(m.isIgnored("a.log")).toBe(false);
  });

  test("negation re-includes files unless an ancestor directory is ignored", () => {
    const m = compileSyncIgnore("*.log\n!important.log\nbuild/\n!build/keep.txt\n");
    expect(m.isIgnored("debug.log")).toBe(true);
    expect(m.isIgnored("sub/debug.log")).toBe(true);
    expect(m.isIgnored("important.log")).toBe(false);
    expect(m.isIgnored("sub/important.log")).toBe(false);
    // Ancestor `build/` is ignored, so negation inside it cannot un-ignore.
    expect(m.isIgnored("build/keep.txt")).toBe(true);
  });

  test("escaped leading # / ! and trailing spaces", () => {
    const m = compileSyncIgnore("\\#notes.txt\n\\!bang.txt\nspaced\\ \ntrim.txt   \n");
    expect(m.isIgnored("#notes.txt")).toBe(true);
    expect(m.isIgnored("!bang.txt")).toBe(true);
    expect(m.isIgnored("spaced ")).toBe(true);
    expect(m.isIgnored("trim.txt")).toBe(true);
    expect(m.isIgnored("trim.txt   ")).toBe(false);
  });

  test("names are one where the disk takes them for one", () => {
    expect(compileSyncIgnore("Private/").isIgnored("private/a.txt")).toBe(false);
    expect(compileSyncIgnore("Private/", true).isIgnored("PRIVATE/a.txt")).toBe(true);
    // "é" as one letter, and as "e" with an accent.
    expect(compileSyncIgnore("caf\u00e9.txt").isIgnored("cafe\u0301.txt")).toBe(true);
  });

  test("letOut names the rules by which a list may ignore less", () => {
    // Another order counts as a change: the last rule that fits decides.
    expect(letOut("a\nb/\n", "# more\nb/\nx\na\n")).toEqual(["a"]);
    expect(letOut("a\nb/\n", "a\nx\nb/\nc\n")).toEqual([]);
    expect(letOut("a\n!b\n", "a\n")).toEqual([]);
    expect(letOut("*.log\n", "!x.log\n*.log\n")).toEqual([]);
    expect(letOut("*.log\n", "*.log\n!x.log\n")).toEqual(["!x.log"]);
    expect(letOut("*.log\n", "")).toEqual(["*.log"]);
    expect(letOut("", "!x\n")).toEqual([]);
  });
});
