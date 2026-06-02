// Menu host machinery — the host-realm engine that opens a data-driven menu
// (context menu, app-toolbar dropdown, tray menu) on the shared seams:
// mountInBody (float above windows) + computePlacement (point-anchored, clamps
// to the viewport) + popup-registry (Esc / click-outside / owner-close cascade).
// The pc-os/menu imperative facade and the declarative Menu/ContextMenu widgets
// both drive this. Faithful emotion port of v1 css/cb-menu.css.
//
// SCOPE (this slice): flat items — item / separator / header, with icon + label,
// disabled lock, click→action→close, plus v1's initial-highlight on the first
// activatable row (a freshly-opened menu matches v1's settled open look).
// DEFERRED (noted for follow-up): nested submenus (hover-open + safe-zone),
// interactive keyboard nav (arrow/Enter moving the highlight), radio/check
// indicators, the scale+fade entrance animation.
import { mountInBody } from "./renderer.ts";
import { computePlacement } from "./popover-placement.ts";
import { registerPopup, closePopup, type PopupKind } from "/js/system/popup-registry.ts";
import { Box, Text } from "/js/lib/pc-ui/primitives.ts";
import { Icon } from "/js/lib/pc-ui/widgets/icon.tsx";
import type { ElementSpec, StyleObject, WidgetTree } from "/js/lib/pc-ui/types.ts";

export interface MenuItem {
  label?: string;
  icon?: string;
  onClick?: () => void;
  separator?: boolean;
  header?: string;
  disabled?: boolean;
}

export interface OpenMenuOpts {
  x: number;
  y: number;
  items: MenuItem[];
  // "contextmenu" (default) | "menu" — drives Esc precedence in the registry.
  kind?: PopupKind;
  // Owning window instanceKey (window-close/app-quit cascade); null = system.
  ownerWindow?: string | null;
  onClose?: () => void;
}

// ── Styles (verbatim port of css/cb-menu.css) ────────────────────────────────
const MENU_STYLE: StyleObject = {
  minWidth: "120px",
  border: "1px solid rgb(var(--c-accent) / 0.55)",
  background: "var(--bg-window)",
  boxShadow: "2px 2px 0 rgb(var(--c-accent) / 0.2)",
  fontFamily: '"VT323", monospace',
  fontSize: "14px",
  overflow: "hidden",
};
const ITEM_STYLE: StyleObject = {
  display: "flex",
  alignItems: "center",
  padding: "6px 10px",
  cursor: "var(--cursor-pointer)",
  color: "rgb(var(--c-fg) / 0.85)",
  whiteSpace: "nowrap",
  "&:hover": { background: "rgb(var(--c-accent) / 0.1)" },
};
const ITEM_DISABLED: StyleObject = {
  opacity: 0.4,
  cursor: "var(--cursor-default)",
  pointerEvents: "none",
};
// v1 css/cb-menu.css `.cb-context-menu-item.is-highlighted` — the row the
// keyboard wiring (js/context-menu-keyboard.js) auto-selects on open (first
// activatable item, or the first `is-current` item if any). It's an accent
// fill + a 1px inset outline. We render this initial-highlight state so a
// freshly-opened menu matches v1's settled open look.
const ITEM_HIGHLIGHTED: StyleObject = {
  background: "rgb(var(--c-accent) / 0.32)",
  outline: "1px solid rgb(var(--c-accent) / 0.7)",
  outlineOffset: "-1px",
};
const HEADER_STYLE: StyleObject = {
  padding: "4px 10px",
  borderBottom: "1px solid rgb(var(--c-accent) / 0.4)",
  fontSize: "11px",
  letterSpacing: "0.05em",
  color: "rgb(var(--c-fg) / 0.55)",
};
const SEPARATOR_STYLE: StyleObject = {
  // v1 css/cb-menu.css `.cb-context-menu-separator`: a 1px accent rule with a
  // 2px (not 4px) vertical margin — a thin gap, not a tall blank band.
  height: "1px",
  margin: "2px 0",
  background: "rgb(var(--c-accent) / 0.35)",
};

function renderMenu(items: MenuItem[], onSelect: (it: MenuItem) => void): ElementSpec {
  // v1 auto-highlights the first activatable row on open (the first `is-current`
  // item if any, else the first non-disabled item). Match that initial state.
  const firstActive = items.findIndex(
    (it) => !it.separator && it.header == null && it.disabled !== true,
  );
  const rows: WidgetTree[] = items.map((it, i) => {
    if (it.separator) return Box({ style: SEPARATOR_STYLE });
    if (it.header != null) return Box({ style: HEADER_STYLE, children: it.header });
    const disabled = it.disabled === true;
    const kids: WidgetTree = [];
    if (it.icon) kids.push(Icon({ name: it.icon, size: 14, style: { marginRight: "6px" } }));
    kids.push(Text({ children: it.label ?? "" }));
    const style: StyleObject = disabled
      ? { ...ITEM_STYLE, ...ITEM_DISABLED }
      : i === firstActive
        ? { ...ITEM_STYLE, ...ITEM_HIGHLIGHTED }
        : ITEM_STYLE;
    return Box({
      role: "menuitem",
      style,
      onClick: disabled ? undefined : () => onSelect(it),
      children: kids,
    });
  });
  return Box({ role: "menu", style: MENU_STYLE, children: rows });
}

let menuSeq = 0;

// Open a menu at viewport point (x, y). Returns a handle to close it
// programmatically; the registry also closes it on Esc / click-outside / the
// owner window closing.
export function openMenuAt(opts: OpenMenuOpts): { close: () => void } {
  const id = `menu-${++menuSeq}`;
  const handle = mountInBody(
    renderMenu(opts.items, (it) => {
      // Close the menu first, then run the action (an action may open another
      // popup/dialog; the menu should already be gone).
      closePopup(id);
      it.onClick?.();
    }),
  );

  // Measure the realized menu, then place it point-anchored (drops down-right
  // from the click, flipping/clamping near a viewport edge). Synchronous, so the
  // browser paints it already at the final position (no flash from the 0,0 mount).
  const rect = handle.el.getBoundingClientRect();
  const vp = { width: window.innerWidth || 1024, height: window.innerHeight || 768 };
  // gap 0: a point-anchored menu sits AT the click (its top-left corner = the
  // point), not offset below it — matches v1 menus. pad still clamps near edges.
  const pos = computePlacement(
    { x: opts.x, y: opts.y, width: 0, height: 0 },
    { width: rect.width, height: rect.height },
    "bottom-start",
    vp,
    0,
  );
  handle.el.style.left = `${pos.x}px`;
  handle.el.style.top = `${pos.y}px`;

  registerPopup({
    id,
    kind: opts.kind ?? "contextmenu",
    ownerWindow: opts.ownerWindow ?? null,
    parent: null,
    closeOnFocusLoss: true,
    closeOnClickOutside: true,
    closeOnEsc: true,
    close: () => {
      handle.dispose();
      opts.onClose?.();
    },
    el: () => handle.el,
  });

  return { close: () => closePopup(id) };
}
