// Label recipe — the full 8-variant typography matrix (spec §Widget catalog).
// The single source of the Label widget's variant composition
// (widget-variants-via-recipes: declarative recipe, not a hand-rolled map).
//
// Pixel-matched to v1, whose "Label" is base.css body typography + a handful of
// per-variant inline looks (scripts/visual/widgets/v1-gallery boot.js `label`):
//   default  color fg/0.9
//   muted    color fg/0.55
//   caption  11px · uppercase · letter-spacing 0.06em · fg/0.55
//   heading  18px · fg/0.95
//   code     VT323 monospace · fg/0.9
//   link     accent/0.95 · underlined · pointer cursor
//   value    18px · fg/0.95 · tabular-nums
//   error    red (the --c-alert destructive token — v1 used the literal
//            rgb(200 60 60); the project rule is token-only, and --c-alert is the
//            error/destructive red, so the residual is the token's exact shade).
//
// No baseStyle: the v2 Label is a bare <span> with no shared base — each variant
// is self-contained, and the widget layers the shared size baseline (font-family
// / font-size / line-height / letter-spacing matching base.css body) underneath,
// which the size-overriding variants (caption/heading/value) replace.
import { defineRecipe } from "../recipe.ts";

export const labelRecipe = defineRecipe({
  variants: {
    default: { color: "rgb(var(--c-fg) / 0.9)" },
    muted: { color: "rgb(var(--c-fg) / 0.55)" },
    caption: {
      fontSize: "11px",
      color: "rgb(var(--c-fg) / 0.55)",
      textTransform: "uppercase",
      letterSpacing: "0.06em",
    },
    heading: { fontSize: "18px", color: "rgb(var(--c-fg) / 0.95)" },
    code: {
      fontFamily: '"VT323", monospace',
      color: "rgb(var(--c-fg) / 0.9)",
    },
    link: {
      color: "rgb(var(--c-accent) / 0.95)",
      textDecoration: "underline",
      cursor: "var(--cursor-pointer)",
    },
    value: {
      fontSize: "18px",
      color: "rgb(var(--c-fg) / 0.95)",
      fontVariantNumeric: "tabular-nums",
    },
    error: { color: "rgb(var(--c-alert))" },
  },
  defaultProps: { variant: "default" },
});
