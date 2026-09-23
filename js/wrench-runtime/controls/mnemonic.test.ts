import { expect, test } from "bun:test";
import { captionText, parseMnemonic } from "./mnemonic.ts";

test("the first &x is the access key; && is an ampersand", () => {
  expect(parseMnemonic("&Save")).toEqual({
    parts: [
      { text: "S", underline: true },
      { text: "ave", underline: false },
    ],
    key: "s",
  });
  expect(parseMnemonic("Save &As").key).toBe("a");
  expect(parseMnemonic("Tom && Jerry")).toEqual({
    parts: [{ text: "Tom & Jerry", underline: false }],
    key: null,
  });
  // Later pairs show their letter; a trailing & is kept; "& " is no key.
  expect(captionText("&One &Two&")).toBe("One Two&");
  expect(parseMnemonic("&One &Two").key).toBe("o");
  expect(parseMnemonic("A & B").key).toBeNull();
  expect(captionText("Plain")).toBe("Plain");
});
