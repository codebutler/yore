// Menu host machinery — the host-realm engine that opens a data-driven menu
// (context menu, app-toolbar dropdown, tray menu) on the shared seams:
// mountInBody (float above windows) + computePlacement (point-anchored, clamps
// to the viewport) + popup-registry (Esc / click-outside / owner-close cascade).
// The pc-os/menu imperative facade and the declarative Menu/ContextMenu widgets
// both drive this. Faithful emotion port of v1 css/cb-menu.css.
//
// Canonical MenuEntry rows — action / separator / header, with icon + label,
// disabled lock, click→action→close, plus v1 keyboard nav
// (ArrowUp/Down/Home/End/Enter/Space/Escape/Tab/typeahead) via the shared
// menu-keyboard-nav helper routed through pc-os/keyboard.pushHandler.
// Nested submenus (hover-open + safe-zone) and radio/check indicators are
// deferred to later slices.
import { mountInBody } from "./renderer.ts";
import { computePlacement } from "./popover-placement.ts";
import { registerPopup, closePopup, type PopupKind } from "/js/runtime/boot/popup-registry.ts";
import { wireMenuKeyboardNav, snapshotNavStates, type NavItem } from "./menu-keyboard-nav.ts";
import { Icon } from "/js/ui/widgets/icon.tsx";
import { Box, Text } from "/js/ui/primitives.ts";
import type { MenuEntry, MenuItem, MenuHeader, MenuSeparator } from "/js/ui/widgets/menu.tsx";
import type { ElementSpec, StyleObject, WidgetTree } from "/js/ui/types.ts";

// The host consumes the canonical menu-row union (menu.tsx MenuEntry) — a
// discriminated union (action | header | separator) with ONE callback name
// (`onSelect`).
export type { MenuEntry, MenuItem, MenuHeader, MenuSeparator } from "/js/ui/widgets/menu.tsx";

export interface OpenMenuOpts {
  x: number;
  y: number;
  items: MenuEntry[];
  // "contextmenu" (default) | "menu" — drives Esc precedence in the registry.
  kind?: PopupKind;
  // Owning window instanceKey (window-close/app-quit cascade); null = system.
  ownerWindow?: string | null;
  onClose?: () => void;
}

// All three MenuEntry members declare `separator` and `header` (as their
// discriminant value or as `never`), so accessing them needs no cast.
function isSeparator(e: MenuEntry): e is MenuSeparator {
  return e.separator === true;
}
function isHeader(e: MenuEntry): e is MenuHeader {
  return typeof e.header === "string";
}

// ── Styles (verbatim port of css/cb-menu.css) ────────────────────────────────
const MENU_STYLE: StyleObject = {
  display: "flex",
  flexDirection: "column",
  minWidth: "120px",
  border: "1px solid rgb(var(--c-accent) / 0.55)",
  background: "var(--bg-window)",
  boxShadow: "2px 2px 0 rgb(var(--c-accent) / 0.2)",
  fontFamily: '"VT323", monospace',
  fontSize: "14px",
  overflow: "hidden",
  // Open+close animation (v1 css/cb-menu.css:23-26):
  //   scale(0.94)→scale(1) + opacity 0→1 on open; reverse on close.
  //   transform-origin: top left (the anchored corner of the menu).
  transformOrigin: "top left",
  transform: "scale(0.94)",
  opacity: 0,
  transition: "transform 100ms ease-out, opacity 100ms ease-out",
  // data-state="open": fully visible; data-state="closing": reverse.
  '&[data-state="open"]': { transform: "scale(1)", opacity: 1 },
  '&[data-state="closing"]': { transform: "scale(0.94)", opacity: 0, pointerEvents: "none" },
};
const ITEM_STYLE: StyleObject = {
  display: "flex",
  alignItems: "center",
  padding: "6px 10px",
  cursor: "var(--cursor-pointer)",
  color: "rgb(var(--c-fg) / 0.85)",
  whiteSpace: "nowrap",
  "&:hover": { background: "rgb(var(--c-accent) / 0.1)" },
  // v1 css/cb-menu.css:51 — .cb-context-menu-item.is-current: persistent
  // accent bg + a trailing check-glyph ::after mask (independent of the
  // keyboard-nav transient highlight, which uses inline style instead).
  "&[data-current]": {
    background: "rgb(var(--c-accent) / 0.18)",
    "&::after": {
      content: "''",
      display: "inline-block",
      width: "0.9em",
      height: "0.9em",
      marginLeft: "6px",
      verticalAlign: "-0.125em",
      backgroundColor: "currentColor",
      mask: "url(img/icons/pixelarticons/check.svg) center/contain no-repeat",
      WebkitMask: "url(img/icons/pixelarticons/check.svg) center/contain no-repeat",
      opacity: 0.7,
    },
  },
};
// v1 css/cb-menu.css:109-113 — disabled dims only the text color, not the
// whole row (no opacity on the container). Cursor and pointer-events block
// interaction while the label reads as dim fg.
const ITEM_DISABLED: StyleObject = {
  color: "rgb(var(--c-fg) / 0.35)",
  cursor: "var(--cursor-default)",
  pointerEvents: "none",
};
// v1 css/cb-menu.css:27-36 — section heading with bottom accent rule; a header
// that is not the first child also carries a top accent rule.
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
const SEPARATOR_STYLE: StyleObject = {
  // v1 css/cb-menu.css `.cb-context-menu-separator`: a 1px accent rule with a
  // 2px (not 4px) vertical margin — a thin gap, not a tall blank band.
  height: "1px",
  margin: "2px 0",
  background: "rgb(var(--c-accent) / 0.35)",
};

