import { describe, expect, test } from "bun:test";
import {
  PRINT_DOC_CLASS,
  PRINT_PATH_CLASS,
  PRINT_TARGET_CLASS,
  lightPaletteCss,
  printPageCss,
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

describe("lightPaletteCss", () => {
  const css = lightPaletteCss(PRINT_DOC_CLASS);

  test("pins the LIGHT foreground, so a dark desktop still prints dark on white", () => {
    // css/theme-colors.css's dark block is `--c-fg: 180 215 255` (near white).
    expect(css).toContain("--c-fg: 40 60 120;");
    expect(css).not.toContain("180 215 255");
  });

  test("covers every accent, each out-specifying the dark media block", () => {
    // Dark `:root[data-accent="x"]` is 0-2-0; `html.<class>[data-accent="x"]`
    // is 0-2-1 and wins without !important.
    expect(css).toContain(`html.${PRINT_DOC_CLASS}[data-accent="purple"] {`);
    expect(css).toContain(`html.${PRINT_DOC_CLASS}[data-accent="gray"] {`);
    expect(css).toContain(`html.${PRINT_DOC_CLASS} {`);
    expect(css).not.toContain("!important");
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
