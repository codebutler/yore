import { describe, expect, test } from "bun:test";
import {
  PRINT_DOC_CLASS,
  PRINT_HIDDEN_CLASS,
  PRINT_PATH_CLASS,
  PRINT_TARGET_CLASS,
  printPageCss,
  printPaletteCss,
  printSubtreeDocumentCss,
  printSubtreeShadowCss,
} from "./print-styles.ts";

describe("printPageCss", () => {
  test("expresses no preference when the program expressed none", () => {
    expect(printPageCss({})).toBe("");
  });

  test("maps each closed margin name to a physical length", () => {
    expect(printPageCss({ margin: "normal" })).toBe("@page { margin: 0.75in; }");
    expect(printPageCss({ margin: "narrow" })).toBe("@page { margin: 0.4in; }");
    expect(printPageCss({ margin: "none" })).toBe("@page { margin: 0; }");
  });

  test("combines orientation and margin in one page rule", () => {
    expect(printPageCss({ orientation: "landscape", margin: "narrow" })).toBe(
      "@page { size: landscape; margin: 0.4in; }",
    );
  });

  test("ignores a title — it is not page geometry", () => {
    expect(printPageCss({ title: "Tasks" })).toBe("");
  });
});

describe("printPaletteCss", () => {
  const css = printPaletteCss(PRINT_DOC_CLASS);

  test("theme text and lines print black, theme surfaces white", () => {
    // The light theme's own foreground is dark blue (40 60 120) and the dark
    // theme's near white; neither is ink.
    expect(css).toContain("--c-fg: 0 0 0;");
    expect(css).toContain("--c-accent: 0 0 0;");
    expect(css).toContain("--c-bg: 255 255 255;");
    for (const surface of ["window", "button", "input", "scroll-track"])
      expect(css).toContain(`--bg-${surface}: #fff;`);
    expect(css).not.toContain("40 60 120");
    expect(css).not.toContain("180 215 255");
  });

  test("status inks keep their light-theme colour", () => {
    expect(css).toContain("--c-danger: 200 45 45;");
    expect(css).toContain("--c-warn: 184 78 20;");
  });

  test("light-dark() pairs print their light side", () => {
    expect(css).toContain("color-scheme: light;");
  });

  test("covers every accent, out-specifying the dark media block", () => {
    // Dark `:root[data-accent="x"]` is 0-2-0; `html.<class>[data-accent]` is
    // 0-2-1 and wins without !important.
    expect(css).toContain(`html.${PRINT_DOC_CLASS}, html.${PRINT_DOC_CLASS}[data-accent] {`);
    expect(css).not.toContain("!important");
  });

  test("the document sheet carries it inside @media print", () => {
    expect(printSubtreeDocumentCss()).toContain(css);
  });
});

describe("the subtree mask", () => {
  const doc = printSubtreeDocumentCss();
  const shadow = printSubtreeShadowCss();

  test("hides path siblings but never the target's own descendants", () => {
    const rule = `.${PRINT_PATH_CLASS} > *:not(.${PRINT_PATH_CLASS}):not(.${PRINT_TARGET_CLASS}) { display: none !important; }`;
    expect(doc).toContain(rule);
    expect(shadow).toContain(rule);
  });

  test("drops the path's pseudo-element chrome (a window body's bottom rule)", () => {
    const rule = `.${PRINT_PATH_CLASS}::before, .${PRINT_PATH_CLASS}::after { display: none !important; }`;
    expect(doc).toContain(`html.${PRINT_DOC_CLASS} .${PRINT_PATH_CLASS}::before`);
    expect(shadow).toContain(rule);
  });

  test("the shadow sheet also masks a shadow root's own top-level children", () => {
    // Their parent in the flattened tree is the HOST, which is marked outside.
    expect(shadow).toContain(`:host(.${PRINT_PATH_CLASS}) > *:not(.${PRINT_PATH_CLASS})`);
  });

  test("renderer machinery inside the target never prints", () => {
    // A text field's input receiver keeps its on-screen pixel width; printed,
    // it overflowed the page and Chrome shrank Page's print to 0.933×.
    expect(doc).toContain(
      `html.${PRINT_DOC_CLASS} .${PRINT_HIDDEN_CLASS} { display: none !important; }`,
    );
    expect(shadow).toContain(`.${PRINT_HIDDEN_CLASS} { display: none !important; }`);
  });

  test("every rule is inside @media print, so screen rendering never changes", () => {
    for (const sheet of [doc, shadow]) {
      expect(sheet.startsWith("@media print {")).toBe(true);
      expect(sheet.trimEnd().endsWith("}")).toBe(true);
      expect(sheet.split("@media").length).toBe(2);
    }
  });

  test("un-clamps the path with !important, which inline toolkit styles require", () => {
    expect(doc).toContain("overflow: visible !important;");
    expect(doc).toContain("max-height: none !important;");
    expect(doc).toContain("position: static !important;");
  });

  test("leaves the target's own display alone — forcing block would break flex", () => {
    const target = shadow.slice(shadow.indexOf(`.${PRINT_TARGET_CLASS} {`));
    const block = target.slice(0, target.indexOf("}"));
    expect(block).not.toContain("display:");
    expect(block).toContain("overflow: visible !important;");
  });

  test("forces colour printing, or every mask-tinted px- icon would vanish", () => {
    expect(doc).toContain("print-color-adjust: exact !important;");
    expect(doc).toContain(`.${PRINT_TARGET_CLASS} * {`);
  });

  test("paginates: rows stay whole, table headers repeat, headings stick", () => {
    expect(doc).toContain(
      `html.${PRINT_DOC_CLASS} .${PRINT_TARGET_CLASS} [data-yore-recipe="list-row"]`,
    );
    expect(doc).toContain("break-inside: avoid;");
    expect(doc).toContain("display: table-header-group;");
    expect(doc).toContain("break-after: avoid;");
  });

  test("the shadow sheet declares no @page — page context is document-level", () => {
    expect(shadow).not.toContain("@page");
  });
});

test("the raster print palette is the print sheet's ink and paper", async () => {
  const { printPalette } = await import("../../theme-palette.ts");
  const palette = printPalette();
  const css = printPaletteCss(PRINT_DOC_CLASS);
  const triplet = (color: { rgb: readonly number[] }) => color.rgb.join(" ");
  expect(css).toContain(`--c-fg: ${triplet(palette.foreground)}`);
  expect(css).toContain(`--c-accent: ${triplet(palette.accent)}`);
  expect(css).toContain(`--c-bg: ${triplet(palette.background)}`);
  for (const token of ["warning", "share", "success", "danger"] as const)
    expect(css).toContain(triplet(palette[token]));
  expect(triplet(palette.window)).toBe("255 255 255");
});
