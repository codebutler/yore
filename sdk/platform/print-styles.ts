// Pure CSS builders for the "print a widget subtree" capability (roadmap I15).
//
// Printing an arbitrary subtree is a *masking* problem, not a capture problem:
// the live nodes already hold the truth (an `<input>`'s current value, a
// canvas's pixels, a scrolled list's full content), so the honest mechanism is
// to leave them where they are and teach the print stylesheet to show only the
// chosen subtree. `sdk/platform/print.ts` marks the ancestor chain from the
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
// stylesheet. Rather than hand-rolling one, `lightPaletteCss` regenerates the
// LIGHT theme tokens from `theme-palette.ts` (the same source the shipped
// `css/theme-colors.css` is generated from) and pins them for the duration of
// the print, so a desktop in dark mode still prints dark-on-white without any
// app knowing about it. Inline colours the renderer emits are
// `rgb(var(--c-fg) / α)` expressions (see `color()` in dom-renderer.ts), so
// re-pointing the variables is enough; a widget that hard-codes a literal RGB
// keeps that literal.

import type { PrintOptions } from "./renderer/types.ts";
import { ACCENT_IDS, themePalette, themeSurfaces, type AccentId } from "./theme-palette.ts";

/** On every ancestor of the printed subtree, up to and including `<body>`. */
export const PRINT_PATH_CLASS = "yore-print-path";
/** On the printed subtree's own root element. */
export const PRINT_TARGET_CLASS = "yore-print-target";
/** On `<html>` for the duration of the print. */
export const PRINT_DOC_CLASS = "yore-printing";
/** On a canvas snapshot printed in place of a retained widget. Hidden on
 *  screen; the print sheet reveals it. */
export const PRINT_SNAPSHOT_CLASS = "yore-print-snapshot";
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
const hex = (value: readonly number[]): string =>
  `#${value.map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;

function accentVars(accent: AccentId): string {
  const palette = themePalette("light", accent);
  const surfaces = themeSurfaces("light", accent);
  return [
    `--c-accent: ${triplet(palette.accent.rgb)}`,
    `--c-fg: ${triplet(palette.foreground.rgb)}`,
    `--c-bg: ${triplet(palette.background.rgb)}`,
    `--c-warn: ${triplet(palette.warning.rgb)}`,
    `--c-share: ${triplet(palette.share.rgb)}`,
    `--c-success: ${triplet(palette.success.rgb)}`,
    `--c-danger: ${triplet(palette.danger.rgb)}`,
    `--bg-window: ${hex(surfaces.window)}`,
    `--bg-button: ${hex(surfaces.button)}`,
    `--bg-input: ${hex(surfaces.input)}`,
    `--bg-scroll-track: ${hex(surfaces.scrollTrack)}`,
  ]
    .map((line) => `  ${line};`)
    .join("\n");
}

/** Light-theme token overrides for every accent, scoped to the printing root.
 *
 *  Specificity matters: the dark-mode block in `css/theme-colors.css` is
 *  `:root[data-accent="x"]` (0-2-0) inside `@media (prefers-color-scheme:
 *  dark)`, so the per-accent override here is written `html.<class>[data-accent]`
 *  (0-2-1) and the default `html.<class>` (0-1-1) — both win without
 *  `!important`. */
export function lightPaletteCss(docClass: string): string {
  const base = `html.${docClass} {\n${accentVars("blue")}\n}`;
  const perAccent = ACCENT_IDS.filter((id) => id !== "blue").map(
    (id) => `html.${docClass}[data-accent="${id}"] {\n${accentVars(id)}\n}`,
  );
  return [base, ...perAccent].join("\n");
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

/** The document-level sheet: light tokens, the sibling mask, and `@page`.
 *  Injected into `<head>` once per `PRINT_STYLE_ID`; the `@page` block is the
 *  only part that varies per call, so it is appended separately. */
export function printSubtreeDocumentCss(): string {
  const doc = PRINT_DOC_CLASS;
  const path = PRINT_PATH_CLASS;
  const target = PRINT_TARGET_CLASS;
  return `@media print {
${lightPaletteCss(doc)}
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
${fragmentationCss(`.${target}`)}
}`;
}
