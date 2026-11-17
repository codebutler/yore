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
  /** @type {{file:string,name:string}[]} */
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
  /** @type {{file:string,name:string}[]} */
  const refs = [];
  extractFigures("[[File:A.jpg|a]] mid [[Image:B.png|b]]", (r) => refs.push(r));
  expect(refs.map((r) => r.name)).toEqual(["A.jpg", "B.png"]);
});

test("non-file wikilinks are left untouched", () => {
  const src = "see [[Aorta]] and [[Heart|the heart]]";
  expect(extractFigures(src)).toBe(src);
});

// ── the ~20% the old regex ingest dropped: plates nested in a container ──

test("a plate wrapped in {{center|…}} is lifted out and recorded (real Reaping fixture)", () => {
  /** @type {{file:string,name:string}[]} */
  const refs = [];
  const src =
    "{{center|[[File:EB1911 - Reaping - Fig 1.png|400px|Fig. 1.—The Hornsby String-binder.]]<br>\n" +
    "{{Fs|92%|{{sc|Fig}}. 1.—The Hornsby String-binder.}}}}";
  const html = extractFigures(src, (r) => refs.push(r));
  expect(refs).toEqual([
    { file: "EB1911_-_Reaping_-_Fig_1.png", name: "EB1911_-_Reaping_-_Fig_1.png" },
  ]);
  expect(html).toContain('data-omnia-img="EB1911_-_Reaping_-_Fig_1.png"');
  expect(html).toContain("<figcaption>Fig. 1.—The Hornsby String-binder.</figcaption>");
  // the template chrome is gone — no stray braces to survive into the HTML
  expect(html).not.toContain("{{");
});

test("a plate inside a {| table |} is lifted out, not deleted with the table", () => {
  /** @type {{file:string,name:string}[]} */
  const refs = [];
  const src = "pre\n{|\n|-\n| [[File:Plate.png|A plate]] || some cell text\n|}\npost";
  const html = extractFigures(src, (r) => refs.push(r));
  expect(refs.map((r) => r.name)).toEqual(["Plate.png"]);
  expect(html).toContain('data-omnia-img="Plate.png"');
  expect(html.startsWith("pre")).toBe(true);
  expect(html.endsWith("post")).toBe(true);
});

test("gallery entries each become a recorded figure", () => {
  /** @type {{file:string,name:string}[]} */
  const refs = [];
  const src =
    "<gallery>\n" +
    "EB1911 Iron and Steel - Fig. 32.jpg|Fig. 32\n" +
    "File:EB1911 Iron and Steel - Fig. 33.jpg|Fig. 33\n" +
    "</gallery>";
  const html = extractFigures(src, (r) => refs.push(r));
  expect(refs.map((r) => r.name)).toEqual([
    "EB1911_Iron_and_Steel_-_Fig._32.jpg",
    "EB1911_Iron_and_Steel_-_Fig._33.jpg",
  ]);
  expect(html).toContain("<figcaption>Fig. 32</figcaption>");
});

test("a plate-less template is preserved verbatim for the downstream stripper", () => {
  /** @type {{file:string,name:string}[]} */
  const refs = [];
  const html = extractFigures("text {{clear}} more {{sc|Small caps}}", (r) => refs.push(r));
  expect(refs).toEqual([]);
  expect(html).toBe("text {{clear}} more {{sc|Small caps}}");
});

test("a param-based image template ({{Img float|file=…}}) is extracted (real Steam Engine fixture)", () => {
  /** @type {{file:string,name:string}[]} */
  const refs = [];
  const src =
    "{{Img float\n | file     = EB1911 Steam Engine - Fig. 1.jpg\n" +
    " | cap      = {{sc|Fig.}} 1.—Hero’s Apparatus, 130 {{asc|B.C.}}\n | width = 200px\n}}";
  const html = extractFigures(src, (r) => refs.push(r));
  expect(refs).toEqual([
    { file: "EB1911_Steam_Engine_-_Fig._1.jpg", name: "EB1911_Steam_Engine_-_Fig._1.jpg" },
  ]);
  // caption templates ({{sc}}, {{asc}}) reduce to their visible text
  expect(html).toContain("<figcaption>Fig. 1.—Hero’s Apparatus, 130 B.C.</figcaption>");
});

