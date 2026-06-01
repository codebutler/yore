// ContextMenu — the styled popup-menu SURFACE (spec §UI custom-elements
// cb-menu; v1 css/cb-menu.css `.cb-context-menu`). A pixel-faithful port of the
// generic context menu used everywhere a menu pops up (Filer file menus, desktop
// right-click, taskbar/tray menus, toolbar dropdowns): a bordered, accent-tinted
// panel listing item rows.
//
// FLOATING IS A SEPARATE CONCERN. This widget owns only the visual panel + its
// rows — the box model, typography, accent border/shadow, hover tint, separators
// and headers. Anchoring/positioning/flip/open-animation/safe-zone live in the
// pc-os menu host, which mounts this surface into a body-level shadow. The
// gallery renders the panel statically.
//
// ITEM SHAPE (mirrors v1's item objects):
//   - { separator: true }              → a hairline separator row.
//   - { header: "Label" }              → a dim, letter-spaced section heading.
//   - { label, icon?, disabled?, current?, hasSubmenu? } → a selectable row.
// `icon` renders a 14px leading glyph; `hasSubmenu` pins a ▸ arrow to the right;
// `current` carries the accent-tint checked state; `disabled` dims + inert. Plain
// text rows are block <div>s (v1's default item layout); only icon/submenu rows
// adopt v1's `.has-submenu` flex strip — so the label baseline matches v1 exactly.
//
// EMOTION-ONLY, data-* HOOKS (v2 CSS model — no .cb-*/px- classes):
//   - panel → [data-context-menu]; rows → [data-context-menu-item] /
//     [data-context-menu-separator] / [data-context-menu-header].
//   - per-row state is [data-disabled] / [data-current] (NOT v1's .is-disabled /
//     .is-current classes), driving the inline state styles.
// Token-only colors (rgb(var(--c-*) / α)); cursor via var(--cursor-*). Pure data
// builder, no DOM. data-* attrs are set DIRECTLY on the JSX.
import { Box, Text } from "../primitives.ts";
import { Icon } from "./icon.tsx";
import type { ElementSpec, StyleObject, WidgetTree } from "../types.ts";

// One menu item — a selectable row, a separator, or a section header. The three
// forms are distinguished by which discriminant key is present (matches v1's
// buildRow: `separator` / `header` first, otherwise a labelled row).
export interface ContextMenuItem {
  // Row label (selectable rows). Ignored when `separator`/`header` is set.
  label?: string;
  // A hairline separator instead of a row.
  separator?: boolean;
  // A dim section heading instead of a selectable row.
  header?: string;
  // Leading 14px glyph name (resolved by recipes/icon.ts).
  icon?: string;
  // Dimmed + non-interactive (v1 .is-disabled).
  disabled?: boolean;
  // Accent-tinted "checked"/selected state (v1 .is-current).
  current?: boolean;
  // Pins a right-edge ▸ arrow marking a submenu parent (v1 .has-submenu).
  hasSubmenu?: boolean;
  // Fires on row activation (suppressed when disabled). The pc-os host wires
  // close-on-activate; the surface only forwards the click.
  onSelect?: () => void;
}

export interface ContextMenuProps {
  items: ContextMenuItem[];
  style?: StyleObject;
}

// ── Panel surface — v1 `.cb-context-menu` (sans the fixed positioning + open
// animation, which the floating host owns). A plain BLOCK container (v1's
// `.cb-context-menu` is not flex), so rows stack on the normal block flow and
// inherit v1's exact vertical metrics. min-width 120px, accent hairline border +
// offset accent shadow, window-background fill, VT323/14. ──
//
// box-sizing: border-box is LOAD-BEARING. v1 chrome runs under base.css's global
// `* { box-sizing: border-box }`, so its `min-width: 120px` is the BORDER-box
// width (the 1px border lives inside the 120px). v2 emotion-realized widgets have
// no such global reset and default to content-box — without this pin, the 1px
// border sits OUTSIDE the 120px min-width, rendering a 122px-wide panel (2px too
// wide), which reads as a panel-position + width shift across the whole diff.
// Same fix the window titlebar / table / webview widgets carry.
const PANEL_STYLE: StyleObject = {
  boxSizing: "border-box",
  minWidth: "120px",
  border: "1px solid rgb(var(--c-accent) / 0.55)",
  background: "var(--bg-window)",
  boxShadow: "2px 2px 0 rgb(var(--c-accent) / 0.2)",
  fontFamily: "'VT323', monospace",
  fontSize: "14px",
};

