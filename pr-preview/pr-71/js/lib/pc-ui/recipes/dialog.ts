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
// Hover branches use emotion nested selectors (`&:hover`), matching the v1
// rules (cb-dialog.css:80-84, 94-96). Cursors via var(--cursor-*).
import { defineRecipe } from "../recipe.ts";

export const dialogButtonRecipe = defineRecipe({
  baseStyle: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    boxSizing: "border-box",
    fontFamily: '"VT323", monospace',
    fontSize: "15px",
    letterSpacing: "0.05em",
    lineHeight: "1.2",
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
