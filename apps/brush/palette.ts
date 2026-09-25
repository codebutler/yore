// Win95 Paint 28-color palette — pure data, no DOM. (The classic
// `buildPalette()` DOM stamp helper was dead code — view.ts renders the
// swatches as toolkit Box widgets — and was deleted with the .ts
// conversion, which is what let this file be a DOM-free nodom module
// instead of a driver.)
//
// Each entry is a [dark, light] pair so the palette renders as two
// stacked rows (dark on top, light below) — matches the visual ordering
// of the original Paint palette.

export const PALETTE: readonly (readonly [string, string])[] = [
  ["#000000", "#ffffff"],
  ["#808080", "#c0c0c0"],
  ["#800000", "#ff0000"],
  ["#808000", "#ffff00"],
  ["#008000", "#00ff00"],
  ["#008080", "#00ffff"],
  ["#000080", "#0000ff"],
  ["#800080", "#ff00ff"],
  ["#808040", "#ffff80"],
  ["#004040", "#00ff80"],
  ["#0080ff", "#80ffff"],
  ["#004080", "#8080ff"],
  ["#8000ff", "#ff0080"],
  ["#804000", "#ff8040"],
];
