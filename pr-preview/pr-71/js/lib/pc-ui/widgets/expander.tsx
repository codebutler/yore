// Expander widget — a disclosure group: a clickable header (chevron twisty +
// title + optional count) over a collapsible body (spec §Layout/chrome). Pixel
// port of v1's `.cb-buzz-group` (js/apps/buzz/template.html +
// js/apps/buzz/style.css): the Buzz buddy-list "Online Now" / "Rooms" /
// "Contacts" sections, plus the same shape behind the native <details> drawers
// in Calendar/Wire.
//
// The expanded ↔ collapsed look comes from expanderRecipe (recipes/expander.ts):
// the `data-collapsed` state branch rotates the chevron -90deg and hides the
// body, through emotion descendant rules keyed off the twisty/body marker attrs.
// Clicking the header fires onToggle(next) — the host owns the open state and
// re-renders with the flipped `expanded` prop (the widget itself is stateless
// inert data).
//
// Token-only colors (rgb(var(--c-*) / α)); cursor via var(--cursor-pointer).
// Pure data builder, no DOM (lives under js/lib/pc-ui/).
import { Box } from "../primitives.ts";
import { Icon } from "./icon.tsx";
import { expanderRecipe } from "../recipes/expander.ts";
import type { ElementSpec, StyleObject, WidgetTree } from "../types.ts";

// Header row — v1 `.cb-buzz-group-header`: dense uppercase VT323/12 label on an
// accent-tinted strip with an accent bottom border, pointer cursor.
const HEADER_STYLE: StyleObject = {
  display: "flex",
  alignItems: "center",
  padding: "3px 8px",
  fontSize: "12px",
  letterSpacing: "0.08em",
  textTransform: "uppercase",
  color: "rgb(var(--c-fg) / 0.7)",
  background: "rgb(var(--c-accent) / 0.05)",
  borderBottom: "1px solid rgb(var(--c-accent) / 0.2)",
  cursor: "var(--cursor-pointer)",
};

// Chevron slot — v1 `.cb-buzz-group-twisty`: a fixed 1em accent-tinted glyph
// box that rotates under the collapsed state branch (handled by the recipe).
// The marker data-attr + rotation live on this Box (the Icon stays plain); the
// accent tint flows to the glyph through currentColor.
const TWISTY_STYLE: StyleObject = {
  display: "inline-flex",
  alignItems: "center",
  width: "1em",
  color: "rgb(var(--c-accent) / 0.7)",
  marginRight: "0.25em",
};

// Count suffix — v1 `.cb-buzz-group-count`: a dim 11px tag after the title.
const COUNT_STYLE: StyleObject = {
  color: "rgb(var(--c-fg) / 0.45)",
  fontSize: "11px",
  marginLeft: "4px",
};

// Body — v1 `.cb-buzz-group-list`: a flush list container (the collapsed state
// branch sets display:none via the recipe).
const BODY_STYLE: StyleObject = {
  margin: "0",
  padding: "2px 0",
};

export interface ExpanderProps {
  /** Header label, rendered uppercase (the v1 group title). */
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
 * over a collapsible body. The header's click flips the open state via
 * `onToggle(next)` — the host owns `expanded` and re-renders. The collapsed look
 * (chevron rotated -90deg, body hidden) is driven by `expanderRecipe` through the
 * `data-collapsed` state attr; the chevron and body carry marker data-* the
 * recipe's descendant rules key off. Children pass through to the body verbatim.
 */
export function Expander(props: ExpanderProps): ElementSpec {
  const expanded = props.expanded !== false;
  const onToggle = props.onToggle;

  const style: StyleObject = {
    ...expanderRecipe({ variant: expanded ? "open" : "collapsed" }),
    ...(props.style ?? {}),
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
        <Box style={TWISTY_STYLE} data-expander-twisty="">
          <Icon name="chevron-down" size={16} />
        </Box>
        {props.title}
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
