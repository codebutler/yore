import { test, expect } from "bun:test";
import { extractFigures, canonicalFile, safeName } from "./wiki-images.js";

test("canonicalFile drops prefix, underscores spaces, upper-cases first char", () => {
  expect(canonicalFile("File:the human heart.jpg")).toBe("The_human_heart.jpg");
  expect(canonicalFile("Image: EB1911 Plate I.png ")).toBe("EB1911_Plate_I.png");
});

test("safeName collapses unsafe chars but keeps the extension", () => {
  expect(safeName("EB1911_Heart_(human).jpg")).toBe("EB1911_Heart_human_.jpg");
  expect(safeName("Plate—I.png")).toBe("Plate_I.png");
});

test("extractFigures turns a File ref into figure markup + collects the file", () => {
  const refs = [];
  const html = extractFigures(
    "Before [[File:Human heart.jpg|thumb|right|300px|Fig. 1.—The heart.]] after",
    (r) => refs.push(r),
  );
  expect(html).toBe(
    'Before <figure class="omnia-fig">' +
      '<img data-omnia-img="Human_heart.jpg" alt="Fig. 1.—The heart.">' +
      "<figcaption>Fig. 1.—The heart.</figcaption></figure> after",
  );
  expect(refs).toEqual([{ file: "Human_heart.jpg", name: "Human_heart.jpg" }]);
});

test("caption is the last non-option segment; links reduce to their label", () => {
  const html = extractFigures("[[File:X.png|frameless|See [[Aorta|the aorta]] here]]");
  expect(html).toContain("<figcaption>See the aorta here</figcaption>");
  // a top-level pipe inside the caption's wikilink must not split the caption
  expect(html).not.toContain("the aorta]]");
});

test("a file with no caption yields an alt-less img and no figcaption", () => {
  const html = extractFigures("[[Image:Plate.png|thumb|200px]]");
  expect(html).toBe('<figure class="omnia-fig"><img data-omnia-img="Plate.png"></figure>');
});

test("Image: alias is handled and accumulates with File:", () => {
  const refs = [];
  extractFigures("[[File:A.jpg|a]] mid [[Image:B.png|b]]", (r) => refs.push(r));
  expect(refs.map((r) => r.name)).toEqual(["A.jpg", "B.png"]);
});

test("non-file wikilinks are left untouched", () => {
  const src = "see [[Aorta]] and [[Heart|the heart]]";
  expect(extractFigures(src)).toBe(src);
});
