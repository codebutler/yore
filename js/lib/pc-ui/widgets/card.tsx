// Card widget — the titled bordered panel (the v2 port of v1's `.cb-panel` /
// `.cb-panel-title`, css/base.css; rendered by Internals' perf + Storage-usage
// panels). A flex column that stacks an uppercase dim title above its content.
//
// The variant matrix comes from cardRecipe (recipes/card.ts — declarative
// recipe, NOT a hand-rolled map): `default` carries the 1px accent border + faint
// accent fill + 8px 10px padding; `flush` strips the chrome for the bare
// title-on-content look. The title row is a child Box with the v1 `.cb-panel-title`
// type (12px uppercase, 0.06em tracking, fg/0.6); the content slot follows below.
//
// Token-only colors (rgb(var(--c-*) / α)). Selector hooks are data-* set directly
// on the JSX (`data-card` on the root, `data-card-title` on the title) — not
// classnames. Reactive function children pass through verbatim to the content
// slot. Pure data builder, no DOM (lives under js/lib/pc-ui/); returns an inert
// ElementSpec.
import { Box } from "../primitives.ts";
import { cardRecipe } from "../recipes/card.ts";
import type { ElementSpec, StyleObject, WidgetTree } from "../types.ts";

export type CardVariant = "default" | "flush";

// v1 `.cb-panel-title`: small uppercase dim heading above the content.
const TITLE_STYLE: StyleObject = {
  fontSize: "12px",
  textTransform: "uppercase",
  letterSpacing: "0.06em",
  color: "rgb(var(--c-fg) / 0.6)",
};

export interface CardProps {
  /** Uppercase dim heading rendered above the content. Omit for a title-less panel. */
  title?: WidgetTree;
  /** `flush` drops the border / background / padding chrome (v1 `[data-flush]`). */
  variant?: CardVariant;
  style?: StyleObject;
  /** Panel content, stacked below the title. Reactive function children pass through verbatim. */
  children?: WidgetTree;
}

/**
 * Renders a titled bordered panel: an uppercase dim title row above a content
 * stack, in a 1px accent-bordered, accent-tinted box (or chrome-less when
 * `variant="flush"`). `title` and `children` are independent slots — pass either
 * or both; reactive function children reach the content slot uncalled.
 */
export function Card(props: CardProps = {}): ElementSpec {
  const style: StyleObject = {
    ...cardRecipe({ variant: props.variant ?? "default" }),
    ...props.style,
  };
  const titleNode =
    props.title != null ? (
      <Box data-card-title="" style={TITLE_STYLE}>
        {props.title}
      </Box>
    ) : null;

  // [title?, ...content] — title omitted leaves the children verbatim so a single
  // string / accessor content child reaches the spec unwrapped (reactive function
  // children survive uncalled).
  // WidgetTree includes `undefined`, so `props.children` already satisfies it.
  const children: WidgetTree = titleNode
    ? [titleNode, ...(props.children == null ? [] : [props.children])]
    : props.children;

  return (
    <Box data-card="" role="group" style={style}>
      {children}
    </Box>
  );
}
