// Badge widget — a small count pill or a notification dot (spec §Content). Thin
// composition over the Box primitive; the kind matrix (count pill vs dot) comes
// from badgeRecipe (recipes/badge.ts — declarative recipe, NOT a hand-rolled
// map).
//
// Two kinds, matched pixel-faithfully to v1:
//   - count (default) → weave's `.console-badge` rounded accent-tint pill. The
//     `count` prop is rendered as the pill's text content; a reactive accessor
//     (`() => errors()`) survives verbatim so a live count re-renders at the
//     realize() seam. `children` overrides `count` for non-numeric labels
//     (buzz renders "42%").
//   - dot → the taskbar `.cb-tray-dot` 6px round red attention dot (no content).
//
// Selector hooks are data-* set directly on the JSX (data-badge / data-kind);
// all colors come from the theme tokens. Pure data builder, no DOM (lives under
// js/lib/pc-ui/) — returns an inert ElementSpec.
import { Box } from "../primitives.ts";
import { badgeRecipe } from "../recipes/badge.ts";
import type { ElementSpec, StyleObject, WidgetTree } from "../types.ts";

export type BadgeVariant = "count" | "dot";

export interface BadgeProps {
  /** Pill vs notification dot. Defaults to the count pill. */
  variant?: BadgeVariant;
  /** Count rendered as the pill's text (count variant only). A reactive
   *  accessor — `() => n()` — survives uncalled for a live count. */
  count?: number | string | (() => number | string);
  /** Overrides `count` as the pill content (e.g. buzz's "42%"). */
  children?: WidgetTree;
  /** Extra call-site style merged last (e.g. positioning). */
  style?: StyleObject;
  class?: string;
}

export function Badge(props: BadgeProps = {}): ElementSpec {
  const variant: BadgeVariant = props.variant ?? "count";
  const style: StyleObject = {
    ...badgeRecipe({ variant }),
    ...(props.style ?? {}),
  };

  // The dot carries no content; the count pill renders `children` (override) or
  // `count`. The accessor passes through verbatim so a reactive count re-renders.
  const content: WidgetTree =
    variant === "dot"
      ? null
      : props.children != null
        ? props.children
        : (props.count as WidgetTree);

  return (
    <Box
      role={variant === "count" ? "status" : "presentation"}
      data-badge=""
      data-kind={variant}
      style={style}
      class={props.class}
    >
      {content}
    </Box>
  ) as ElementSpec;
}
