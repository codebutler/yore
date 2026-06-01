// Select recipe — the state axis (rest / open / disabled) for the styled
// drop-in <select> surface (spec §Widget catalog; v1 css/base.css `cb-select`).
//
// One declarative recipe (widget-variants-via-recipes: NOT a hand-rolled
// if/else or lookup map). The recipe owns the shared base box model + the three
// state variants the widget selects between; the widget layers width + the
// call-site style on top. State branches that depend on a pseudo-class
// (`&:hover`) ride as emotion nested selectors inside the base block, while the
// explicit OPEN state (driven by the host opening the popup via openMenu) is its
// own variant so the accent focus outline shows in the closed-surface snapshot.
//
// Box model is a faithful port of v1 `cb-select` (css/base.css): inline-block,
// --bg-input fill, 1px accent-tinted border, VT323/14 with 0.03em tracking,
// padding 4px 22px 4px 6px (the 22px right gutter clears the chevron), 18px
// line-height. Token-only colors throughout; pointer cursor via var(--cursor-*).
import { defineRecipe } from "../recipe.ts";

export const selectRecipe = defineRecipe({
  // The shared closed-surface box: an inline-block styled button that reads the
  // selected label. Hover tint is a nested selector (matches v1
  // `cb-select:hover`). The accent focus outline lives on the `open` variant.
  baseStyle: {
    position: "relative",
    display: "inline-flex",
    alignItems: "center",
    boxSizing: "border-box",
    fontFamily: '"VT323", monospace',
    fontSize: "14px",
    letterSpacing: "0.03em",
    lineHeight: "18px",
    color: "rgb(var(--c-fg) / 0.9)",
    background: "var(--bg-input)",
    border: "1px solid rgb(var(--c-accent) / 0.4)",
    padding: "4px 22px 4px 6px",
    userSelect: "none",
    cursor: "var(--cursor-pointer)",
    "&:hover": { background: "rgb(var(--c-accent) / 0.05)" },
  },
  variants: {
    // Resting closed state — base box only.
    rest: {},
    // Popup open (host set aria-expanded): the accent focus outline, inset 1px
    // so it tracks the border exactly (v1 `cb-select[aria-expanded="true"]`).
    open: {
      outline: "1px solid rgb(var(--c-accent) / 0.6)",
      outlineOffset: "-1px",
    },
    // Inert: dim to 0.55 + not-allowed cursor (v1 `cb-select[disabled]`). The
    // hover tint is suppressed so a disabled control never lights up.
    disabled: {
      opacity: 0.55,
      cursor: "var(--cursor-not-allowed)",
      pointerEvents: "none",
      "&:hover": { background: "var(--bg-input)" },
    },
  },
  defaultProps: { variant: "rest" },
});
