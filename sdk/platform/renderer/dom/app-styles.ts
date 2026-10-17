// The renderer's base sheets, adopted into every window body's shadow root.
//
// A window body is a shadow root, which seals the document's selectors out,
// so the sheets every scroller and glyph needs are adopted into it
// explicitly: the base sheet (resets, native-control parts, glyphs), the
// icon classes (mask-image based, so they do not cross the boundary on
// their own) and the scroll bar sheet (scrollbar-css.ts). Theme tokens and
// cursor variables are custom properties on :root; they inherit across the
// boundary and need no adoption. Recipe rules arrive with each body's
// retained sheet (dom-renderer.ts).

import {
  layeredBaseSheet,
  layeredIconsSheet,
  layeredScrollbarSheet,
  rootMechanicsSheet,
} from "./base-styles.ts";

type BaseSheetTuple = [CSSStyleSheet, CSSStyleSheet, CSSStyleSheet, CSSStyleSheet];
let layeredBase: BaseSheetTuple | null = null;

// The base, icon and scroll bar sheets are wrapped in `@layer legacy-base`
// inside shadow roots, so any unlayered rule there (the renderer's own
// sheet, the root mechanics sheet) outranks them whatever their
// specificity: a cascade layer loses to every unlayered rule.
export const LEGACY_BASE_LAYER = "legacy-base";

export function layeredBaseSheets() {
  if (!layeredBase) {
    layeredBase = [
      layeredBaseSheet(LEGACY_BASE_LAYER),
      layeredIconsSheet(LEGACY_BASE_LAYER),
      layeredScrollbarSheet(LEGACY_BASE_LAYER),
      rootMechanicsSheet(),
    ];
  }
  return layeredBase;
}
