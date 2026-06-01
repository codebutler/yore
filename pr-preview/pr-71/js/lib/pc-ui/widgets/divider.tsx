// Divider widget — v1's 1px accent rule (the context-menu / Start-menu
// separator and the mail-preview <hr>), extracted as a real widget. Composes
// the dividerRecipe (recipes/divider.ts — the declarative variant matrix, NOT
// an ad-hoc style spread) over a Box.
//
// HOW IT WORKS NOW: the recipe owns the line's tint + block margin for the
// horizontal case (the only case v1 ships); the widget layers the orientation
// geometry on top. A horizontal divider is a full-width 1px line (`alignSelf:
// stretch` so it spans its flex parent); a vertical divider is a full-height
// 1px line with the margin axis swapped to the inline axis. The element is a
// plain emotion-styled <div> carrying a [data-divider] hook (+ a data-
// orientation hook for vertical) — NOT a `.cb-*-separator` class or an <hr>
// tag (v2 model: emotion paints, data-* is the query surface). Non-interactive.
//
// Token-only colors (rgb(var(--c-accent) / α)). Pure data builder, no DOM
// (lives under js/lib/pc-ui/) — returns an inert ElementSpec.
import { Box } from "../primitives.ts";
import { dividerRecipe } from "../recipes/divider.ts";
import type { ElementSpec, StyleObject } from "../types.ts";

// The v1 separator flavor: `menu` (context-menu, the canonical accent/0.35 rule
// with 2px block margin), `start` (Start-menu, same tint flush), `rule` (the
// mail-preview <hr>, a lighter accent/0.25 border-top with 8px block margin).
export type DividerVariant = "menu" | "start" | "rule";
export type DividerOrientation = "horizontal" | "vertical";

export interface DividerProps {
  // Which v1 separator to reproduce (recipe's variant axis). Defaults to the
  // canonical context-menu separator.
  variant?: DividerVariant;
  // `horizontal` (default) draws a full-width 1px line; `vertical` draws a
  // full-height 1px line with the margin swapped to the inline axis.
  orientation?: DividerOrientation;
  style?: StyleObject;
}

export function Divider(props: DividerProps = {}): ElementSpec {
  const variant = props.variant ?? "menu";
  const orientation = props.orientation ?? "horizontal";
  const base = dividerRecipe({ variant });

  // The recipe expresses the horizontal geometry (block-axis margin + a 1px
  // line drawn either as a fill `height` or, for `rule`, a `border-top`).
  // Orientation supplies the dimension/stretch; vertical also rotates the
  // margin and the rule's border edge to the inline axis.
  const geometry: StyleObject =
    orientation === "vertical"
      ? variant === "rule"
        ? { width: "0", alignSelf: "stretch", borderTop: "none", borderLeft: "1px solid rgb(var(--c-accent) / 0.25)", margin: "0 8px" }
        : { width: "1px", alignSelf: "stretch", margin: variant === "menu" ? "0 2px" : "0" }
      : variant === "rule"
        ? { height: "0", alignSelf: "stretch" }
        : { height: "1px", alignSelf: "stretch" };

  const style: StyleObject = {
    ...base,
    ...geometry,
    ...(props.style ?? {}),
  };

  // [data-divider] is the query/selection hook; vertical also carries
  // [data-orientation] so the rare vertical case is findable. Set DIRECTLY on
  // the JSX — Box's data-* passthrough forwards them into the spec's attrs.
  return (
    <Box
      role="separator"
      data-divider=""
      data-orientation={orientation === "vertical" ? "vertical" : undefined}
      aria-orientation={orientation}
      style={style}
    />
  ) as ElementSpec;
}
