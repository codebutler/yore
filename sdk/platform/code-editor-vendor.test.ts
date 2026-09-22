import { expect, test } from "bun:test";
import { bareWordCompletionFrom } from "./code-editor-vendor.ts";

test("explicit completion on an empty prefix starts at the cursor", () => {
  expect(bareWordCompletionFrom(null, 4, true)).toBe(4);
  expect(bareWordCompletionFrom({ from: 4, to: 4 }, 4, true)).toBe(4);
});

test("an empty prefix without an explicit trigger offers nothing", () => {
  expect(bareWordCompletionFrom(null, 4, false)).toBeNull();
  expect(bareWordCompletionFrom({ from: 4, to: 4 }, 4, false)).toBeNull();
});

test("a typed prefix completes over that word", () => {
  expect(bareWordCompletionFrom({ from: 2, to: 6 }, 6, false)).toBe(2);
  expect(bareWordCompletionFrom({ from: 2, to: 6 }, 6, true)).toBe(2);
});