// ── Selectable row — v1 `.cb-context-menu-item`. A plain block <div> (NOT a flex
// box) so the inline label flows on the block baseline exactly as v1 does — the
// flex layout is opt-in (icon/submenu rows only), matching v1 where `display:
// flex` lives on `.has-submenu`/`.has-radio`/`.has-check`, never the base row.
// Hover tints the row; [data-current] carries the accent-tint checked state;
// [data-disabled] dims + blocks pointer events. ──
const ITEM_STYLE: StyleObject = {
  padding: "6px 10px",
  cursor: "var(--cursor-pointer)",
  color: "rgb(var(--c-fg) / 0.85)",
  "&:hover": { background: "rgb(var(--c-accent) / 0.1)" },
  "&[data-current]": { background: "rgb(var(--c-accent) / 0.18)" },
  "&[data-disabled]": {
    cursor: "var(--cursor-default)",
    color: "rgb(var(--c-fg) / 0.35)",
    pointerEvents: "none",
  },
};

// v1's `.cb-context-menu-item.has-submenu` flex layout — applied ONLY to rows
// that carry a leading icon or a right-pinned submenu arrow, so the label can
// fill the row (`.cb-context-menu-label { flex: 1 1 auto }`) and the arrow hugs
// the right edge. Plain text rows stay block (see ITEM_STYLE).
const ITEM_FLEX_STYLE: StyleObject = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: "12px",
};

// v1 `.cb-context-menu-label` — fills the row (only meaningful in the flex
// layout) so a submenu arrow hugs the right edge.
const LABEL_STYLE: StyleObject = { flex: "1 1 auto" };

// v1 `.cb-context-menu-icon` — the 14px leading glyph with a 6px right gap and a
// slight optical baseline drop.
const ICON_STYLE: StyleObject = {
  marginRight: "6px",
  verticalAlign: "-0.18em",
  flex: "0 0 auto",
};

// v1 `.cb-context-menu-arrow` — the dim ▸ submenu indicator.
const ARROW_STYLE: StyleObject = { opacity: 0.7, fontSize: "0.9em" };

// v1 `.cb-context-menu-separator` — a 1px accent hairline with 2px vertical room.
const SEPARATOR_STYLE: StyleObject = {
  height: "1px",
  margin: "2px 0",
  background: "rgb(var(--c-accent) / 0.35)",
};

// v1 `.cb-context-menu-header` — dim, letter-spaced 11px section heading with a
// bottom accent rule (the top rule on non-first headers is a v1 detail the
// static surface omits; the floating host's repeated-header case is rare).
const HEADER_STYLE: StyleObject = {
  padding: "4px 10px",
  borderBottom: "1px solid rgb(var(--c-accent) / 0.4)",
  fontSize: "11px",
  letterSpacing: "0.05em",
  color: "rgb(var(--c-fg) / 0.55)",
};

function row(it: ContextMenuItem): ElementSpec {
  if (it.separator) {
    return (<Box data-context-menu-separator="" style={SEPARATOR_STYLE} />) as ElementSpec;
  }
  if (it.header != null) {
    return (
      <Box data-context-menu-header="" style={HEADER_STYLE}>
        {it.header}
      </Box>
    ) as ElementSpec;
  }
  // A plain text row is a block <div> with an inline label span (v1's default
  // layout). Only rows carrying an icon or a submenu arrow switch to the flex
  // strip — matching v1, where `display: flex` is opt-in via `.has-submenu`.
  const needsFlex = !!it.icon || !!it.hasSubmenu;
  const children: WidgetTree = needsFlex
    ? [
        it.icon ? <Icon name={it.icon} size={14} style={ICON_STYLE} /> : null,
        <Text style={LABEL_STYLE}>{it.label}</Text>,
        it.hasSubmenu ? <Text style={ARROW_STYLE}>{"▸"}</Text> : null,
      ]
    : it.label;
  const style: StyleObject = needsFlex ? { ...ITEM_STYLE, ...ITEM_FLEX_STYLE } : ITEM_STYLE;
  return (
    <Box
      role="menuitem"
      data-context-menu-item=""
      data-disabled={it.disabled ? "" : undefined}
      data-current={it.current ? "" : undefined}
      style={style}
      onClick={it.disabled ? undefined : it.onSelect}
    >
      {children}
    </Box>
  ) as ElementSpec;
}

/**
 * Renders the styled context-menu panel surface for `items`. Returns an inert
 * ElementSpec — a bordered accent-tinted column of rows (separators, headers,
 * selectable items with optional leading icon, right-pinned submenu arrow, and
 * disabled/current states). Positioning, the open animation, and close-on-select
 * are the floating host's job; this is the panel the host mounts.
 */
export function ContextMenu(props: ContextMenuProps): ElementSpec {
  const style: StyleObject = { ...PANEL_STYLE, ...props.style };
  return (
    <Box role="menu" data-context-menu="" style={style}>
      {props.items.map(row)}
    </Box>
  ) as ElementSpec;
}
