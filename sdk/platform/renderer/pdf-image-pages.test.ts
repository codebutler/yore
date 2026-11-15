import { required as requireFixture } from "../../std/testing/required.ts";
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
  const xref = Number(
    requireFixture(
      /startxref\n(\d+)/.exec(text),
      "pdf-image-pages.test.ts:29: expected /startxref\\n(\\d+)/.exec(text)",
    )[1],
  );
  const entries = text
    .slice(xref)
    .split("\n")
    .slice(3, 3 + 8);
  entries.forEach((entry, index) => {
    expect(text.slice(Number(entry.slice(0, 10)))).toStartWith(`${String(index + 1)} 0 obj`);
  });
});

test("a print's page setup turns and narrows the pages", () => {
  const portrait = pdfPageSlices(1080, 4000);
  const printed = pdfPageSlices(1080, 4000, {});
  const landscape = pdfPageSlices(1080, 4000, { orientation: "landscape", margin: "narrow" });
  const bare = pdfPageSlices(1080, 4000, { margin: "none" });
  // A slice is the page's printable height at the picture's scale to the
  // printable width: the export's 720/540, a print's 684/504 (0.75in), a
  // narrow landscape print's 554.4/734.4, and 792/612 with no margin.
  expect(portrait[0].height).toBe(1440);
  expect(printed[0].height).toBe(Math.floor(684 / (504 / 1080)));
  expect(landscape[0].height).toBe(Math.floor(554.4 / (734.4 / 1080)));
  expect(bare[0].height).toBe(Math.floor(792 / (612 / 1080)));
  const page = { jpeg: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), width: 10, height: 10 };
  const text = new TextDecoder("latin1").decode(
    pdfFromImagePages([page], { orientation: "landscape", margin: "narrow" }),
  );
  expect(text).toContain("/MediaBox [0 0 792 612]");
  expect(text).toContain(" 28.8 ");
});

test("a print's page ends between lines, never through one", () => {
  // 1440px pages; a line from 1430 to 1460 would be cut: the page ends at 1430.
  const lines = [
    { top: 1400, bottom: 1430 },
    { top: 1430, bottom: 1460 },
    { top: 3000, bottom: 3000 + 2000 },
  ];
  const slices = pdfPageSlices(1080, 6000, undefined, lines);
  expect(slices[0]).toEqual({ top: 0, height: 1430 });
  expect(slices[1].top).toBe(1430);
  // A span taller than a page that starts at the page's top is cut.
  // Adjacent lines at fractional places: the page ends above the cut line
  // only, not above every line before it.
  const fractional = Array.from({ length: 100 }, (_, index) => ({
    top: 10.4 + index * 24.2,
    bottom: 10.4 + (index + 1) * 24.2,
  }));
  const pages = pdfPageSlices(1080, 2420, undefined, fractional);
  expect(pages[0].height).toBeGreaterThan(1400);
  const tall = pdfPageSlices(1080, 4000, undefined, [{ top: 0, bottom: 4000 }]);
  expect(tall[0]).toEqual({ top: 0, height: 1440 });
});
