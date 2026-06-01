// TokenField recipe — a bordered field holding removable "token" pills + a
// trailing text input (widget-pixel-parity, Stage 3). v1 has NO dedicated
// token-field component; the look is the mail compose recipient row
// (js/apps/mail/compose.js) built from the css/base.css form aesthetic, exactly
// as the v1 gallery renders it (scripts/visual/widgets/v1-gallery/boot.js
// §"token-field"). This recipe re-creates THAT geometry in emotion, token-only.
//
// Three named blocks the widget composes:
//   • frame — the bordered field box: flex-wrap row, align-center, 4px gap,
//             1px accent/0.4 border, --bg-input fill, 4px 6px padding,
//             30px min-height, border-box. VT323/14 (0.03em tracking inherited
//             from base.css html/body) so the pills + input read at the v1 size.
//   • token — one recipient pill: inline-flex, align-center, 3px gap,
//             1px 6px padding, 13px text, accent/0.16 fill, 1px accent/0.4
//             border, fg/0.9. The trailing close glyph sits at 11px / 0.6 opacity.
//   • input — the trailing free-text entry: flex 1 1 60px, min-width 60px, NO
//             border / background / padding / outline (so it disappears into the
//             frame), placeholder at fg/0.4 (base.css ::placeholder).
//
// v1 exercises no variants here, so the blocks are static. EMOTION-ONLY,
// token-only colors (accent/fg at the exact alphas the v1 markup uses) that flip
// with light/dark — NO per-app prefers-color-scheme override (css-model rule),
// no transition.
import { defineRecipe } from "../recipe.ts";
import type { StyleObject } from "../types.ts";

// The bordered field box (mail compose recipient row frame).
export const tokenFieldFrameRecipe: () => StyleObject = defineRecipe({
  baseStyle: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: "4px",
    border: "1px solid rgb(var(--c-accent) / 0.4)",
    background: "var(--bg-input)",
    padding: "4px 6px",
    minHeight: "30px",
    boxSizing: "border-box",
    // VT323/14 + 0.03em tracking matches base.css html/body, the inherited
    // metrics the v1 pills + input render at.
    fontFamily: '"VT323", monospace',
    fontSize: "14px",
    letterSpacing: "0.03em",
  },
});

// One recipient pill (the accent-tinted bordered token).
export const tokenFieldTokenRecipe: () => StyleObject = defineRecipe({
  baseStyle: {
    display: "inline-flex",
    alignItems: "center",
    gap: "3px",
    padding: "1px 6px",
    fontSize: "13px",
    background: "rgb(var(--c-accent) / 0.16)",
    border: "1px solid rgb(var(--c-accent) / 0.4)",
    color: "rgb(var(--c-fg) / 0.9)",
  },
});

// The trailing free-text input — borderless / transparent so it blends into the
// frame; placeholder picks up base.css's ::placeholder fg/0.4.
export const tokenFieldInputRecipe: () => StyleObject = defineRecipe({
  baseStyle: {
    flex: "1 1 60px",
    minWidth: "60px",
    border: "0",
    background: "transparent",
    padding: "0",
    outline: "none",
    fontFamily: '"VT323", monospace',
    fontSize: "14px",
    letterSpacing: "0.03em",
    color: "rgb(var(--c-fg) / 0.9)",
    "&::placeholder": { color: "rgb(var(--c-fg) / 0.4)" },
  },
});