test("{{multiple image}} with image1/image2 params yields both, with matched captions", () => {
  /** @type {{file:string,name:string}[]} */
  const refs = [];
  const src =
    "{{multiple image|image1=A.png|caption1=First|image2=B.jpg|caption2=Second|link=ignored.png}}";
  const html = extractFigures(src, (r) => refs.push(r));
  expect(refs.map((r) => r.name)).toEqual(["A.png", "B.jpg"]);
  expect(html).toContain("<figcaption>First</figcaption>");
  expect(html).toContain("<figcaption>Second</figcaption>");
  // a link= param that happens to look like a file is NOT treated as an image
  expect(html).not.toContain("ignored");
});

test("a positional-filename template ({{raw image|X.jpg}}) is extracted (real Weir fixture)", () => {
  /** @type {{file:string,name:string}[]} */
  const refs = [];
  const html = extractFigures("{{raw image|EB1911 Weir, Fig. 6.jpg}}", (r) => refs.push(r));
  expect(refs).toEqual([{ file: "EB1911_Weir,_Fig._6.jpg", name: "EB1911_Weir_Fig._6.jpg" }]);
  expect(html).toContain('data-omnia-img="EB1911_Weir_Fig._6.jpg"');
});

test("a non-image positional arg is NOT mistaken for a file", () => {
  /** @type {{file:string,name:string}[]} */
  const refs = [];
  extractFigures("{{convert|5|mi|km}} and {{val|3.4}}", (r) => refs.push(r));
  expect(refs).toEqual([]);
});

test("a djvu per-page pseudo-ref is dropped, not emitted as an unresolvable figure", () => {
  /** @type {{file:string,name:string}[]} */
  const refs = [];
  // The exact malformed shape from issue #412 — a per-page pseudo-file derived
  // from the multipage scan source; no such standalone file exists on Commons.
  const html = extractFigures(
    "pre [[File:EB1911 - Volume 20.djvu-694.png|thumb|A scan page]] post",
    (r) => refs.push(r),
  );
  expect(refs).toEqual([]);
  expect(html).not.toContain("data-omnia-img");
  expect(html.startsWith("pre")).toBe(true);
  expect(html.endsWith("post")).toBe(true);
});

test("a bare djvu scan-source ref is dropped too (link, template param, gallery)", () => {
  /** @type {{file:string,name:string}[]} */
  const refs = [];
  const src =
    "[[File:EB1911 - Volume 20.djvu|page=694|thumb|Scan]]\n" +
    "{{Img float|file=EB1911 - Volume 3.djvu-12.jpg|cap=Also bogus}}\n" +
    "<gallery>\nFile:EB1911 - Volume 5.djvu-7.png|Page seven\n</gallery>";
  const html = extractFigures(src, (r) => refs.push(r));
  expect(refs).toEqual([]);
  expect(html).not.toContain("data-omnia-img");
});

test("a real plate whose name merely contains 'djvu' is NOT dropped", () => {
  /** @type {{file:string,name:string}[]} */
  const refs = [];
  extractFigures("[[File:Djvu history diagram.png|thumb|Fine]]", (r) => refs.push(r));
  expect(refs.map((r) => r.name)).toEqual(["Djvu_history_diagram.png"]);
});

test("a File ref commented out is NOT extracted", () => {
  /** @type {{file:string,name:string}[]} */
  const refs = [];
  const html = extractFigures("keep <!-- [[File:Hidden.png|x]] --> me", (r) => refs.push(r));
  expect(refs).toEqual([]);
  expect(html).not.toContain("data-omnia-img");
});
