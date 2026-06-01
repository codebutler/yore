// Divider recipe — the variant matrix for v1's 1px accent rules (the menu /
// start-menu separator and the mail-preview <hr>). One declarative recipe (the
// widget-variants-via-recipes rule), NOT a hand-rolled lookup map.
//
// Every v1 separator is a 1px line tinted from --c-accent; the variants differ
// only in alpha and surrounding margin:
//   - menu  → css/cb-menu.css .cb-context-menu-separator: bg accent/0.35, margin 2px 0
//   - start → css/cb-start-menu.css .cb-start-separator:  bg accent/0.35, no margin
//   - rule  → js/apps/mail/style.css .mail-preview-rule:  border-top 1px accent/0.25, margin 8px 0
//
// The baseStyle carries the orientation-agnostic line drawing; the Divider
// widget swaps height↔width (and the margin axis) for the vertical case, since
// v1 only ever renders horizontal rules and orientation is geometry the widget
// owns, not a recipe axis. State branches use emotion nested selectors when a
// variant needs them (none do today — a divider is non-interactive).
import { defineRecipe } from "../recipe.ts";

export const dividerRecipe = defineRecipe({
  // The shared base: a self-stretching 1px line. `flex: none` keeps it from
  // collapsing inside a flex column; the concrete fill/margin come from the
  // variant. Non-interactive (no cursor / pointer state).
  baseStyle: {
    flex: "none",
    border: "none",
    background: "rgb(var(--c-accent) / 0.35)",
  },
  variants: {
    // The canonical context-menu separator (css/cb-menu.css:114-118).
    menu: {
      background: "rgb(var(--c-accent) / 0.35)",
      margin: "2px 0",
    },
    // The Start-menu separator (css/cb-start-menu.css:75-78) — same tint, flush
    // (no margin).
    start: {
      background: "rgb(var(--c-accent) / 0.35)",
      margin: "0",
    },
    // The mail-preview <hr> (js/apps/mail/style.css:212-216) — a lighter
    // border-top rule with generous block margin. Drawn as a border (not a fill)
    // to match v1 byte-for-byte: the 1px comes from border-top, the element
    // itself is zero-height.
    rule: {
      background: "transparent",
      borderTop: "1px solid rgb(var(--c-accent) / 0.25)",
      margin: "8px 0",
    },
  },
  defaultProps: { variant: "menu" },
});
