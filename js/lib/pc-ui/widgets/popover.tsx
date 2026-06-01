// Popover widget — the styled floating-panel SURFACE (widget-pixel-parity).
// Matches v1's body-mounted popover panel (js/apps/buzz/popover.js +
// popover-styles.css `.cb-buzz-smiley-popover`): a bg-window fill, a 1px
// accent/0.55 border, and the 2px 2px 0 accent/0.2 hard offset shadow — NO
// arrow tail in v1, so the default render is a plain bordered panel.
//
// SCOPE: this builds only the VISUAL panel — the bordered surface wrapping
// arbitrary body content. The floating behavior v1's openPopover() owns
// (anchor/point positioning, dismiss-on-outside-click, Escape, the single-
// active invariant) is a separate pc-os concern; this widget renders the panel
// statically wherever it's placed. An `open: false` panel returns nothing.
//
// The panel chrome resolves through ../recipes/popover.ts (the variant axis:
// `plain` = v1-faithful no-tail; `above`/`below` = an opt-in arrow tail pointing
// toward the anchor). `placement` selects which arrowed variant; `arrow: false`
// (v1's value) forces `plain` regardless. Token-only colors, var(--cursor-*).
//
//   Popover({ open: true, body: "Popover body content." })   // plain panel
//   Popover({ open: true, placement: "above", arrow: true })  // down-tail
//   Popover({ open: true, children: SmileyGrid() })           // rich body
//
// Pure data builder, no DOM (lives under js/lib/pc-ui/). Reactive function
// children pass through verbatim (never invoked here). Returns an inert
// ElementSpec, or `null` when closed.
import { Box } from "../primitives.ts";
import { popoverRecipe } from "../recipes/popover.ts";
import type { ElementSpec, StyleObject, WidgetTree } from "../types.ts";

export type PopoverPlacement = "above" | "below";

export interface PopoverProps {
  /** Whether the panel is shown. A closed popover renders nothing (returns null). */
  open?: boolean;
  /** Which side of its (notional) anchor the panel sits on — drives the arrow's edge. Default "above" (v1's default). */
  placement?: PopoverPlacement;
  /** Show a triangular arrow tail pointing toward the anchor. Default false — v1 has no tail. */
  arrow?: boolean;
  /** Convenience text body, rendered inside the panel when no `children` are given. */
  body?: WidgetTree;
  /** Panel inner padding (default "4px 10px", matching v1's text-body popover panel). */
  padding?: string;
  /** Rich panel content (a grid, list, etc.); takes precedence over `body`. Reactive function children survive verbatim. */
  children?: WidgetTree;
  style?: StyleObject;
}

export function Popover(props: PopoverProps = {}): ElementSpec | null {
  const open = props.open ?? true;
  if (!open) return null;

  const arrow = props.arrow === true;
  const placement: PopoverPlacement = props.placement ?? "above";
  // arrow:false (v1) → the plain no-tail panel; arrow:true → the placement-keyed
  // arrowed variant (the tail points toward the anchor).
  const variant = arrow ? placement : "plain";

  const style: StyleObject = {
    ...popoverRecipe({ variant }),
    padding: props.padding ?? "4px 10px",
    ...props.style,
  };

  // children win over body; a single child / reactive accessor reaches the spec
  // unwrapped so a function child is preserved uncalled.
  const content: WidgetTree = props.children != null ? props.children : props.body;

  return (
    <Box role="dialog" data-popover="" style={style}>
      {content}
    </Box>
  ) as ElementSpec;
}
