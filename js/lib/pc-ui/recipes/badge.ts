// Badge recipe — the kind axis (count pill vs notification dot). Single source
// of the variant×base composition the Badge widget renders through
// (widget-variants-via-recipes: declarative recipe, NOT a hand-rolled lookup).
//
// Two kinds, both matched pixel-faithfully to their v1 originals:
//   - count → weave's `.console-badge` (js/apps/weave/style.css): a content-sized
//     inline-block pill, 11px / line-height 14px, padding 0 5px, border-radius
//     8px, --c-fg text on a 0.25 --c-accent fill. No min-width / letter-spacing /
//     flex-centering — v1 shrinks the capsule to its digits, so we do too.
//   - dot   → the taskbar `.cb-tray-dot` (css/cb-taskbar.css): a 6px round red
//     attention dot with a soft glow. v1 hardcodes #f44 with a 255 80 80 / 0.7
//     glow (NOT a theme token — the destructive --c-alert is a far darker red in
//     light mode), so the pixel-faithful dot uses those literal v1 reds.
//
// No geometry lives in baseStyle beyond the shared inline-block box-sizing — the
// widget owns no size axis here, so each kind fully defines its own box model.
import { defineRecipe } from "../recipe.ts";

export const badgeRecipe = defineRecipe({
  // Both kinds are plain content-sized inline-blocks (v1 uses no flex layout):
  // the count pill flows its digits, the dot is a fixed 6px square.
  baseStyle: {
    display: "inline-block",
    boxSizing: "border-box",
  },
  variants: {
    // weave's `.console-badge` count pill — rounded accent-tint capsule, sized
    // to its content (no min-width: v1's "3" pill is narrower than its "42" one).
    count: {
      padding: "0 5px",
      borderRadius: "8px",
      fontSize: "11px",
      lineHeight: "14px",
      background: "rgb(var(--c-accent) / 0.25)",
      color: "rgb(var(--c-fg))",
    },
    // taskbar `.cb-tray-dot` notification dot — 6px round red with a soft glow.
    // v1's literal #f44 + rgba(255, 80, 80, 0.7) glow (token --c-alert is too
    // dark in light mode), reproduced exactly for pixel parity.
    dot: {
      width: "6px",
      height: "6px",
      borderRadius: "50%",
      background: "#f44",
      boxShadow: "0 0 4px rgba(255, 80, 80, 0.7)",
    },
  },
  defaultProps: { variant: "count" },
});
