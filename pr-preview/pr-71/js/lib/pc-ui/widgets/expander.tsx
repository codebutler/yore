// Expander widget — a disclosure group: a clickable header (chevron twisty +
// title + optional count) over a collapsible body (spec §Layout/chrome). Pixel
// port of v1's disclosure section: a `width:220px` block with a 1px accent/0.3
// border, an accent/0.06-tinted header row (chevron + title), and a padded body.
//
// The expanded ↔ collapsed look comes from expanderRecipe (recipes/expander.ts):
// the `data-collapsed` state branch rotates the chevron -90deg (down → right)
// and hides the body, through emotion descendant rules keyed off the
// twisty/body marker attrs. Clicking the header fires onToggle(next) — the host
// owns the open state and re-renders with the flipped `expanded` prop (the
// widget itself is stateless inert data).
//
// Token-only colors (rgb(var(--c-*) / α)); cursor via var(--cursor-pointer).
// Pure data builder, no DOM (lives under js/lib/pc-ui/).
import { Box, Text } from "../primitives.ts";
import { resolveIconUrl } from "../recipes/icon.ts";
import { expanderRecipe } from "../recipes/expander.ts";
import type { ElementSpec, StyleObject, WidgetTree } from "../types.ts";

// Header row — v1's disclosure header: a flex row (chevron + title) on an
// accent/0.06-tinted strip, dense 5px 8px padding, 6px gap, pointer cursor. The
// header carries NO explicit color — it inherits the body default (fg/0.9), so
// the chevron tints at fg/0.9 just as in v1. The title gets its fg/0.9 on its
// own span (below), matching v1's `<span style="color:fg/0.9">` markup.
const HEADER_STYLE: StyleObject = {
  display: "flex",
  alignItems: "center",
  gap: "6px",
  padding: "5px 8px",
  background: "rgb(var(--c-accent) / 0.06)",
  cursor: "var(--cursor-pointer)",
};

// Chevron glyph — v1's `px-chevron-down`: a SINGLE masked `.px-icon` span
// (display:inline-block, vertical-align:-0.125em, mask center/contain) at a
// fixed 14px box dimmed to 0.7 opacity. The glyph follows currentColor (the
// header's inherited fg/0.9), so it is NOT accent-tinted. Built as ONE element
// (not an Icon wrapped in a flex box — that extra wrapper shifted the glyph's
// baseline off v1's inline-block alignment). The marker data-attr + the
// collapsed-state rotation live directly on this span.
const TWISTY_URL = resolveIconUrl("chevron-down");
const TWISTY_STYLE: StyleObject = {
  display: "inline-block",
  width: "14px",
  height: "14px",
  verticalAlign: "-0.125em",
  flex: "0 0 auto",
  opacity: 0.7,
  backgroundColor: "currentColor",
  ...(TWISTY_URL
    ? {
        WebkitMask: `url("${TWISTY_URL}") center / contain no-repeat`,
        mask: `url("${TWISTY_URL}") center / contain no-repeat`,
      }
    : {}),
};

// Title span — v1 wraps the label in `<span style="color:fg/0.9">`; the text
// inherits the default UI font (VT323/14, mixed case, the body's 0.03em
// tracking) — NOT uppercased, no letter-spacing override.
const TITLE_STYLE: StyleObject = { color: "rgb(var(--c-fg) / 0.9)" };

// Count suffix — a dim 11px tag after the title (v1 omits it unless supplied).
const COUNT_STYLE: StyleObject = {
  color: "rgb(var(--c-fg) / 0.45)",
  fontSize: "11px",
  marginLeft: "4px",
};

// Body — v1's disclosure body: an 8px-padded block at fg/0.8 (the collapsed
// state branch sets display:none via the recipe).
const BODY_STYLE: StyleObject = {
  padding: "8px",
  color: "rgb(var(--c-fg) / 0.8)",
};

export interface ExpanderProps {
  /** Header label (the v1 group title; rendered as-typed, not uppercased). */
  title: string;
  /** Whether the body is shown. Host-owned; the widget is stateless. Default true. */
  expanded?: boolean;
  /** Optional dim count tag rendered after the title (e.g. "3"). */
  count?: string | number;
  /** Fired on header click with the next expanded state; the host flips `expanded`. */
  onToggle?: (next: boolean) => void;
  /** Body content (revealed when expanded). Reactive function children pass through verbatim. */
  children?: WidgetTree;
  style?: StyleObject;
}

/**
 * Renders a disclosure group: a chevron-twisty header (title + optional count)
 * over a collapsible body, framed by a 220px-wide accent border. The header's
 * click flips the open state via `onToggle(next)` — the host owns `expanded` and
 * re-renders. The collapsed look (chevron rotated -90deg, body hidden) is driven
 * by `expanderRecipe` through the `data-collapsed` state attr; the chevron and
 * body carry marker data-* the recipe's descendant rules key off. Children pass
 * through to the body verbatim.
 */
export function Expander(props: ExpanderProps): ElementSpec {
  const expanded = props.expanded !== false;
  const onToggle = props.onToggle;

  const style: StyleObject = {
    ...expanderRecipe({ variant: expanded ? "open" : "collapsed" }),
    ...props.style,
  };

  return (
    <Box
      style={style}
      data-expander=""
      data-collapsed={expanded ? undefined : ""}
    >
      <Box
        role="button"
        tabIndex={0}
        style={HEADER_STYLE}
        onClick={onToggle ? () => onToggle(!expanded) : undefined}
      >
        <Text style={TWISTY_STYLE} data-expander-twisty="" />
        <Text style={TITLE_STYLE}>{props.title}</Text>
        {props.count != null ? (
          <Box data-expander-count="" style={COUNT_STYLE}>
            {String(props.count)}
          </Box>
        ) : null}
      </Box>
      <Box data-expander-body="" style={BODY_STYLE}>
        {props.children}
      </Box>
    </Box>
  ) as ElementSpec;
}
