// Pure CSS builders for the "print a widget subtree" capability (roadmap I15).
//
// Printing an arbitrary subtree is a *masking* problem, not a capture problem:
// the live nodes already hold the truth (an `<input>`'s current value, a
// canvas's pixels, a scrolled list's full content), so the honest mechanism is
// to leave them where they are and teach the print stylesheet to show only the
// chosen subtree. `sdk/platform/renderer/dom/print.ts` marks the ancestor chain from the
// target up to `<body>` with `PRINT_PATH_CLASS` and the target itself with
// `PRINT_TARGET_CLASS`; the rules below then
//
//   1. hide every element that is a sibling of the path,
//   2. un-clamp the path (a window body is `overflow: hidden` with a fixed
//      height — a tall subtree must be allowed to flow onto page 2) and drop
//      its pseudo-element chrome (a window body's `::after` bottom rule,
//      absolutely placed, would otherwise land at the foot of page 1),
//   3. leave the target's own subtree alone apart from colour handling.
//
// Every rule carries `!important` on purpose: the toolkit resolves `.h()`,
// `.scrollY()`, `.grow()` and friends to INLINE style, which outranks any
// plain stylesheet rule.
//
// CLAUDE.md's one sanctioned hard-coded-colour exception is a print
// stylesheet, and it says what that sheet does: black on white. So for the
// duration of a print `printPaletteCss` re-points the THEME tokens — every
// accent, light or dark desktop — at ink and paper: foreground and accent
// (text, borders, rules, selection washes) black, the window/button/input
// surfaces white. The renderer emits theme colours as `rgb(var(--c-fg) / α)`
// expressions (see `color()` in dom-renderer.ts), so re-pointing the
// variables reaches every widget. What the program chose itself is left
// alone: a literal colour (a Wrench form's BackColor/ForeColor, a colour
// swatch, a chart series), an image and a canvas's pixels print as they are.
// The status tokens (warning, success, danger, share) keep their light-theme
// inks — they carry meaning, and are already dark-on-white. `color-scheme`
// is pinned to light so `light-dark()` pairs pick their light side too.

import type { PrintOptions } from "../types.ts";
import { THEME_PALETTES } from "../../theme-palette.ts";

/** On every ancestor of the printed subtree, up to and including `<body>`. */
export const PRINT_PATH_CLASS = "yore-print-path";
/** On the printed subtree's own root element. */
export const PRINT_TARGET_CLASS = "yore-print-target";
/** On `<html>` for the duration of the print. */
export const PRINT_DOC_CLASS = "yore-printing";
/** On a canvas snapshot printed in place of a retained widget. Hidden on
 *  screen; the print sheet reveals it. */
export const PRINT_SNAPSHOT_CLASS = "yore-print-snapshot";
/** On renderer machinery that is never document content — a text field's
 *  OS input receiver, sized in pixels from the on-screen layout. Inside a
 *  printed subtree it would keep its screen width, overflow the page and
 *  make the browser shrink the whole print to fit. Hidden in print. */
export const PRINT_HIDDEN_CLASS = "yore-print-hidden";
/** The `<style>` id that keys the document sheet's one-time injection. */
export const PRINT_STYLE_ID = "yore-print-subtree-style";

/** Closed page-setup values a program may choose. `title` is accepted so a
 *  caller can pass the public `PrintOptions` object; it is not page geometry
 *  and is applied by `printSubtree` as the document title. */
export type PrintPageSetup = PrintOptions;

const MARGINS = { normal: "0.75in", narrow: "0.4in", none: "0" } as const;

/** `@page` for the requested setup. Both properties are omitted when the
 *  program expressed no preference, so the browser's own defaults win. */
export function printPageCss(setup: PrintOptions): string {
  const lines: string[] = [];
  if (setup.orientation) lines.push(`size: ${setup.orientation};`);
  if (setup.margin) lines.push(`margin: ${MARGINS[setup.margin]};`);
  return lines.length === 0 ? "" : `@page { ${lines.join(" ")} }`;
}

const triplet = (value: readonly number[]): string => value.join(" ");

/** Ink-and-paper token overrides, scoped to the printing root.
 *
 *  Specificity matters: the dark-mode block in `sdk/platform/renderer/dom/styles/theme-colors.css` is
 *  `:root[data-accent="x"]` (0-2-0) inside `@media (prefers-color-scheme:
 *  dark)`, and `color-scheme: light dark` sits on `:root` (0-1-0). The
 *  `html.<class>[data-accent]` selector (0-2-1) and plain `html.<class>`
 *  (0-1-1) both win without `!important`. */
export function printPaletteCss(docClass: string): string {
  const status = THEME_PALETTES.light.colors;
  const vars = [
    "color-scheme: light",
    "--c-fg: 0 0 0",
    "--c-accent: 0 0 0",
    "--c-bg: 255 255 255",
    "--bg-window: #fff",
    "--bg-button: #fff",
    "--bg-input: #fff",
    "--bg-scroll-track: #fff",
    `--c-warn: ${triplet(status.warning)}`,
    `--c-share: ${triplet(status.share)}`,
    `--c-success: ${triplet(status.success)}`,
    `--c-danger: ${triplet(status.danger)}`,
  ];
  return `html.${docClass}, html.${docClass}[data-accent] {\n${vars.map((line) => `  ${line};`).join("\n")}\n}`;
}