// Highlight state applied directly to emotion-inline-styled item elements.
// Emotion generates a fixed CSS class per StyleObject at spec-build time, so
// there is no `[data-state="highlighted"]` CSS selector in play — the only way
// to update the visual state is to manipulate inline CSS. These values mirror
// ITEM_HIGHLIGHTED and ITEM_STYLE so the look matches v1 exactly.
function menuHostHighlight(el: HTMLElement, highlighted: boolean, _origState: string): void {
  if (highlighted) {
    el.style.background = "rgb(var(--c-accent) / 0.32)";
    el.style.outline = "1px solid rgb(var(--c-accent) / 0.7)";
    el.style.outlineOffset = "-1px";
  } else {
    el.style.background = "";
    el.style.outline = "";
    el.style.outlineOffset = "";
  }
}

function renderMenu(items: MenuEntry[], onSelect: (it: MenuItem) => void): ElementSpec {
  const rows: WidgetTree[] = items.map((entry) => {
    if (isSeparator(entry)) return <Box style={SEPARATOR_STYLE} />;
    if (isHeader(entry)) return <Box style={HEADER_STYLE}>{entry.header}</Box>;
    const it: MenuItem = entry;
    const disabled = it.disabled === true;
    const style: StyleObject = disabled ? { ...ITEM_STYLE, ...ITEM_DISABLED } : ITEM_STYLE;
    // data-menu-item-action marks activatable rows so the keyboard helper can
    // query them from the realized DOM after mount. data-current mirrors the
    // menu.tsx declarative widget (MenuItemRow stamps data-current="") so the
    // keyboard nav initial-highlight check (dataset["current"] !== undefined)
    // correctly pre-selects a current:true item instead of always falling to
    // index 0.
    return (
      <Box
        role="menuitem"
        style={style}
        data-menu-item-action={disabled ? undefined : it.label}
        data-current={it.current && !disabled ? "" : undefined}
        data-disabled={disabled ? "" : undefined}
        onClick={disabled ? undefined : () => onSelect(it)}
      >
        {it.icon ? <Icon name={it.icon} size={14} style={{ marginRight: "6px" }} /> : null}
        <Text>{it.label}</Text>
        {it.items != null ? <Text style={{ marginLeft: "12px", flex: "0 0 auto", fontSize: "0.9em", opacity: 0.7 }}>▸</Text> : null}
      </Box>
    );
  });
  return <Box role="menu" style={MENU_STYLE}>{rows}</Box>;
}

// Build the NavItem list from the realized menu DOM. Called after mountInBody
// so we have real HTMLElements to attach mouse listeners to. Each row with
// [data-menu-item-action] is an activatable row; its label is the attribute
// value and its activate fn fires the same onSelect path as a click.
function buildNavItems(menuEl: HTMLElement, items: MenuEntry[], onSelect: (it: MenuItem) => void): NavItem[] {
  // Walk actionable entries in declaration order — they correspond 1:1 with
  // the [data-menu-item-action] elements in DOM order.
  const actionable = items.filter(
    (e): e is MenuItem => !isSeparator(e) && !isHeader(e) && e.disabled !== true,
  );
  const domRows = Array.from(menuEl.querySelectorAll<HTMLElement>("[data-menu-item-action]"));
  const navItems: NavItem[] = [];
  for (let i = 0; i < Math.min(actionable.length, domRows.length); i++) {
    const entry = actionable[i];
    const el = domRows[i];
    navItems.push({
      el,
      label: entry.label,
      activate: () => {
        onSelect(entry);
        // Returning undefined is treated the same as void — onSelect already
        // queued the close via the caller's onSelect wrapper.
      },
      // `expand` is omitted on leaf rows; ArrowRight falls through the broker
      // (not consumed). Submenu-parent wiring lands in a later slice.
    });
  }
  return navItems;
}

