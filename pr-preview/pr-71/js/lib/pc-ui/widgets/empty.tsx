// Empty widget — the empty-state placeholder (spec §Data; v1 <cb-empty> +
// css/cb-empty.css). A dim, italic, centered "No X yet" message that fills a
// list/preview region when there's nothing to show.
//
// A thin composition over the Box primitive: the layout matrix (inline vs
// overlay) and the size scale come from emptyRecipe (recipes/empty.ts —
// declarative recipe, NOT a hand-rolled map). All colors come from the theme
// tokens (css/tokens.css); the placeholder is inert (`pointer-events: none`),
// matching v1.
//
// Two layout modes, mirroring v1's `:host` vs `:host([data-overlay])`:
//   - inline  (default) → drops into flow as a `display: block` message.
//   - overlay           → absolutely positioned, flex-centered over a
//     positioned sibling (the parent must be `position: relative`). Padding
//     collapses to 0 so the size axis only drives font-size in this mode.
//
// A `[data-empty]` selector hook is set directly on the JSX so call sites /
// tests can target the placeholder. Pure data builder, no DOM (lives under
// js/lib/pc-ui/). Authored in JSX: `<Box>` routes through jsx() → Box(props),
// so the emitted inert ElementSpec is identical to a direct composition.
import { Box } from "../primitives.ts";
import { emptyRecipe } from "../recipes/empty.ts";
import type { ElementSpec, StyleObject, WidgetTree } from "../types.ts";

export type EmptyVariant = "inline" | "overlay";
export type EmptySize = "sm" | "md" | "lg";

export interface EmptyProps {
  /** Layout mode: in-flow `inline` (default) or absolutely-centered `overlay`. */
  variant?: EmptyVariant;
  /** Size scale; `md` is the v1-faithful 13px message. */
  size?: EmptySize;
  /** Placeholder message. Children take precedence over `text` when both are set. */
  text?: string;
  style?: StyleObject;
  /** Hidden when true (mirrors v1's `hidden` attribute) — renders nothing visible. */
  hidden?: boolean;
  children?: WidgetTree;
}

export function Empty(props: EmptyProps = {}): ElementSpec {
  const variant: EmptyVariant = props.variant ?? "inline";
  const size: EmptySize = props.size ?? "md";

  const style: StyleObject = {
    ...emptyRecipe({ variant, size }),
    // The recipe applies size AFTER the variant, so the size's padding would
    // override overlay's `padding: 0`; re-collapse it here so the overlay
    // variant stays flex-centered with no padding (v1 `:host([data-overlay])`).
    ...(variant === "overlay" ? { padding: "0" } : {}),
    ...(props.hidden ? { display: "none" } : {}),
    ...(props.style ?? {}),
  };

  // Children win over `text`; a reactive function child passes through verbatim.
  const children: WidgetTree =
    props.children != null ? props.children : (props.text ?? "");

  const spec = (
    <Box role="status" data-empty="" style={style}>
      {children}
    </Box>
  ) as ElementSpec;
  return spec;
}
