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
// `current` carries the accent-tint checked state; `disabled` dims + inert.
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
// animation, which the floating host owns). min-width 120px, accent hairline
// border + offset accent shadow, window-background fill, VT323/14. ──
const PANEL_STYLE: StyleObject = {
  display: "flex",
  flexDirection: "column",
  minWidth: "120px",
  border: "1px solid rgb(var(--c-accent) / 0.55)",
  background: "var(--bg-window)",
  boxShadow: "2px 2px 0 rgb(var(--c-accent) / 0.2)",
  fontFamily: "'VT323', monospace",
  fontSize: "14px",
};

// ── Selectable row — v1 `.cb-context-menu-item`. Icon rows lay out as an inline
// flex strip (icon + label, optional right-pinned arrow). Hover tints the row;
// [data-current] carries the accent-tint checked state; [data-disabled] dims +
// blocks pointer events. ──
const ITEM_STYLE: StyleObject = {
  display: "flex",
  alignItems: "center",
  gap: "6px",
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

// v1 `.cb-context-menu-label` — the label fills the row so a submenu arrow hugs
// the right edge.
const LABEL_STYLE: StyleObject = { flex: "1 1 auto" };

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
  const children: WidgetTree = [
    it.icon ? <Icon name={it.icon} size={14} /> : null,
    <Text style={LABEL_STYLE}>{it.label}</Text>,
    it.hasSubmenu ? <Text style={ARROW_STYLE}>{"▸"}</Text> : null,
  ];
  return (
    <Box
      role="menuitem"
      data-context-menu-item=""
      data-disabled={it.disabled ? "" : undefined}
      data-current={it.current ? "" : undefined}
      style={ITEM_STYLE}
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
  const style: StyleObject = { ...PANEL_STYLE, ...(props.style ?? {}) };
  return (
    <Box role="menu" data-context-menu="" style={style}>
      {props.items.map(row)}
    </Box>
  ) as ElementSpec;
}
