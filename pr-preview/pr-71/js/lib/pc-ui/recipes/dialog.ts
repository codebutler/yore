// Dialog button recipe — the action-row buttons of a system dialog
// (widget-pixel-parity, Stage 3). The v1 form is css/cb-dialog.css's
// `.cb-dialog-btn` (+ `.primary`) plus the gallery's danger override at
// scripts/visual/widgets/v1-gallery/boot.js §buildDialog. This recipe
// re-creates THOSE exact button looks in emotion, token-only.
//
// Base (`.cb-dialog-btn`, css/cb-dialog.css:69-79):
//   VT323 15px, letter-spacing 0.05em, background var(--bg-button),
//   border 1px solid rgb(var(--c-fg) / 0.55), color rgb(var(--c-fg) / 0.9),
//   padding 3px 16px, min-width 72px, cursor pointer.
//
// Box model — match v1's NATIVE <button> exactly. v1 buttons inherit
// `line-height: 18px` from base.css's `button {}` rule (css/base.css:264) and
// center their label on that 18px line-box, NOT via flexbox. An inline-flex +
// `align-items: center` + `line-height: 1.2` box rounds its fractional height
// 1px taller in the action row's `align-items: center` flow, shifting the whole
// button row up 1px off v1. So this uses the SAME `display: inline-block` +
// `text-align: center` + `line-height: 18px` text layout a real button gets —
// the row then lands pixel-identical to v1.
//
// Variants:
//   default — the base look (Cancel button).
//   primary — `.cb-dialog-btn.primary` (cb-dialog.css:89-93): accent-tinted
//             fill 0.18, border accent/0.7, color accent/0.95.
//   danger  — the gallery's inline danger override (Delete button): the
//             v1 gallery stamps `border-color:rgb(200 60 60 / 0.7);
//             color:rgb(200 60 60);background:rgb(200 60 60 / 0.12)` on top of
//             the base `.cb-dialog-btn`. A hardcoded alert red is the one
//             legitimate non-token color here — it mirrors v1's own literal.
//
// Hover + focus branches use emotion nested selectors (`&:hover`, `&:focus`),
// matching the v1 rules (cb-dialog.css:80-87, 94-96). The focus branch is v1's
// `.cb-dialog-btn:focus` dashed accent ring (outline-offset 2px) — the default
// (OK) button carries it when the dialog focuses it on open. Cursors via
// var(--cursor-*).
import { defineRecipe } from "../recipe.ts";

export const dialogButtonRecipe = defineRecipe({
  baseStyle: {
    // Native-button text layout (see header): inline-block + centered text on an
    // 18px line-box, matching css/base.css's `button {}` — NOT flex centering.
    display: "inline-block",
    textAlign: "center",
    boxSizing: "border-box",
    fontFamily: '"VT323", monospace',
    fontSize: "15px",
    letterSpacing: "0.05em",
    lineHeight: "18px",
    background: "var(--bg-button)",
    border: "1px solid rgb(var(--c-fg) / 0.55)",
    color: "rgb(var(--c-fg) / 0.9)",
    padding: "3px 16px",
    minWidth: "72px",
    cursor: "var(--cursor-pointer)",
    "&:hover": {
      background: "rgb(var(--c-accent) / 0.12)",
      borderColor: "rgb(var(--c-accent) / 0.7)",
      color: "rgb(var(--c-accent) / 1)",
    },
    // v1 `.cb-dialog-btn:focus` (cb-dialog.css:85-87): a dashed accent ring set
    // 2px off the border — the focus affordance on the default (OK) button.
    "&:focus": {
      outline: "1px dashed rgb(var(--c-accent) / 0.55)",
      outlineOffset: "2px",
    },
  },
  variants: {
    default: {},
    primary: {
      background: "rgb(var(--c-accent) / 0.18)",
      borderColor: "rgb(var(--c-accent) / 0.7)",
      color: "rgb(var(--c-accent) / 0.95)",
      "&:hover": { background: "rgb(var(--c-accent) / 0.28)" },
    },
    danger: {
      // v1's literal alert red (gallery buildDialog inline override).
      background: "rgb(200 60 60 / 0.12)",
      borderColor: "rgb(200 60 60 / 0.7)",
      color: "rgb(200 60 60)",
      "&:hover": { background: "rgb(200 60 60 / 0.2)" },
    },
  },
  defaultProps: { variant: "default" },
});
