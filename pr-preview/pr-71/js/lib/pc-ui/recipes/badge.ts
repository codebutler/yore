// Badge recipe — the kind axis (count pill vs notification dot). Single source
// of the variant×base composition the Badge widget renders through
// (widget-variants-via-recipes: declarative recipe, NOT a hand-rolled lookup).
//
// Two kinds, both matched pixel-faithfully to their v1 originals:
//   - count → weave's `.console-badge` (js/apps/weave/style.css): a rounded
//     accent-tint pill, 11px, padding 0 5px, border-radius 8px, --c-fg text on
//     a 0.25 --c-accent fill. The canonical count pill across weave/buzz.
//   - dot   → the taskbar `.cb-tray-dot` (css/cb-taskbar.css): a 6px round red
//     attention dot with a soft glow. v1's literal #f44 maps to the --c-alert
//     destructive-red token (the same token the clock's red second hand uses),
//     so the dot stays theme-aware while reading as the v1 red.
//
// Token-only colors (rgb(var(--c-*) / α)); no geometry lives in baseStyle — the
// widget owns no size axis here, so each kind fully defines its own box model.
import { defineRecipe } from "../recipe.ts";

export const badgeRecipe = defineRecipe({
  // Shared by both kinds: an inline-flex centered box with the inherited UI font.
  baseStyle: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    boxSizing: "border-box",
    flex: "0 0 auto",
  },
  variants: {
    // weave's `.console-badge` count pill — rounded accent-tint capsule.
    count: {
      minWidth: "14px",
      padding: "0 5px",
      borderRadius: "8px",
      fontSize: "11px",
      lineHeight: "16px",
      letterSpacing: "0.02em",
      textAlign: "center",
      background: "rgb(var(--c-accent) / 0.25)",
      color: "rgb(var(--c-fg))",
    },
    // taskbar `.cb-tray-dot` notification dot — 6px round red with a soft glow.
    dot: {
      width: "6px",
      height: "6px",
      borderRadius: "50%",
      background: "rgb(var(--c-alert))",
      boxShadow: "0 0 4px rgb(var(--c-alert) / 0.7)",
    },
  },
  defaultProps: { variant: "count" },
});
