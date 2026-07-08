import { describe, expect, test } from "bun:test";
import { splitSpeechChunks } from "./chunk.js";

describe("splitSpeechChunks", () => {
  test("empty / whitespace-only → no chunks", () => {
    expect(splitSpeechChunks("")).toEqual([]);
    expect(splitSpeechChunks("   \n\n  ")).toEqual([]);
  });

  test("short text is one chunk", () => {
    expect(splitSpeechChunks("Hello there.")).toEqual(["Hello there."]);
  });

  test("sentences pack up to maxLen, then split", () => {
    const chunks = splitSpeechChunks("One two. Three four. Five six.", 20);
    expect(chunks).toEqual(["One two. Three four.", "Five six."]);
  });

  test("paragraph breaks always split", () => {
    expect(splitSpeechChunks("First para.\n\nSecond para.", 200)).toEqual([
      "First para.",
      "Second para.",
    ]);
  });

  test("single newlines collapse to spaces within a paragraph", () => {
    expect(splitSpeechChunks("line one\nline two.", 200)).toEqual(["line one line two."]);
  });

  test("overlong sentence hard-splits on word boundaries", () => {
    const chunks = splitSpeechChunks("aaa bbb ccc ddd eee", 7);
    expect(chunks).toEqual(["aaa bbb", "ccc ddd", "eee"]);
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(7);
  });

  test("an unbroken word longer than maxLen is kept whole", () => {
    expect(splitSpeechChunks("supercalifragilistic", 5)).toEqual(["supercalifragilistic"]);
  });

  test("abbreviation-free ordering is preserved", () => {
    const text = "A. B! C? D… E.";
    expect(splitSpeechChunks(text, 4)).toEqual(["A.", "B!", "C?", "D…", "E."]);
  });

  test("everything comes back trimmed and non-empty", () => {
    const chunks = splitSpeechChunks("  Hi.   \n\n  Yo!  ", 200);
    expect(chunks).toEqual(["Hi.", "Yo!"]);
  });
});
