// Label widget — 8 variants × 3 sizes (spec §Widget catalog).
//
// A thin composition over the Text primitive: the variant matrix comes from
// labelRecipe (recipes/label.ts — declarative recipe, NOT a hand-rolled map);
// the widget layers the size axis (font-size / line-height) and the call-site
// style onto a <span>. Colors come strictly from the theme tokens
// (css/tokens.css) — never a hardcoded palette (CLAUDE.md §CSS conventions).
// Pure data builder, no DOM (lives under js/lib/pc-ui/).
import { Text } from "../primitives.ts";
import { labelRecipe } from "../recipes/label.ts";
import type { ElementSpec, StyleObject, WidgetTree } from "../types.ts";

export type LabelVariant =
  | "default"
  | "muted"
  | "caption"
  | "heading"
  | "code"
  | "link"
  | "value"
  | "error";
export type LabelSize = "sm" | "md" | "lg";

// Shared baseline mirroring v1's base.css body typography (font-family 'VT323',
// letter-spacing 0.03em, line-height normal) — applied to every Label so its
// rendering is independent of whatever the host shadow inherits. v1 has no
// explicit line-height on its label rows, so `normal` (the font's own metrics)
// is the faithful value, not a numeric multiplier.
const BASE_STYLE: StyleObject = {
  fontFamily: '"VT323", monospace',
  letterSpacing: "0.03em",
  lineHeight: "normal",
};

// Size → font-size. md is v1's body baseline (14px); the size-overriding
// variants (caption/heading/value) replace it via the recipe spread below.
const SIZE_STYLE: Record<LabelSize, StyleObject> = {
  sm: { fontSize: "12px" },
  md: { fontSize: "14px" },
  lg: { fontSize: "18px" },
};

export interface LabelProps {
  variant?: LabelVariant;
  size?: LabelSize;
  style?: StyleObject;
  class?: string;
  title?: string;
  children?: WidgetTree;
}

export function Label(props: LabelProps = {}): ElementSpec {
  const variant = props.variant ?? "default";
  const size = props.size ?? "md";
  const style: StyleObject = {
    ...BASE_STYLE,
    ...SIZE_STYLE[size],
    ...labelRecipe({ variant }),
    ...props.style,
  };
  // JSX over the Text primitive: `<Text .../>` → jsx(Text, props) → Text(props),
  // identical to the prior direct `Text({...})` call (same merged style, same
  // class/title/children channels) — the emitted <span> spec is unchanged. The
  // children pass through verbatim, so a reactive function child survives as a
  // function for the renderer's reactive slot.
  return (
    <Text style={style} class={props.class} title={props.title}>
      {props.children}
    </Text>
  ) as ElementSpec;
}
