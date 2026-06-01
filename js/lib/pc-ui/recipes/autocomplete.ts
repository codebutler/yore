// Autocomplete recipe — the text field + popover-anchored filtered option list
// (widget-pixel-parity, Stage 3). v1 has NO dedicated autocomplete component;
// the look is the base.css input chrome with the popover styled by the generic
// menu (css/cb-menu.css `.cb-context-menu` + `.cb-context-menu-item`), exactly
// as the v1 gallery renders it (scripts/visual/widgets/v1-gallery/boot.js
// §"autocomplete"). This recipe re-creates THAT geometry in emotion, token-only.
//
// Three named blocks the widget composes:
//   • field    — the <input type=text> chrome (base.css input[type=text]):
//                VT323/14, 0.03em tracking, fg/0.9, --bg-input, 1px accent/0.4
//                border, 4px 6px padding, border-box.
//   • menu     — the floating list (.cb-context-menu): bg-window surface, a 1px
//                accent/0.55 border, the 2px 2px 0 accent/0.2 hard drop-shadow,
//                VT323/14 (NO letter-spacing — the menu sheet sets none).
//   • item     — one option row (.cb-context-menu-item): 6px 10px padding,
//                fg/0.85, pointer cursor. The highlighted row (.is-highlighted)
//                adds the accent/0.32 fill + a 1px accent/0.7 inset outline.
//
// The single visual axis is `state` on the item (default | highlighted); the
// field + menu have no variants v1 exercises. EMOTION-ONLY, token-only colors
// (accent/fg at the exact alphas the v1 sheets use) that flip with light/dark —
// NO per-app prefers-color-scheme override (css-model rule), no transition
// (the popover renders in its settled `.open` state).
import { defineRecipe } from "../recipe.ts";
import type { StyleObject } from "../types.ts";

// base.css input[type=text] chrome (the field the query is typed into).
export const autocompleteFieldRecipe: () => StyleObject = defineRecipe({
  baseStyle: {
    fontFamily: '"VT323", monospace',
    fontSize: "14px",
    letterSpacing: "0.03em",
    color: "rgb(var(--c-fg) / 0.9)",
    background: "var(--bg-input)",
    border: "1px solid rgb(var(--c-accent) / 0.4)",
    padding: "4px 6px",
    boxSizing: "border-box",
  },
});

// .cb-context-menu (css/cb-menu.css) — the floating option list surface, in its
// settled open state (full opacity, no scale/transition). Anchored at top:34px
// (left:0), matching the Run-dialog popup's offset below the input box.
export const autocompleteMenuRecipe: () => StyleObject = defineRecipe({
  baseStyle: {
    position: "absolute",
    left: "0",
    top: "34px",
    border: "1px solid rgb(var(--c-accent) / 0.55)",
    background: "var(--bg-window)",
    boxShadow: "2px 2px 0 rgb(var(--c-accent) / 0.2)",
    boxSizing: "border-box",
    fontFamily: '"VT323", monospace',
    fontSize: "14px",
  },
});

// .cb-context-menu-item.cb-run-suggestion (+ .is-highlighted) — one option row:
// an icon slot + label laid out in a flex row (gap:10px), the denser 4px 10px
// typeahead padding, and a 16px line-height so the glyph + text share a baseline.
export const autocompleteItemRecipe = defineRecipe({
  baseStyle: {
    display: "flex",
    alignItems: "center",
    gap: "10px",
    padding: "4px 10px",
    lineHeight: "16px",
    cursor: "var(--cursor-pointer)",
    color: "rgb(var(--c-fg) / 0.85)",
  },
  variants: {
    default: {},
    highlighted: {
      background: "rgb(var(--c-accent) / 0.32)",
      outline: "1px solid rgb(var(--c-accent) / 0.7)",
      outlineOffset: "-1px",
    },
  },
  defaultProps: { variant: "default" },
});
