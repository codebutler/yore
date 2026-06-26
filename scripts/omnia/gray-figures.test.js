import { test, expect } from "bun:test";
import { parseFigureCaption, commonsFile, onDiscName, figureMarkup } from "./gray-figures.js";

test("parses a caption block, number + em dash + prose", () => {
  expect(parseFigureCaption("Fig. 5. — Diagram showing the chromosomes.")).toEqual({
    num: 5,
    caption: "Diagram showing the chromosomes.",
  });
});

test("tolerates OCR variants: FiG/FIG, missing dot, en dash / hyphen, extra spaces", () => {
  expect(parseFigureCaption("FiG.  3. — Human ovum.")?.num).toBe(3);
  expect(parseFigureCaption("FIG 12 – Section through embryonic disk.")?.num).toBe(12);
  expect(parseFigureCaption("Fig.  32.-Diagram of the heart.")).toEqual({
    num: 32,
    caption: "Diagram of the heart.",
  });
});

test("collapses internal whitespace/newlines in the caption", () => {
  expect(parseFigureCaption("Fig. 6. — Human\n  spermatozoon.\nDiagrammatic.")?.caption).toBe(
    "Human spermatozoon. Diagrammatic.",
  );
});

test("rejects inline references and non-captions", () => {
  // mid-sentence reference, no leading "Fig. N —"
  expect(parseFigureCaption("the ovum (Fig. 3) differs little")).toBeNull();
  // plural "Figs." ranges can't key to one scan
  expect(parseFigureCaption("Figs. 5 and 6. — Two views.")).toBeNull();
  // out-of-range number is an OCR misread
  expect(parseFigureCaption("Fig. 9999. — bogus")).toBeNull();
  expect(parseFigureCaption("ordinary prose paragraph")).toBeNull();
});

test("keys figure number directly to the Commons / on-disc filename", () => {
  expect(commonsFile(5)).toBe("Gray5.png");
  expect(onDiscName(1247)).toBe("Gray1247.png");
});

test("figureMarkup emits a data-omnia-img figure with a Fig. N.— caption", () => {
  expect(figureMarkup(5, "Diagram showing the chromosomes.")).toBe(
    '<figure class="omnia-fig">' +
      '<img data-omnia-img="Gray5.png" alt="Fig. 5.—Diagram showing the chromosomes.">' +
      "<figcaption>Fig. 5.—Diagram showing the chromosomes.</figcaption></figure>",
  );
});

test("figureMarkup with no caption still labels the plate and escapes HTML", () => {
  expect(figureMarkup(7, "")).toBe(
    '<figure class="omnia-fig"><img data-omnia-img="Gray7.png" alt="Fig. 7"><figcaption>Fig. 7</figcaption></figure>',
  );
  expect(figureMarkup(8, "A & B <view>")).toContain(
    "<figcaption>Fig. 8.—A &amp; B &lt;view&gt;</figcaption>",
  );
});
