// Chip recipe — the calendar attendee-token look (spec §Widget catalog; the
// canonical v1 source is js/apps/calendar/editor.js renderChips() +
// js/apps/calendar/style.css .cal-editor-attendee-chip, NOT the dead .filter-btn
// CSS). A single source of the chip's box model, resolved through the recipe
// grammar (widget-variants-via-recipes: declarative recipe, NOT a hand-rolled
// map). Token-only colors throughout.
//
// The chip is an inline-flex pill: an accent-tinted fill, a 1px accent border,
// a 10px border-radius, 12px text, and asymmetric padding (more on the left so a
// trailing remove × hugs the right edge). The `variant` axis carries the two
// surfaces v1 renders the token in:
//   • solid  — the calendar attendee chip (accent/0.18 fill, accent/0.3 border).
//   • outline — a borderless-fill variant for low-emphasis contexts (transparent
//               fill, the same accent border) — used where a chip labels without
//               competing with the surrounding fill.
// State branches (`&:hover`) live inside the style blocks so they resolve to one
// merged StyleObject the widget hands to emotion.
import { defineRecipe } from "../recipe.ts";

export const chipRecipe = defineRecipe({
  // The shared pill geometry every variant builds on. Padding is asymmetric —
  // 1px 4px 1px 8px in v1 — so a leading label sits 8px in and a trailing ×
  // hugs the right at 4px. gap:4px separates the label from the × glyph.
  baseStyle: {
    display: "inline-flex",
    alignItems: "center",
    gap: "4px",
    padding: "1px 4px 1px 8px",
    borderRadius: "10px",
    fontSize: "12px",
    // v1's `.cal-editor-attendee-chip` sets no line-height — the span inherits
    // the body's default (`normal`), so the pill is exactly its 12px content +
    // `normal` leading + 1px×2 padding + 1px×2 border tall. Forcing 1.4 here
    // inflated the height ~2.4px, which read as a vertical-offset border ring in
    // the diff. Match v1: `normal`.
    lineHeight: "normal",
    border: "1px solid transparent",
    // v1 inherits the body foreground (base.css `body { color: rgb(var(--c-fg)
    // / 0.9) }`) — restated here so the chip renders identically in any host.
    color: "rgb(var(--c-fg) / 0.9)",
  },
  variants: {
    // The calendar attendee chip — accent-tinted fill + accent border.
    solid: {
      background: "rgb(var(--c-accent) / 0.18)",
      borderColor: "rgb(var(--c-accent) / 0.3)",
    },
    // Transparent fill, same accent border — a quieter label token.
    outline: {
      background: "transparent",
      borderColor: "rgb(var(--c-accent) / 0.3)",
    },
  },
  defaultProps: { variant: "solid" },
});