// Everything the path must forget so a clipped, absolutely-positioned,
// fixed-height window body becomes ordinary flow content the printer can
// paginate.
const UNCLAMP = `
  display: block !important;
  position: static !important;
  inset: auto !important;
  width: auto !important;
  height: auto !important;
  min-width: 0 !important;
  min-height: 0 !important;
  max-width: none !important;
  max-height: none !important;
  margin: 0 !important;
  padding: 0 !important;
  overflow: visible !important;
  transform: none !important;
  opacity: 1 !important;
  flex: none !important;
  border: 0 !important;
  border-radius: 0 !important;
  box-shadow: none !important;
  background: transparent !important;
  contain: none !important;
  content-visibility: visible !important;
  clip-path: none !important;
  filter: none !important;
`;

// The target keeps its own display/flex layout — forcing `display: block` on a
// flex or grid root would destroy the very thing being printed. It only stops
// clipping and stops being a fixed-height flex item.
const TARGET_RELEASE = `
  height: auto !important;
  min-height: 0 !important;
  max-height: none !important;
  overflow: visible !important;
  flex: none !important;
`;

// Chromium's print dialog leaves "Background graphics" OFF by default, which
// drops `background-color` — and every `.px-*` icon is a mask tinted by
// `background-color: currentColor`, so without this the glyphs vanish.
const COLOR_EXACT = `
  print-color-adjust: exact !important;
  -webkit-print-color-adjust: exact !important;
`;

// Sensible fragmentation for a tall subtree: never split a row/list item
// across a page boundary, repeat a table's header on every page, and keep a
// heading with the content it introduces.
const FRAGMENTATION: ReadonlyArray<{ selectors: readonly string[]; rules: string }> = [
  { selectors: ["tr", "li", '[data-yore-recipe="list-row"]'], rules: "break-inside: avoid;" },
  { selectors: ["thead"], rules: "display: table-header-group;" },
  { selectors: ["tfoot"], rules: "display: table-footer-group;" },
  { selectors: ["h1", "h2", "h3", "h4", "h5", "h6"], rules: "break-after: avoid;" },
];

function fragmentationCss(prefix: string): string {
  return FRAGMENTATION.map(
    ({ selectors, rules }) =>
      `${selectors.map((selector) => `${prefix} ${selector}`).join(", ")} { ${rules} }`,
  ).join("\n");
}

/** The document-level sheet: ink-and-paper tokens, the sibling mask, and `@page`.
 *  Injected into `<head>` once per `PRINT_STYLE_ID`; the `@page` block is the
 *  only part that varies per call, so it is appended separately. */
export function printSubtreeDocumentCss(): string {
  const doc = PRINT_DOC_CLASS;
  const path = PRINT_PATH_CLASS;
  const target = PRINT_TARGET_CLASS;
  return `@media print {
${printPaletteCss(doc)}
html.${doc}, html.${doc} body {
  background: #fff !important;
  overflow: visible !important;
  height: auto !important;
  min-height: 0 !important;
}
html.${doc} .${path} > *:not(.${path}):not(.${target}) { display: none !important; }
html.${doc} .${path} {${UNCLAMP}}
html.${doc} .${path}::before, html.${doc} .${path}::after { display: none !important; }
html.${doc} .${target} {${TARGET_RELEASE}${COLOR_EXACT}}
html.${doc} .${target} * {${COLOR_EXACT}}
html.${doc} .${PRINT_SNAPSHOT_CLASS} {
  visibility: visible !important;
  position: static !important;
  left: auto !important;
  top: auto !important;
}
html.${doc} .${PRINT_HIDDEN_CLASS} { display: none !important; }
${fragmentationCss(`html.${doc} .${target}`)}
}`;
}

/** The sheet adopted into every shadow root on the path. A document sheet
 *  cannot reach inside one, and an app window's body IS one — so the same
 *  mask/un-clamp rules are restated here, plus the `:host(...)` form for the
 *  shadow root's own top-level children (their parent in the flattened tree is
 *  the host, not a marked element). No `@page` — page context is
 *  document-level and is ignored in a shadow sheet. */
export function printSubtreeShadowCss(): string {
  const path = PRINT_PATH_CLASS;
  const target = PRINT_TARGET_CLASS;
  return `@media print {
:host(.${path}) > *:not(.${path}):not(.${target}) { display: none !important; }
.${path} > *:not(.${path}):not(.${target}) { display: none !important; }
.${path} {${UNCLAMP}}
.${path}::before, .${path}::after { display: none !important; }
.${target} {${TARGET_RELEASE}${COLOR_EXACT}}
.${target} * {${COLOR_EXACT}}
.${PRINT_HIDDEN_CLASS} { display: none !important; }
${fragmentationCss(`.${target}`)}
}`;
}
