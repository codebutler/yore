import { expect, test } from "bun:test";
import { pdfFromImagePages, pdfPageSlices } from "./pdf-image-pages.ts";

test("a tall picture is cut as the browser export cuts it", () => {
  // 1440px wide (720 at 2x): 540pt of width, so 1920px per 720pt page.
  expect(pdfPageSlices(1440, 7200)).toEqual([
    { top: 0, height: 1920 },
    { top: 1920, height: 1920 },
    { top: 3840, height: 1920 },
    { top: 5760, height: 1440 },
  ]);
  expect(pdfPageSlices(1440, 0)).toEqual([{ top: 0, height: 0 }]);
});

test("the PDF holds one page per slice, each image at the top margin", () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 1, 2, 3, 0xff, 0xd9]);
  const bytes = pdfFromImagePages([
    { jpeg, width: 1440, height: 1920 },
    { jpeg, width: 1440, height: 960 },
  ]);
  const text = new TextDecoder("latin1").decode(bytes);
  expect(text.startsWith("%PDF-1.4")).toBe(true);
  expect(text.match(/\/Type \/Page\b/g)).toHaveLength(2);
  expect(text).toContain("/Count 2");
  expect(text).toContain("q 540 0 0 720 36 36 cm /Im0 Do Q");
  expect(text).toContain("q 540 0 0 360 36 396 cm /Im0 Do Q");
  expect(text).toContain("/Width 1440 /Height 960");
  // Every xref offset points at its object.
  const xref = Number(/startxref\n(\d+)/.exec(text)![1]);
  const entries = text
    .slice(xref)
    .split("\n")
    .slice(3, 3 + 8);
  entries.forEach((entry, index) =>
    expect(text.slice(Number(entry.slice(0, 10)))).toStartWith(`${index + 1} 0 obj`),
  );
});
