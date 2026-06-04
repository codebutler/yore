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
// Submenu flyouts: depth-indexed stack, hover-open (200ms grace) + pointerdown
// (immediate) + ArrowRight to open, ArrowLeft to collapse; safe-zone triangle
// prevents the parent from yanking a flyout as the cursor sweeps toward it.
import { mountInBody } from "../renderer/renderer.ts";
import { setMountHook } from "../renderer/host-hooks.ts";
import { computePlacement } from "/js/shared/geometry/popover-placement.ts";
import { registerPopup, closePopup } from "/js/runtime/boot/popup-registry.ts";
import type { OpenMenuOpts } from "/js/platform/contract/dialog.ts";
import { wireMenuKeyboardNav, snapshotNavStates, type NavItem } from "./menu-keyboard-nav.ts";
import {
  beginSafeZone,
  endSafeZone,
  safeOpen,
  cancelPending,
} from "/js/shared/geometry/menu-triangle.ts";
import { Icon } from "/js/ui/widgets/icon.tsx";
import { Box, Text } from "/js/ui/primitives.ts";
import type { MenuEntry, MenuItem, MenuHeader, MenuSeparator } from "/js/ui/widgets/menu.tsx";
import type { ElementSpec, StyleObject, WidgetTree } from "/js/ui/types.ts";

