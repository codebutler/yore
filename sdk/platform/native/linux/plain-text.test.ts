import { expect, test } from "bun:test";
import { plainText } from "./plain-text.ts";

test("a text is one line, with nothing in it that moves what is around it", () => {
  expect(plainText("  One\r\n\n\ttwo\u2028three\u0085 four ", 99)).toBe("One two three four");
  expect(plainText("a\u202eb\u2066c\u200ed\ufeffe\u0007", 99)).toBe("abcde");
  expect(plainText("می\u200cخواهم", 99)).toBe("می\u200cخواهم");
});

test("a long one is cut between characters", () => {
  expect(plainText("😀".repeat(9), 4)).toBe("😀😀😀😀…");
  expect(plainText("four", 4)).toBe("four");
  // What cannot be seen fills it up to the middle of the last.
  expect(plainText(`Mute${"\u200b".repeat(27)}😀`, 4)).toBe("Mute");
  expect(plainText("\n".repeat(100_000), 4)).toBe("");
});
