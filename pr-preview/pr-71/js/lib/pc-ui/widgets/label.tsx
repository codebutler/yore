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

// Size → font-size / line-height. md is the inherited UI baseline. (The variant
// axis lives in labelRecipe; size is layered here. No variant sets font-size, so
// the two axes never conflict.)
const SIZE_STYLE: Record<LabelSize, StyleObject> = {
  sm: { fontSize: "12px", lineHeight: "1.3" },
  md: { fontSize: "14px", lineHeight: "1.4" },
  lg: { fontSize: "18px", lineHeight: "1.4" },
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
    ...SIZE_STYLE[size],
    ...labelRecipe({ variant }),
    ...(props.style ?? {}),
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