// The host consumes the canonical menu-row union (menu.tsx MenuEntry) — a
// discriminated union (action | header | separator) with ONE callback name
// (`onSelect`).
export type { MenuEntry, MenuItem, MenuHeader, MenuSeparator } from "/js/ui/widgets/menu.tsx";
// OpenMenuOpts is the contract's type (imported above).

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
  // NOT applied to indicator rows ([data-indicator] present) — the indicator
  // glyph carries the state (v1 cb-menu.css:73). The :not([data-indicator])
  // guard prevents double-rendering on an explicit indicator='check' row.
  "&[data-current]:not([data-indicator])": {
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

// Indicator row: flex space-between + indicator glyph (v1 cb-menu.css:64-103).
// Suppresses the .is-current accent-bg (v1 cb-menu.css:73).
const ITEM_INDICATOR_STYLE: StyleObject = {
  ...ITEM_STYLE,
  justifyContent: "space-between",
  gap: "12px",
  background: "transparent",
};

// Right-aligned indicator base (v1 cb-menu.css:75-83).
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

function getIndicatorStyle(indicator: "radio" | "check", current: boolean): StyleObject {
  if (indicator === "radio") return current ? INDICATOR_RADIO_ON : INDICATOR_RADIO_OFF;
  return current ? INDICATOR_CHECK_ON : INDICATOR_CHECK_OFF;
}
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
// v1 css/cb-menu.css:127-129 — the submenu-parent row gets an accent tint
// while its flyout is open (.has-submenu.is-open). Applied via data-open="".
const ITEM_OPEN_BG = "rgb(var(--c-accent) / 0.18)";
// v1 css/cb-menu.css:48-50 — while safe-zone is active, suppress :hover
// on sibling rows (applied as data-safe-zone-active="" on the panel element).
// The safe-zone row itself (data-open) and keyboard-highlighted row keep their
// explicit states. This is expressed as a compound pseudo-selector on MENU_STYLE.
const MENU_STYLE_WITH_SAFEZONE: StyleObject = {
  ...MENU_STYLE,
  '&[data-safe-zone-active] [data-menu-item-action]:not([data-open]):not([data-highlighted]):hover': {
    background: "transparent",
  },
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

// Render the menu panel from the canonical MenuEntry[] data. For each enabled
// ACTION row, `captureRow(entry, el)` is invoked at realize-time via the
// unforgeable `_mount` host hook — so the caller receives the realized row
// element associated with its ORIGINAL MenuItem datum directly, never by
// re-querying the DOM (no `querySelectorAll` round-trip; F5: model is not
// rebuilt from the mount). Separators / headers / disabled rows are rendered but
// not captured (they are not activatable nav items).
function renderMenu(items: MenuEntry[], captureRow: (entry: MenuItem, el: HTMLElement) => void): ElementSpec {
  const rows: WidgetTree[] = items.map((entry) => {
    if (isSeparator(entry)) return <Box style={SEPARATOR_STYLE} />;
    if (isHeader(entry)) return <Box style={HEADER_STYLE}>{entry.header}</Box>;
    const it: MenuItem = entry;
    const disabled = it.disabled === true;
    const hasSub = it.items != null;
    const hasIndicator = it.indicator != null;
    // Base row style: indicator rows use space-between (v1 cb-menu.css:69-74);
    // disabled rows merge ITEM_DISABLED on top.
    const baseStyle: StyleObject = hasIndicator ? ITEM_INDICATOR_STYLE : ITEM_STYLE;
    const style: StyleObject = disabled ? { ...baseStyle, ...ITEM_DISABLED } : baseStyle;
    // data-menu-item-action marks activatable rows (CSS hook for the safe-zone
    // :hover suppression selector). data-current mirrors the menu.tsx declarative
    // widget so the keyboard nav initial-highlight pre-selects a current:true
    // item. data-has-submenu marks submenu-parent rows. data-indicator prevents
    // the ITEM_STYLE &[data-current] check from firing (the :not([data-indicator])
    // guard keeps them distinct).
    const rowSpec = (
      <Box
        role="menuitem"
        style={style}
        data-menu-item-action={disabled ? undefined : it.label}
        data-current={it.current && !disabled ? "" : undefined}
        data-disabled={disabled ? "" : undefined}
        data-has-submenu={hasSub && !disabled ? "" : undefined}
        data-indicator={it.indicator ?? undefined}
      >
        {it.icon ? <Icon name={it.icon} size={14} style={{ marginRight: "6px" }} /> : null}
        <Text style={{ flex: "1 1 auto" }}>{it.label}</Text>
        {it.indicator != null
          ? <Box style={getIndicatorStyle(it.indicator, !!it.current)} />
          : hasSub
          ? <Text style={{ marginLeft: "12px", flex: "0 0 auto", fontSize: "0.9em", opacity: 0.7 }}>▸</Text>
          : null}
      </Box>
    );
    // Capture the enabled action row's element at realize-time (the same set the
    // old `querySelectorAll("[data-menu-item-action]")` recovered), keyed by its
    // original MenuItem — no DOM re-query.
    if (!disabled) setMountHook(rowSpec, (el) => captureRow(it, el));
    return rowSpec;
  });
  return <Box role="menu" style={MENU_STYLE_WITH_SAFEZONE}>{rows}</Box>;
}

// Grace period (ms) after a menu opens before hover-to-open fires on a
// submenu-parent row — prevents the cursor's initial position from instantly
// flashing a submenu. Matches v1 menu.js HOVER_OPEN_DELAY_MS.
const HOVER_OPEN_DELAY_MS = 200;

// Internal flyout stack entry. Index 0 = root; deeper entries are flyouts.
interface FlyoutEntry {
  id: string;
  depth: number;
  openedAt: number;
  // The parent row element that opened this flyout (null for root).
  parentRowEl: HTMLElement | null;
  // The parent panel (menu el) that contains the row — used for safe-zone
  // toggle (data-safe-zone-active attribute).
  parentPanelEl: HTMLElement | null;
  // Tracks side the flyout opened on ('right' or 'left') for safe-zone.
  side: "right" | "left";
}

// Depth-indexed flyout stack — shared across all menus opened from a single
// root. Each openMenuAt call resets this stack on depth 0.
let flyoutStack: FlyoutEntry[] = [];

// A captured (MenuItem datum, realized row element) pair — produced by
// renderMenu's `_mount` hook at realize-time, in declaration order. This is the
// data the NavItem list is built from: the original MenuItem + its element,
// never re-derived by querying the DOM.
interface CapturedRow {
  entry: MenuItem;
  el: HTMLElement;
}

// Build the NavItem list from the captured (entry, el) rows. Each row's
// `activate` fires the same onSelect path as a click; submenu-parent rows get an
// `expand` function to open the flyout. No DOM re-query — the rows already pair
// each realized element with its original MenuItem (F5: model not rebuilt from
// the mount).
function buildNavItems(
  rows: CapturedRow[],
  panelEl: HTMLElement,
  onSelect: (it: MenuItem) => void,
  depth: number,
  rootId: string,
  ownerWindow: string | null,
  openedAt: number,
): NavItem[] {
  const navItems: NavItem[] = [];
  for (const { entry, el } of rows) {
    const subItems = entry.items ?? null;

    if (subItems != null) {
      // Submenu branch — openFlyout is always defined here (TypeScript knows subItems is non-null).
      const openFlyout = (cursorPos: { x: number; y: number } | null): void => {
        openFlyoutAt({
          parentRowEl: el,
          parentPanelEl: panelEl,
          depth: depth + 1,
          rootId,
          ownerWindow,
          items: subItems,
          cursor: cursorPos,
        });
      };

      navItems.push({
        el,
        label: entry.label,
        activate: (): false => {
          // Submenu parent: open flyout, suppress auto-close of parent.
          openFlyout(null);
          return false;
        },
        // expand is called by ArrowRight with no cursor position — opens the
        // flyout at depth+1 without cursor coords (safe-zone not needed for kb).
        expand: (): void => openFlyout(null),
      });

      // Hover: open flyout after HOVER_OPEN_DELAY_MS grace via safe zone.
      el.addEventListener("pointerenter", (e: PointerEvent) => {
        if (performance.now() - openedAt < HOVER_OPEN_DELAY_MS) return;
        safeOpen(e.clientX, e.clientY, () => {
          openFlyout({ x: e.clientX, y: e.clientY });
        });
      });
      el.addEventListener("pointerleave", cancelPending);
      // Pointerdown: immediate open (v1 menu.js:153-158).
      el.addEventListener("pointerdown", (e: PointerEvent) => {
        e.preventDefault();
        e.stopPropagation();
        cancelPending();
        openFlyout({ x: e.clientX, y: e.clientY });
      });
    } else {
      // Leaf row.
      navItems.push({
        el,
        label: entry.label,
        activate: (): void => {
          onSelect(entry);
        },
      });

      // Leaf row: hovering closes any open sibling flyout via safe zone
      // (v1 menu.js:163-165).
      el.addEventListener("pointerenter", (e: PointerEvent) => {
        safeOpen(e.clientX, e.clientY, () => closeFlyoutsFrom(depth + 1));
      });
      el.addEventListener("pointerleave", cancelPending);
      // Leaf click: close root and fire action.
      el.addEventListener("pointerdown", (e: PointerEvent) => {
        e.preventDefault();
        e.stopPropagation();
        onSelect(entry);
      });
    }
  }
  return navItems;
}

// Close flyouts at depth >= `fromDepth` (inclusive), deepest first. Removes
// the parent-row open tint and safe-zone attribute from the panels.
function closeFlyoutsFrom(fromDepth: number): void {
  // A flyout at depth d lives at flyoutStack[d-1] (the root menu is NOT on the
  // stack), so the top flyout's depth equals flyoutStack.length. Closing
  // depth >= fromDepth is therefore `length >= fromDepth` — `> fromDepth` would
  // leave a depth-1 flyout (index 0, length 1) un-closed.
  while (flyoutStack.length >= fromDepth) {
    const entry = flyoutStack.pop();
    if (entry == null) break;
    // Remove .is-open tint from the parent row.
    if (entry.parentRowEl) {
      entry.parentRowEl.removeAttribute("data-open");
      entry.parentRowEl.style.background = "";
    }
    // Remove safe-zone-active marker from the parent panel.
    if (entry.parentPanelEl) {
      entry.parentPanelEl.removeAttribute("data-safe-zone-active");
    }
    // Close the popup via the registry (triggers animatedClose + kb unreg).
    closePopup(entry.id);
  }
  endSafeZone();
}

// Open a flyout submenu attached to a parent row. Positions it right-start
// (or left-start near the right edge) against the parent row's realized rect.
function openFlyoutAt(opts: {
  parentRowEl: HTMLElement;
  parentPanelEl: HTMLElement;
  depth: number;
  rootId: string;
  ownerWindow: string | null;
  items: MenuEntry[] | (() => MenuEntry[] | Promise<MenuEntry[]>);
  cursor: { x: number; y: number } | null;
}): void {
  // Close any existing flyout at this depth or deeper before opening a new one.
  closeFlyoutsFrom(opts.depth);

  // Resolve lazy items (thunk returns plain MenuEntry[] — no DOM arg passed).
  const itemsRaw = typeof opts.items === "function" ? opts.items() : opts.items;
  Promise.resolve(itemsRaw).then((items: MenuEntry[]) => {
    // Guard: parent panel must still be connected after async resolve.
    if (!opts.parentPanelEl.isConnected) return;

    const flyoutId = `menu-${++menuSeq}`;
    const flyoutOpenedAt = performance.now();

    // Track this flyout in the stack.
    const stackEntry: FlyoutEntry = {
      id: flyoutId,
      depth: opts.depth,
      openedAt: flyoutOpenedAt,
      parentRowEl: opts.parentRowEl,
      parentPanelEl: opts.parentPanelEl,
      side: "right",
    };
    flyoutStack.push(stackEntry);

    // Apply is-open tint to the parent row (v1 .has-submenu.is-open).
    opts.parentRowEl.setAttribute("data-open", "");
    opts.parentRowEl.style.background = ITEM_OPEN_BG;

    // Render and mount the flyout panel. captureRow collects each enabled action
    // row's (datum, element) at realize-time via the _mount hook — no DOM query.
    const captured: CapturedRow[] = [];
    const handle = mountInBody(renderMenu(items, (it, el) => captured.push({ entry: it, el })));
    const contentEl = handle.contentEl;

    // Position: right-start of the parent panel, top-aligned with parent row.
    const vp = { width: window.innerWidth || 1024, height: window.innerHeight || 768 };
    const panelRect = opts.parentPanelEl.getBoundingClientRect();
    const rowRect = opts.parentRowEl.getBoundingClientRect();
    const flyoutRect = handle.el.getBoundingClientRect();

    // Prefer right-start; flip to left-start near the right viewport edge.
    let side: "right" | "left" = "right";
    let flyoutX = panelRect.right;
    if (flyoutX + flyoutRect.width + 8 > vp.width) {
      flyoutX = Math.max(8, panelRect.left - flyoutRect.width);
      side = "left";
    }
    stackEntry.side = side;

    let flyoutY = rowRect.top;
    if (flyoutY + flyoutRect.height + 8 > vp.height) {
      flyoutY = Math.max(8, vp.height - flyoutRect.height - 8);
    }

    handle.el.style.left = `${flyoutX}px`;
    handle.el.style.top = `${flyoutY}px`;

    // Re-measure flyout after positioning for safe-zone (post-layout rect).
    const positionedFlyoutRect = handle.el.getBoundingClientRect();

    // Begin safe zone — cursor sweeping toward the flyout shouldn't yank it.
    if (opts.cursor) {
      beginSafeZone({
        submenuRect: positionedFlyoutRect,
        parentMenuRect: panelRect,
        cursorX: opts.cursor.x,
        cursorY: opts.cursor.y,
        side,
      });
    }

    // Mark the parent panel safe-zone-active (suppresses sibling :hover tint).
    opts.parentPanelEl.setAttribute("data-safe-zone-active", "");

    // Build nav items with flyout open fn for this depth.
    const flyoutOnSelect = (it: MenuItem): void => {
      // Close all flyouts and the root menu, then fire the action.
      closeFlyoutsFrom(0);
      closePopup(opts.rootId);
      it.onSelect();
    };

    const navItems = buildNavItems(
      captured,
      contentEl,
      flyoutOnSelect,
      opts.depth,
      opts.rootId,
      opts.ownerWindow,
      flyoutOpenedAt,
    );
    snapshotNavStates(navItems);

    // Open animation.
    requestAnimationFrame(() => { contentEl.setAttribute("data-state", "open"); });

    const animatedCloseFlyout = (): void => {
      contentEl.setAttribute("data-state", "closing");
      const CLOSE_MS = 110;
      setTimeout(() => { handle.dispose(); }, CLOSE_MS);
    };

    // ArrowLeft in a flyout collapses it back to the parent depth.
    const unregisterFlyoutKb = wireMenuKeyboardNav(navItems, {
      onClose: () => closeFlyoutsFrom(opts.depth),
      onLeft: () => closeFlyoutsFrom(opts.depth),
      handlerName: `menu-kb:${flyoutId}`,
      onHighlightChange: menuHostHighlight,
    });

    // Register in popup-registry with parent = rootId so Esc + click-outside
    // cascade correctly (closes flyout first, then root on next Esc).
    registerPopup({
      id: flyoutId,
      kind: "menu",
      ownerWindow: opts.ownerWindow,
      parent: opts.rootId,
      closeOnFocusLoss: true,
      closeOnClickOutside: true,
      // Esc is owned by the menu-kb broker (depth-aware: closes THIS flyout
      // first, then the root on the next Esc). Registry closeOnEsc here would
      // double-close — the broker closes the flyout AND the registry closes the
      // root on one Esc.
      closeOnEsc: false,
      close: () => {
        unregisterFlyoutKb();
        // Remove open-tint and safe-zone when the registry triggers close.
        if (opts.parentRowEl) {
          opts.parentRowEl.removeAttribute("data-open");
          opts.parentRowEl.style.background = "";
        }
        if (opts.parentPanelEl) {
          opts.parentPanelEl.removeAttribute("data-safe-zone-active");
        }
        endSafeZone();
        animatedCloseFlyout();
        // Remove from flyoutStack if still present.
        const idx = flyoutStack.findIndex((e) => e.id === flyoutId);
        if (idx !== -1) flyoutStack.splice(idx, 1);
      },
      el: () => handle.el,
    });
  });
}

let menuSeq = 0;

// Open a menu at viewport point (x, y). Returns a handle to close it
// programmatically; the registry also closes it on Esc / click-outside / the
// owner window closing. Keyboard nav (ArrowUp/Down/Home/End/Enter/Space/
// Escape/Tab/typeahead) is wired through the pc-os/keyboard broker via
// menu-keyboard-nav.ts and deregistered when the menu closes.
export function openMenuAt(opts: OpenMenuOpts): { close: () => void } {
  const id = `menu-${++menuSeq}`;

  // Reset the flyout stack — each root menu owns its own depth sequence.
  flyoutStack = [];

  const doClose = (): void => closePopup(id);

  // onSelect: close root (which cascades to all flyouts via popup-registry
  // parent chain), then fire the action — matches v1's order.
  const onSelect = (it: MenuItem): void => {
    doClose();
    it.onSelect();
  };

  const openedAt = performance.now();

  // captureRow collects each enabled action row's (datum, element) at
  // realize-time via the _mount hook — so the nav model is built from the
  // original MenuEntry data + the captured elements, never re-queried from DOM.
  const captured: CapturedRow[] = [];
  const handle = mountInBody(renderMenu(opts.items, (it, el) => captured.push({ entry: it, el })));
  // contentEl is the realized styled Box — emotion &[data-state] selectors live
  // here. handle.el is the outer position:fixed wrapper (used for placement only).
  const contentEl = handle.contentEl;

  // Build nav items from the captured rows + the panel element; snapshot states.
  const navItems = buildNavItems(captured, contentEl, onSelect, 0, id, opts.ownerWindow ?? null, openedAt);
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
    // Esc owned by the menu-kb broker (a flyout's broker closes the flyout
    // first; the root's broker closes the menu) — see the flyout note above.
    closeOnEsc: false,
    close: () => {
      unregisterKb();
      // Also close all flyouts when root closes.
      closeFlyoutsFrom(0);
      animatedClose();
    },
    el: () => handle.el,
  });

  return { close: doClose };
}
