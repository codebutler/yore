// Document-window titlebar-button recipe — the 11×11 pixel-art chrome squares
// (close / minimize / maximize / collapse) on the OS-9 window titlebar
// (widget-pixel-parity, Stage 3). The v1 form is css/cb-window.css's
// `cb-close, cb-minimize, cb-maximize, cb-collapse` rule (lines 261-274) plus
// the dirty-state close tint (lines 281-293). This recipe re-creates THOSE
// exact button looks in emotion, token-only — NO `.cb-*` class hooks, no v1 CSS
// adoption. The glyphs (X / minus / plus / shade line) are HOVER-only in v1
// (opacity:0 at rest), so at rest the squares are empty boxes — exactly what the
// captured v1 shot shows; the widget renders no glyph.
//
// Base (css/cb-window.css:261-274):
//   display block, position relative, 11×11, border 1px solid rgb(var(--c-fg) /
//   0.7), background var(--bg-button), color rgb(var(--c-fg) / 0.7), cursor
//   pointer. (box-sizing:border-box so the border sits inside the 11px box,
//   matching the live cb-window's UA box model where width is the content/border
//   total via the component's default.)
//
// Variants:
//   default — the base look (minimize / maximize / collapse, and a clean close).
//   dirty   — the unsaved-changes close tint (css/cb-window.css:288-289):
//             background color-mix(in srgb, rgb(200 60 60) 28%, var(--bg-button)).
//             The literal alert red is v1's own hardcoded value (mirrors the
//             dialog danger button — the one legitimate non-token color, copied
//             verbatim from the v1 source).
import { defineRecipe } from "../recipe.ts";

export const titlebarButtonRecipe = defineRecipe({
  baseStyle: {
    display: "block",
    position: "relative",
    boxSizing: "border-box",
    width: "11px",
    height: "11px",
    flex: "0 0 auto",
    border: "1px solid rgb(var(--c-fg) / 0.7)",
    background: "var(--bg-button)",
    color: "rgb(var(--c-fg) / 0.7)",
    cursor: "var(--cursor-pointer)",
  },
  variants: {
    default: {},
    // Unsaved-changes close tint — v1's literal alert red mixed 28% into
    // the button background (css/cb-window.css:288-289).
    dirty: {
      background: "color-mix(in srgb, rgb(200 60 60) 28%, var(--bg-button))",
    },
  },
  defaultProps: { variant: "default" },
});
