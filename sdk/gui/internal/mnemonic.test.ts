import { expect, test } from "bun:test";
import { captionContent, captionText, literalCaption, parseMnemonic } from "./mnemonic.ts";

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
  // Later pairs show their letter; a trailing & is kept.
  expect(captionText("&One &Two&")).toBe("One Two&");
  expect(parseMnemonic("&One &Two").key).toBe("o");
  expect(captionText("Plain")).toBe("Plain");
  expect(parseMnemonic("Page &2").key).toBe("2");
});

test("an & before anything but a letter or digit is shown as written", () => {
  expect(parseMnemonic("Save & Publish")).toEqual({
    parts: [{ text: "Save & Publish", underline: false }],
    key: null,
  });
  expect(captionText("R&-D")).toBe("R&-D");
  expect(captionText("A &")).toBe("A &");
});

test("literalCaption shows a name as written", () => {
  expect(parseMnemonic(literalCaption("R&D notes")).key).toBeNull();
  expect(captionText(literalCaption("R&D && more"))).toBe("R&D && more");
});

test("a caption becomes runs with its key underlined; runs pass through", () => {
  const { content, key } = captionContent("&Open");
  expect(key).toBe("o");
  expect(Array.isArray(content)).toBe(true);
  expect(captionContent("Open")).toEqual({ content: "Open", key: null });
  expect(captionContent("Tom && Jerry")).toEqual({ content: "Tom & Jerry", key: null });
});
