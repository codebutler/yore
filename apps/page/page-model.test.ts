import { test, expect } from "bun:test";
import {
  pageFormatLabel,
  pageInputLabel,
  pathLabel,
  countDoc,
  pageCountSnapshot,
  pageCountInserted,
  pageCountDeleted,
  wordsLabel,
  charsLabel,
  readTimeLabel,
  sanitizeLinkUrl,
  isAllowedClipartSrc,
  dropLabel,
  dropMarkup,
  pictureMimeOf,
  PICTURE_MAX_BYTES,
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

test("plain typing updates large Page counts from the caret without rendering its text", () => {
  const large = "x".repeat(1_000_000);
  const initial = pageCountSnapshot(large, `${large}\n`);
  const inserted = pageCountInserted(initial, `${large}q\n`, "q", large.length + 1);
  expect(inserted).toMatchObject({ words: 1, chars: large.length + 1, last: large.length + 1 });
  expect(pageCountInserted(initial, `${large} \n`, " ", large.length + 1)).toBeNull();
  expect(
    pageCountDeleted(initial, `${large.slice(0, -1)}\n`, "deleteContentBackward", large.length - 1),
  ).toMatchObject({
    words: 1,
    chars: large.length - 1,
  });

  const blocks = pageCountSnapshot("alpha\n\nbeta", "alpha\nbeta\n");
  expect(pageCountInserted(blocks, "alpha\nbeta!\n", "!", 11)).toMatchObject({
    words: 2,
    chars: 12,
  });
  expect(pageCountInserted(blocks, "alpha\nbeta \n", " ", 11)).toBeNull();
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

test("a dropped image is a picture, anything else a link", () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  expect(pictureMimeOf(png)).toBe("image/png");
  expect(pictureMimeOf(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
  expect(pictureMimeOf(new TextEncoder().encode("GIF89a"))).toBe("image/gif");
  expect(pictureMimeOf(new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 "))).toBe("image/webp");
  expect(pictureMimeOf(new TextEncoder().encode("<svg/>"))).toBeNull();

  const picture = dropMarkup({ path: "/Home/Desktop/a <b>.png", bytes: png });
  expect(picture.kind).toBe("picture");
  expect(picture.markup).toBe(
    `<img src="data:image/png;base64,${btoa(String.fromCharCode(...png))}" alt="a &lt;b&gt;.png"` +
      ' class="picture">',
  );
  // A name that says image is not trusted; the bytes say what it is.
  expect(dropMarkup({ path: "/Home/fake.png", bytes: new TextEncoder().encode("hi") })).toEqual({
    kind: "link",
    markup: '<a href="file:///Home/fake.png">fake.png</a>',
  });
  expect(dropMarkup({ path: "/Home/Documents/My Notes & Co.txt", bytes: null })).toEqual({
    kind: "link",
    markup: '<a href="file:///Home/Documents/My%20Notes%20%26%20Co.txt">My Notes &amp; Co.txt</a>',
  });
  const huge = new Uint8Array(PICTURE_MAX_BYTES + 1);
  huge.set(png);
  expect(dropMarkup({ path: "/Home/big.png", bytes: huge }).kind).toBe("link");
});

test("a drop's step name", () => {
  expect(dropLabel(["picture"])).toBe("Drop Picture");
  expect(dropLabel(["link"])).toBe("Drop File");
  expect(dropLabel(["picture", "picture"])).toBe("Drop Pictures");
  expect(dropLabel(["picture", "link"])).toBe("Drop Files");
});
