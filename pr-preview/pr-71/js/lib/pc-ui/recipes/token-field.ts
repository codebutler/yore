// TokenField recipe — a flex-wrap row of removable "token" pills above an
// "+ Add …" affordance line (widget-pixel-parity, Stage 3). The pixel-parity
// target is the Calendar event-editor attendee picker (js/apps/calendar/
// editor.js renderChips() + style.css .cal-editor-attendee-chip), exactly as the
// v1 gallery renders it (scripts/visual/widgets/v1-gallery/boot.js §"token-field").
// This recipe re-creates THAT geometry in emotion, token-only.
//
// Three named blocks the widget composes (NO outer border / fill — v1 is a bare
// column box, the chips + add-line stacked):
//   • frame — the column wrapper: flex column, 4px gap, the field width. No
//             border, no background, no min-height (v1's outer box is bare).
//   • chips — the pill row: flex, wrap, 4px gap.
//   • token — one attendee pill: inline-flex, align-center, 4px gap,
//             padding 1px 4px 1px 8px, font-size 12px, accent/0.18 fill,
//             1px accent/0.3 border, border-radius 10px. The trailing remove
//             button sits at font-size 11px / padding 0 2px and carries a
//             cancel glyph (px-cancel) at 1em (= 11px), full currentColor.
//   • add   — the "+ Add invitee" affordance line: font-size 13px,
//             accent/0.9 color, pointer cursor (v1's <summary>, rendered as a
//             plain text line in the gallery).
//
// v1 exercises no variants here, so the blocks are static. EMOTION-ONLY,
// token-only colors (accent/fg at the exact alphas the v1 markup uses) that flip
// with light/dark — NO per-app prefers-color-scheme override (css-model rule),
// no transition.
import { defineRecipe } from "../recipe.ts";
import type { StyleObject } from "../types.ts";

// The column wrapper (chips row + add-line stacked). Bare — no border / fill.
export const tokenFieldFrameRecipe: () => StyleObject = defineRecipe({
  baseStyle: {
    display: "flex",
    flexDirection: "column",
    gap: "4px",
    boxSizing: "border-box",
  },
});

// The pill row — wraps the tokens.
export const tokenFieldChipsRecipe: () => StyleObject = defineRecipe({
  baseStyle: {
    display: "flex",
    flexWrap: "wrap",
    gap: "4px",
  },
});

// One attendee pill (the accent-tinted, rounded token).
export const tokenFieldTokenRecipe: () => StyleObject = defineRecipe({
  baseStyle: {
    display: "inline-flex",
    alignItems: "center",
    gap: "4px",
    // v1 chip padding is asymmetric: tighter on the right (next to the remove
    // button) than the left (next to the label).
    padding: "1px 4px 1px 8px",
    fontSize: "12px",
    background: "rgb(var(--c-accent) / 0.18)",
    border: "1px solid rgb(var(--c-accent) / 0.3)",
    borderRadius: "10px",
  },
});

// The remove button inside a pill — transparent, borderless, 11px, padding 0 2px.
// Carries the cancel glyph; v1's button inherits the chip's (default fg) color at
// full opacity.
export const tokenFieldRemoveRecipe: () => StyleObject = defineRecipe({
  baseStyle: {
    display: "inline-flex",
    alignItems: "center",
    background: "transparent",
    border: "none",
    color: "inherit",
    fontSize: "11px",
    padding: "0 2px",
    cursor: "var(--cursor-pointer)",
  },
});

// The "+ Add invitee" affordance line below the chips (v1's picker <summary>).
export const tokenFieldAddRecipe: () => StyleObject = defineRecipe({
  baseStyle: {
    fontSize: "13px",
    color: "rgb(var(--c-accent) / 0.9)",
    cursor: "var(--cursor-pointer)",
  },
});
