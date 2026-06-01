import { test, expect } from "bun:test";
import {
  basename,
  dirname,
  draftsDir,
  documentsDir,
  isDraftPath,
  nextDraftName,
  recentsKey,
  addRecent,
  cleanDocumentName,
  RECENTS_LIMIT,
} from "./documents-util.ts";

test("draftsDir / documentsDir build the per-app roots", () => {
  expect(draftsDir("Text")).toBe("/Home/Library/Text/Drafts");
  expect(documentsDir("Text")).toBe("/Home/Documents/Text");
});

test("basename / dirname", () => {
  expect(basename("/Home/Documents/Text/Notes.txt")).toBe("Notes.txt");
  expect(dirname("/Home/Documents/Text/Notes.txt")).toBe("/Home/Documents/Text");
  expect(dirname("/Home")).toBe("/");
  expect(basename("")).toBe("");
});

test("isDraftPath: only paths inside the app's Drafts dir count", () => {
  expect(isDraftPath("Text", "/Home/Library/Text/Drafts/Draft")).toBe(true);
  expect(isDraftPath("Text", "/Home/Library/Text/Drafts/Draft 2")).toBe(true);
  // promoted out of drafts → not a draft
  expect(isDraftPath("Text", "/Home/Documents/Text/Notes.txt")).toBe(false);
  // another app's drafts dir doesn't count
  expect(isDraftPath("Text", "/Home/Library/Page/Drafts/Draft")).toBe(false);
  // the dir itself (no trailing file) is not a draft path
  expect(isDraftPath("Text", "/Home/Library/Text/Drafts")).toBe(false);
  expect(isDraftPath("Text", null)).toBe(false);
  expect(isDraftPath("", "/Home/Library/Text/Drafts/Draft")).toBe(false);
});

test("nextDraftName: first is 'Draft', then 'Draft 2', 'Draft 3', …", () => {
  expect(nextDraftName([])).toBe("Draft");
  expect(nextDraftName(["Draft"])).toBe("Draft 2");
  expect(nextDraftName(["Draft", "Draft 2"])).toBe("Draft 3");
});

test("nextDraftName: reclaims a gap left by a deleted draft", () => {
  // Draft 2 was deleted while Draft and Draft 3 remain → reuse 'Draft 2'.
  expect(nextDraftName(["Draft", "Draft 3"])).toBe("Draft 2");
  // 'Draft' deleted, 'Draft 2' present → reuse 'Draft'.
  expect(nextDraftName(["Draft 2", "Draft 3"])).toBe("Draft");
});

test("nextDraftName: ignores unrelated names in the dir", () => {
  expect(nextDraftName(["Notes.txt", "Shopping"])).toBe("Draft");
});

test("recentsKey is namespaced per app", () => {
  expect(recentsKey("Text")).toBe("cb.document.recents:Text");
  expect(recentsKey("Page")).toBe("cb.document.recents:Page");
});

test("addRecent: dedupes, moves to front, caps at the limit", () => {
  expect(addRecent([], "/a")).toEqual(["/a"]);
  // existing entry moves to front (no duplicate)
  expect(addRecent(["/a", "/b", "/c"], "/c")).toEqual(["/c", "/a", "/b"]);
  // brand new entry prepends
  expect(addRecent(["/a", "/b"], "/z")).toEqual(["/z", "/a", "/b"]);
});

test("addRecent: caps the list at RECENTS_LIMIT (newest kept)", () => {
  const full = Array.from({ length: RECENTS_LIMIT }, (_, i) => `/f${i}`);
  const out = addRecent(full, "/new");
  expect(out.length).toBe(RECENTS_LIMIT);
  expect(out[0]).toBe("/new");
  expect(out).not.toContain(`/f${RECENTS_LIMIT - 1}`); // oldest dropped
});

test("addRecent does not mutate its input", () => {
  const input = ["/a", "/b"];
  addRecent(input, "/c");
  expect(input).toEqual(["/a", "/b"]);
});

test("cleanDocumentName: trims, rejects empty / slash-bearing names", () => {
  expect(cleanDocumentName("  Notes  ")).toBe("Notes");
  expect(cleanDocumentName("")).toBe(null);
  expect(cleanDocumentName("   ")).toBe(null);
  expect(cleanDocumentName("a/b")).toBe(null);
  expect(cleanDocumentName(null)).toBe(null);
});