let menuSeq = 0;

// Open a menu at viewport point (x, y). Returns a handle to close it
// programmatically; the registry also closes it on Esc / click-outside / the
// owner window closing. Keyboard nav (ArrowUp/Down/Home/End/Enter/Space/
// Escape/Tab/typeahead) is wired through the pc-os/keyboard broker via
// menu-keyboard-nav.ts and deregistered when the menu closes.
export function openMenuAt(opts: OpenMenuOpts): { close: () => void } {
  const id = `menu-${++menuSeq}`;

  const doClose = (): void => closePopup(id);

  // onSelect: close first (so the menu is gone before the action fires,
  // matching v1's order — an action may open another popup/dialog).
  const onSelect = (it: MenuItem): void => {
    doClose();
    it.onSelect();
  };

  const handle = mountInBody(renderMenu(opts.items, onSelect));
  // contentEl is the realized styled Box — emotion &[data-state] selectors live
  // here. handle.el is the outer position:fixed wrapper (used for placement only).
  const contentEl = handle.contentEl;

  // Build nav items from the realized DOM and snapshot pre-nav states.
  const navItems = buildNavItems(contentEl, opts.items, onSelect);
  snapshotNavStates(navItems);

  // Wire keyboard nav. onClose = doClose (the registry will dispose the
  // floater; we just need to close the popup record). ArrowLeft on the root
  // is not consumed (no flyout parent at depth 0).
  // onHighlightChange applies the highlight visually to emotion-inline-styled
  // items (emotion generates a fixed CSS class; we must update inline styles
  // directly since there is no `[data-state]` CSS selector on these elements).
  const unregisterKb = wireMenuKeyboardNav(navItems, {
    onClose: doClose,
    onLeft: null,
    handlerName: `menu-kb:${id}`,
    onHighlightChange: menuHostHighlight,
  });

  // Measure the realized menu, then place it point-anchored (drops down-right
  // from the click, flipping/clamping near a viewport edge). Synchronous, so
  // the browser paints it already at the final position (no flash).
  const rect = handle.el.getBoundingClientRect();
  const vp = { width: window.innerWidth || 1024, height: window.innerHeight || 768 };
  // gap 0: a point-anchored menu sits AT the click — matches v1 menus.
  // pad 8: v1 EDGE_MARGIN keeps menus 8px off the viewport edge (menu.js).
  const pos = computePlacement(
    { x: opts.x, y: opts.y, width: 0, height: 0 },
    { width: rect.width, height: rect.height },
    "bottom-start",
    vp,
    0,
    8,
  );
  handle.el.style.left = `${pos.x}px`;
  handle.el.style.top = `${pos.y}px`;
  // Apply maxHeight when the menu exceeds the available space on the chosen
  // side (computePlacement returns the capped height as a pure math result).
  if (pos.maxHeight != null) {
    contentEl.style.maxHeight = `${pos.maxHeight}px`;
    contentEl.style.overflowY = "auto";
  }

  // Open animation: menu mounts at scale(0.94)+opacity:0; flip to data-state=open
  // on the next frame so the browser picks up the initial state first (v1's
  // .cb-context-menu → .cb-context-menu.open transition). data-state goes on
  // contentEl (the styled Box), not the wrapper — that is where &[data-state]
  // emotion selectors are registered.
  requestAnimationFrame(() => { contentEl.setAttribute("data-state", "open"); });

  // Close with animation: set data-state=closing (reverse 100ms), then dispose.
  const animatedClose = (): void => {
    contentEl.setAttribute("data-state", "closing");
    const CLOSE_MS = 110; // 100ms + 10ms slack
    setTimeout(() => {
      handle.dispose();
      opts.onClose?.();
    }, CLOSE_MS);
  };

  registerPopup({
    id,
    kind: opts.kind ?? "contextmenu",
    ownerWindow: opts.ownerWindow ?? null,
    parent: null,
    closeOnFocusLoss: true,
    closeOnClickOutside: true,
    closeOnEsc: true,
    close: () => {
      unregisterKb();
      animatedClose();
    },
    el: () => handle.el,
  });

  return { close: doClose };
}
