import { test, expect } from "bun:test";
import {
  pageFormatLabel,
  pageInputLabel,
  pathLabel,
  countDoc,
  wordsLabel,
  charsLabel,
  readTimeLabel,
  sanitizeLinkUrl,
  isAllowedClipartSrc,
} from "./page-model.ts";

test("pathLabel", () => {
  expect(pathLabel("/Home/Documents/Page/Memo.page")).toBe("Memo.page");
  expect(pathLabel(null)).toBe("Page");
  expect(pathLabel("")).toBe("Page");
});

test("countDoc counts words + chars, empty → zero", () => {
  expect(countDoc("")).toEqual({ words: 0, chars: 0 });
  expect(countDoc("   \n ")).toEqual({ words: 0, chars: 0 });
  expect(countDoc("hello world")).toEqual({ words: 2, chars: 11 });
  expect(countDoc("  one   two  three ")).toEqual({ words: 3, chars: 16 });
});

test("label formatters pluralize", () => {
  expect(wordsLabel(1)).toBe("1 word");
  expect(wordsLabel(2)).toBe("2 words");
  expect(charsLabel(1)).toBe("1 char");
  expect(charsLabel(0)).toBe("0 chars");
});

test("readTimeLabel floors sub-minute to <1 min", () => {
  expect(readTimeLabel(10)).toBe("<1 min");
  expect(readTimeLabel(224)).toBe("<1 min"); // 0.996 < 1
  expect(readTimeLabel(225)).toBe("1 min"); // exactly 1.0 → not < 1
  expect(readTimeLabel(600)).toBe("3 min");
});

test("sanitizeLinkUrl allowlist", () => {
  expect(sanitizeLinkUrl("https://example.com")).toBe("https://example.com");
  expect(sanitizeLinkUrl("mailto:a@b.com")).toBe("mailto:a@b.com");
  expect(sanitizeLinkUrl("#anchor")).toBe("#anchor");
  expect(sanitizeLinkUrl("./rel")).toBe("./rel");
  expect(sanitizeLinkUrl("javascript:alert(1)")).toBe(null);
  expect(sanitizeLinkUrl("data:text/html,x")).toBe(null);
  expect(sanitizeLinkUrl("")).toBe(null);
  // custom scheme only passes when the injected predicate accepts it
  expect(sanitizeLinkUrl("buzz:xyz")).toBe(null);
  expect(sanitizeLinkUrl("buzz:xyz", (u) => u.startsWith("buzz:"))).toBe("buzz:xyz");
});

test("isAllowedClipartSrc", () => {
  expect(isAllowedClipartSrc("img/clipart/star.svg")).toBe(true);
  expect(isAllowedClipartSrc("/img/clipart/star.svg")).toBe(true);
  expect(isAllowedClipartSrc("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=")).toBe(true);
  expect(isAllowedClipartSrc("https://evil.com/x.png")).toBe(false);
  expect(isAllowedClipartSrc("data:image/png;base64,AAAA")).toBe(false);
  expect(isAllowedClipartSrc(null)).toBe(false);
});

test("history step names from editor input events and toolbar commands", () => {
  expect(pageInputLabel("insertText")).toBe("Typing");
  expect(pageInputLabel("insertParagraph")).toBe("Typing");
  expect(pageInputLabel("insertCompositionText")).toBe("Typing");
  expect(pageInputLabel("deleteContentBackward")).toBe("Delete");
  expect(pageInputLabel("deleteByCut")).toBe("Cut");
  expect(pageInputLabel("insertFromPaste")).toBe("Paste");
  expect(pageInputLabel("formatBold")).toBe("Bold");
  expect(pageInputLabel("formatJustifyCenter")).toBe("Align");
  expect(pageInputLabel("historyUndo")).toBeNull();
  expect(pageInputLabel("somethingNew")).toBeNull();
  expect(pageFormatLabel("bold")).toBe("Bold");
  expect(pageFormatLabel("justifyCenter")).toBe("Align Center");
  expect(pageFormatLabel("formatBlock")).toBe("Paragraph style");
  expect(pageFormatLabel("undo")).toBe("Format");
});
