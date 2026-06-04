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
// ITEM SHAPE is the canonical MenuEntry union (menu.tsx) — a discriminated union:
//   - { separator: true }              → a hairline separator row.
//   - { header: "Label" }              → a dim, letter-spaced section heading.
//   - { label, onSelect, icon?, disabled?, current?, items? } → a selectable row.
// `icon` renders a 14px leading glyph; `items` (submenu) pins a ▸ arrow to the
// right; `current` carries the accent-tint checked state; `disabled` dims + inert.
// Plain text rows are block <div>s (v1's default item layout); only icon/submenu
// rows adopt v1's `.has-submenu` flex strip — so the label baseline matches v1.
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
import type { MenuEntry, MenuItem } from "./menu.tsx";
import type { ElementSpec, StyleObject, WidgetTree } from "../types.ts";

// The row shape is THE canonical menu-row union (menu.tsx MenuEntry) — a true
// discriminated union (action | header | separator) with ONE callback name
// (`onSelect`). The submenu-parent indicator is the presence of `items` on a
// MenuItem row (static array or lazy thunk); a trailing ▸ renders automatically.
export type { MenuEntry, MenuItem, MenuHeader, MenuSeparator } from "./menu.tsx";

export interface ContextMenuProps {
  items: MenuEntry[];
  style?: StyleObject;
}

function isSeparator(e: MenuEntry): e is { separator: true } {
  // All three union members declare `separator` (true | never | undefined),
  // so the property is reachable without a cast — no `as` needed.
  return e.separator === true;
}
function isHeader(e: MenuEntry): e is { header: string } {
  // All three union members declare `header` (string | never | undefined),
  // so the property is reachable without a cast — no `as` needed.
  return typeof e.header === "string";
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

// v1 `.cb-context-menu-header` (css/cb-menu.css:27-36) — dim, letter-spaced
// 11px section heading with a bottom accent rule; non-first headers also carry
// a top rule separating them from the preceding row.
const HEADER_STYLE: StyleObject = {
  padding: "4px 10px",
  borderBottom: "1px solid rgb(var(--c-accent) / 0.4)",
  fontSize: "11px",
  letterSpacing: "0.05em",
  color: "rgb(var(--c-fg) / 0.55)",
  "&:not(:first-child)": {
    borderTop: "1px solid rgb(var(--c-accent) / 0.4)",
  },
};

// Right-aligned radio/check indicator base (v1 cb-menu.css:75-83).
// Sized 0.9em × 0.9em, masked SVG on currentColor.
const INDICATOR_BASE: StyleObject = {
  flex: "0 0 auto",
  width: "0.9em",
  height: "0.9em",
  backgroundColor: "currentColor",
};

// Radio off: circle.svg @ 0.35 (v1 cb-menu.css:84-88).
const INDICATOR_RADIO_OFF: StyleObject = {
  ...INDICATOR_BASE,
  mask: "url(img/icons/pixelarticons/circle.svg) center/contain no-repeat",
  WebkitMask: "url(img/icons/pixelarticons/circle.svg) center/contain no-repeat",
  opacity: 0.35,
};
// Radio on: radio-on.svg @ 1.0 (v1 cb-menu.css:89-93 — file lives in img/icons/pc/).
const INDICATOR_RADIO_ON: StyleObject = {
  ...INDICATOR_BASE,
  mask: "url(img/icons/pc/radio-on.svg) center/contain no-repeat",
  WebkitMask: "url(img/icons/pc/radio-on.svg) center/contain no-repeat",
  opacity: 1,
};
// Check off: checkbox.svg @ 0.45 (v1 cb-menu.css:94-98).
const INDICATOR_CHECK_OFF: StyleObject = {
  ...INDICATOR_BASE,
  mask: "url(img/icons/pixelarticons/checkbox.svg) center/contain no-repeat",
  WebkitMask: "url(img/icons/pixelarticons/checkbox.svg) center/contain no-repeat",
  opacity: 0.45,
};
// Check on: checkbox-on.svg @ 1.0 (v1 cb-menu.css:99-103).
const INDICATOR_CHECK_ON: StyleObject = {
  ...INDICATOR_BASE,
  mask: "url(img/icons/pixelarticons/checkbox-on.svg) center/contain no-repeat",
  WebkitMask: "url(img/icons/pixelarticons/checkbox-on.svg) center/contain no-repeat",
  opacity: 1,
};

function indicatorStyle(indicator: "radio" | "check", current: boolean): StyleObject {
  if (indicator === "radio") return current ? INDICATOR_RADIO_ON : INDICATOR_RADIO_OFF;
  return current ? INDICATOR_CHECK_ON : INDICATOR_CHECK_OFF;
}

function row(entry: MenuEntry): ElementSpec {
  if (isSeparator(entry)) {
    return <Box data-context-menu-separator="" style={SEPARATOR_STYLE} />;
  }
  if (isHeader(entry)) {
    return (
      <Box data-context-menu-header="" style={HEADER_STYLE}>
        {entry.header}
      </Box>
    );
  }
  const it: MenuItem = entry;
  const hasIndicator = it.indicator != null;
  const hasSubmenu = it.items != null;
  // Indicator rows always use flex space-between (v1 cb-menu.css:69-74).
  // Icon/submenu rows also use flex (v1's .has-submenu opt-in).
  // Plain text rows stay block (v1's default item layout).
  const needsFlex = hasIndicator || !!it.icon || hasSubmenu;

  // Indicator rows suppress the is-current accent-bg (v1 cb-menu.css:73).
  const itemStyle: StyleObject = needsFlex
    ? {
        ...ITEM_STYLE,
        ...ITEM_FLEX_STYLE,
        ...(hasIndicator ? { background: "transparent" } : {}),
      }
    : ITEM_STYLE;

  // Trailing slot: indicator wins over submenu arrow wins over nothing.
  // The .is-current CSS hover on [data-current] is NOT applied for indicator
  // rows (background: transparent above overrides it).
  const trailing = it.indicator != null
    ? <Box style={indicatorStyle(it.indicator, !!it.current)} />
    : hasSubmenu
    ? <Text style={ARROW_STYLE}>{"▸"}</Text>
    : null;

  const children: WidgetTree = needsFlex
    ? [
        it.icon ? <Icon name={it.icon} size={14} style={ICON_STYLE} /> : null,
        <Text style={LABEL_STYLE}>{it.label}</Text>,
        trailing,
      ]
    : it.label;

  return (
    <Box
      role="menuitem"
      data-context-menu-item=""
      data-disabled={it.disabled ? "" : undefined}
      data-current={it.current ? "" : undefined}
      data-indicator={it.indicator ?? undefined}
      style={itemStyle}
      onClick={it.disabled ? undefined : it.onSelect}
    >
      {children}
    </Box>
  );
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
  );
}
