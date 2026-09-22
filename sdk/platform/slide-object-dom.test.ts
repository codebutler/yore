import { expect, test } from "bun:test";
import { slideObjectCss } from "./slide-object-dom.ts";

test("Present uses the same object declarations with its original selector scope", () => {
  const author = slideObjectCss();
  const present = slideObjectCss(".slide-present-overlay ");
  expect(present.replaceAll(".slide-present-overlay ", "")).toBe(author);
  const selectors = present.match(/[^{}]+(?=\{)/g) ?? [];
  expect(selectors).toHaveLength(4);
  for (const selector of selectors) expect(selector.trim()).toStartWith(".slide-present-overlay ");
  expect(author).not.toContain("cursor:");
});
