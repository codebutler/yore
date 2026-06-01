// Menu widget — the generic context-menu PANEL (spec §UI custom-elements; v1
// js/menu.js `openMenu`/`openContextMenu` + css/cb-menu.css). This is the
// styled, scrollable surface + its rows; the floating/positioning + the
// grow-in animation are a separate pc-os concern (the host positions the
// panel at a click point and runs the `.open` scale/fade). The gallery renders
// the panel statically in its settled open state.
//
//   Menu({ items: [
//     { label: "New",  accel: "Ctrl+N" },
//     { label: "Open…", accel: "Ctrl+O" },
//     { separator: true },
//     { label: "Quit", accel: "Ctrl+Q" },
//   ]})
//
// Each item row is the v1 `.cb-context-menu-item`: a 6px 10px line, fg/0.85,
// with the accent/0.1 hover tint. Rows lay out as a flex row (icon? + label +
// trailing check/arrow), matching v1's `has-submenu`/`has-radio`/`icon`
// layouts — the trailing slot hugs the right edge regardless of label length.
// v1 has NO accelerator column, so an item's `accel` is never rendered.
// State (highlighted / current / disabled / submenu-open) resolves through
// menuItemRecipe (recipes/menu.ts); the panel / header / separator chrome
// through menuPanelRecipe / menuHeaderRecipe / menuSeparatorRecipe.
//
// EMOTION-ONLY, data-* HOOKS (v2 CSS model — no .cb-*/px- classes): the panel
// carries [data-menu], item rows [data-menu-item] (+ [data-state] for the
// active state, [data-current]/[data-disabled] flags), separators
// [data-menu-separator], headers [data-menu-header] — all stamped DIRECTLY on
// the JSX (the data-* passthrough), never via spec.attrs surgery. Token-only
// colors (rgb(var(--c-*) / α)) that flip with light/dark, cursors via
// var(--cursor-*).
//
// Pure data builder, no DOM (lives under js/lib/pc-ui/); returns an inert
// ElementSpec.
import { Box, Text } from "../primitives.ts";
import { Icon } from "./icon.tsx";
import {
  menuPanelRecipe,
  menuHeaderRecipe,
  menuSeparatorRecipe,
  menuItemRecipe,
} from "../recipes/menu.ts";
import type { ElementSpec, StyleObject, WidgetTree } from "../types.ts";

/** One activatable row: a label, an optional leading icon, a trailing
 * submenu arrow / current-check, plus the v1 selection/disabled states. */
export interface MenuItem {
  /** Row text. */
  label: string;
  /** Accepted in the data shape for callers, but NOT rendered — v1's menu has
   * no accelerator column, so the row shows its label only (v1 parity). */
  accel?: string;
  /** Leading 14px glyph name (resolved by Icon → pixelarticons by default). */
  icon?: string;
  /** Dim + inert (v1 `.is-disabled`); onSelect is suppressed. */
  disabled?: boolean;
  /** Checked row — accent tint + a trailing check glyph (v1 `.is-current`). */
  current?: boolean;
  /** Keyboard-focused row — accent fill + inset outline (v1 `.is-highlighted`). */
  highlighted?: boolean;
  /** Submenu parent — renders a trailing chevron; `open` holds the row tinted. */
  submenu?: boolean;
  /** Held-open submenu parent (v1 `.has-submenu.is-open`). */
  open?: boolean;
  /** Fired on click for a non-disabled leaf row. */
  onSelect?: () => void;
}

/** A non-interactive section caption (v1 `.cb-context-menu-header`). */
export interface MenuHeader {
  header: string;
}

/** A horizontal rule between rows (v1 `.cb-context-menu-separator`). */
export interface MenuSeparator {
  separator: true;
}

export type MenuEntry = MenuItem | MenuHeader | MenuSeparator;

export interface MenuProps {
  /** Ordered rows: activatable items, separators, and section headers. */
  items: MenuEntry[];
  /** Extra style merged onto the panel root (e.g. a min-width override). */
  style?: StyleObject;
}

