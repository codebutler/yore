import { expect, test } from "bun:test";
import { paperLabel, papersOf, paperSize, regionPaper } from "./papers.ts";

test("a paper is called what people call it, else by its size", () => {
  expect(
    [
      "iso_a4_210x297mm",
      "na_letter_8.5x11in",
      "jis_b5_182x257mm",
      "na_number-10_4.125x9.5in",
      "na_index-4x6_4x6in",
      "om_small-photo_100x150mm",
    ].map(paperLabel),
  ).toEqual(["A4", "US Letter", "JIS B5", "Envelope No. 10", "4 × 6 in", "100 × 150 mm"]);
});

test("its size is in its name", () => {
  expect(paperSize("iso_a4_210x297mm")).toEqual({ width: 210, height: 297 });
  expect(paperSize("na_letter_8.5x11in")?.width).toBeCloseTo(215.9);
  expect(paperSize("auto")).toBeNull();
});

test("what is no paper to choose is left out, and each is there once", () => {
  expect(
    papersOf([
      "iso_a4_210x297mm",
      "custom_min_70x127mm",
      "iso_a4_210x297mm",
      "auto",
      "iso_a5_148x210mm",
    ]).map(({ label }) => label),
  ).toEqual(["A4", "A5"]);
});

test("the United States and Canada print on Letter", () => {
  expect(["en_US.UTF-8", "fr_CA", "en-US"].map(regionPaper)).toEqual([
    "na_letter_8.5x11in",
    "na_letter_8.5x11in",
    "na_letter_8.5x11in",
  ]);
  expect(
    ["de_DE.UTF-8", "en_GB", "C.UTF-8", ""].every(
      (each) => regionPaper(each) === "iso_a4_210x297mm",
    ),
  ).toBe(true);
});
