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

import { layeredBaseSheet, layeredIconsSheet, layeredScrollbarSheet } from "./base-styles.ts";
import { resolveStyleSheetResource } from "./dom-styles.ts";
import { styleSheet } from "./style-rule.ts";

type BaseSheetTuple = [CSSStyleSheet, CSSStyleSheet, CSSStyleSheet, CSSStyleSheet];
let layeredBase: BaseSheetTuple | null = null;

// The named layer classic base-sheet rules are wrapped for renderer-owned
// shadow roots and declared LOWEST-priority by
// virtue of being adopted (and therefore its `@layer` statement encountered)
// before the toolkit's own `styleSheet()` declares its 7 named layers
// (base < groupHover < ... < focus, sdk/platform/renderer/dom/style-rule.ts), so even a
// toolkit widget's lowest ("base") layer outranks it. Named (not anonymous)
// so it's stable/identifiable if another sheet ever needs to reference it.
export const LEGACY_BASE_LAYER = "legacy-base";

// Shared renderer-owned base sheets. The legacy rules are wrapped in
// `@layer legacy-base` instead of left unlayered; see
// `sdk/gui/toolkit.ts`'s Widget pseudo-state machinery (hover/press/selected/
// focus are now real CSS, routed through style-rule.ts's named layers). CSS
// cascade layers put ANY unlayered rule ahead of EVERY named layer regardless
// of specificity or source order (e.g. base.css's `button:hover` — matching
// the OS-standard Button widget's own `<button>` tag — would otherwise always
// win over a toolkit widget's compiled `:hover` class, even one that
// deliberately overrides the default, like GhostButton's "no hover wash").
// Wrapping base.css et al. in a layer lets even the
// toolkit's lowest-priority "base" layer outrank it, with no `!important`
// anywhere (which would also invert the toolkit's own hover<press<...<focus
// ordering — cascade layers reverse priority for `!important` declarations).
export function layeredBaseSheets() {
  if (!layeredBase) {
    layeredBase = [
      layeredBaseSheet(LEGACY_BASE_LAYER),
      layeredIconsSheet(LEGACY_BASE_LAYER),
      layeredScrollbarSheet(LEGACY_BASE_LAYER),
      resolveStyleSheetResource(styleSheet()),
    ];
  }
  return layeredBase;
}