function isSeparator(e: MenuEntry): e is MenuSeparator {
  return (e as MenuSeparator).separator === true;
}
function isHeader(e: MenuEntry): e is MenuHeader {
  return typeof (e as MenuHeader).header === "string";
}

// The active state for menuItemRecipe — highlighted wins over current/open,
// disabled is its own dim branch. Mirrors v1's class precedence.
function itemState(it: MenuItem): string {
  if (it.disabled) return "disabled";
  if (it.highlighted) return "highlighted";
  if (it.open) return "open";
  if (it.current) return "current";
  return "default";
}

// A row's label fills the line; the icon (if any) leads, the trailing slot
// (check / chevron) hugs the right edge. v1 lays the icon-/submenu-/indicator
// rows out as a flex row for exactly this — we apply it uniformly so the
// trailing slot lines up. v1's menu has NO accelerator column, so an item's
// `accel` is intentionally not rendered (label-only parity).
const LABEL_STYLE: StyleObject = { flex: "1 1 auto" };
const ICON_STYLE: StyleObject = { marginRight: "6px" };
// The submenu chevron (v1 `.cb-context-menu-arrow`: 0.9em, 0.7 opacity).
const ARROW_STYLE: StyleObject = {
  marginLeft: "12px",
  flex: "0 0 auto",
  fontSize: "0.9em",
  opacity: 0.7,
};
// The trailing check on a `current` row (v1 `.is-current::after`: a 0.9em
// check mask at 0.7 opacity).
const CHECK_STYLE: StyleObject = {
  marginLeft: "12px",
  flex: "0 0 auto",
  opacity: 0.7,
};

function MenuItemRow(it: MenuItem): ElementSpec {
  const state = itemState(it);
  // The row is a flex line so the trailing slot right-aligns. menuItemRecipe
  // carries the padding/color/hover + the active-state branch.
  const style: StyleObject = {
    ...menuItemRecipe({ variant: state }),
    display: "flex",
    alignItems: "center",
  };

  const children: WidgetTree[] = [];
  if (it.icon) {
    children.push(<Icon name={it.icon} size={14} style={ICON_STYLE} />);
  }
  children.push(
    <Text data-menu-label="" style={LABEL_STYLE}>
      {it.label}
    </Text>,
  );
  // Trailing slot: a submenu chevron, else the current-check. v1's menu has no
  // accelerator column, so `accel` is never rendered (label-only parity).
  if (it.submenu) {
    children.push(<Text style={ARROW_STYLE}>▸</Text>);
  } else if (it.current) {
    children.push(<Icon name="check" size={13} style={CHECK_STYLE} />);
  }

  return (
    <Box
      role="menuitem"
      data-menu-item=""
      data-state={state}
      data-current={it.current ? "" : undefined}
      data-disabled={it.disabled ? "" : undefined}
      style={style}
      onClick={it.disabled || !it.onSelect ? undefined : () => it.onSelect!()}
    >
      {children}
    </Box>
  ) as ElementSpec;
}

/** Renders the context-menu panel: a token-styled surface stacking the given
 * rows (items / separators / headers). The panel matches v1's
 * `.cb-context-menu` box model exactly; positioning + the grow-in animation
 * are handled by the host when the menu is actually floated. */
export function Menu(props: MenuProps): ElementSpec {
  const rows: WidgetTree[] = props.items.map((entry) => {
    if (isSeparator(entry)) {
      return (
        <Box data-menu-separator="" style={menuSeparatorRecipe()} />
      ) as ElementSpec;
    }
    if (isHeader(entry)) {
      return (
        <Box role="presentation" data-menu-header="" style={menuHeaderRecipe()}>
          {entry.header}
        </Box>
      ) as ElementSpec;
    }
    return MenuItemRow(entry);
  });

  return (
    <Box
      role="menu"
      data-menu=""
      style={{ ...menuPanelRecipe(), ...props.style }}
    >
      {rows}
    </Box>
  ) as ElementSpec;
}
