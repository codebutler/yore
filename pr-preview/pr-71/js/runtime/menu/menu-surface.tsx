// MenuSurface — the agnostic menu surface the MenuController drives (js/runtime;
// reaches the host only through activePlatform().renderer, never a platform
// internal). It owns ALL the rendering: the canonical MenuEntry[] → inert specs,
// mounting them above the windows (renderer.mountInBody), point/flyout placement,
// the safe-zone triangle, per-row pointer + keyboard wiring (routed through the
// controller's hooks), the open/close animation, and popup-registry registration.
// The controller (js/runtime/chrome-host/menu-controller.ts) holds the flyout
// stack + cascade ordering and never touches a node — this surface reports
// row/panel events back to it through MenuRowHooks. Faithful emotion port of v1
// css/cb-menu.css + v1 menu.js interaction.
//
// Node-free: the surface drives every realized element through inert BoxHandles
// (renderer.mountInBody yields box + contentBox; each row yields its box via
// controllerRef) and wires per-row pointer behavior as inert spec handlers
// (onPointerEnter / onPointerLeave / onPointerDown / onPointerMove) that read a
// late-bound per-panel context — never addEventListener on a captured node.
import { activePlatform } from "/js/platform/contract/index.ts";
import { computePlacement } from "/js/shared/geometry/popover-placement.ts";
import { registerPopup } from "/js/runtime/boot/popup-registry.ts";
import { popupZ } from "/js/runtime/chrome-host/window-manager/index.ts";
import { wireMenuKeyboardNav, snapshotNavStates, type NavItem, type MenuKeyboardNavHandle } from "./menu-keyboard-nav.ts";
import { beginSafeZone, endSafeZone, safeOpen, cancelPending } from "/js/shared/geometry/menu-triangle.ts";
import { Icon } from "/js/ui/widgets/icon.tsx";
import { Box, Text } from "/js/ui/primitives.ts";
import type { MenuEntry, MenuItem, MenuHeader, MenuSeparator } from "/js/ui/widgets/menu.tsx";
import type { ElementSpec, StyleObject, WidgetTree, BoxHandle } from "/js/ui/types.ts";
import type {
  MenuSurface,
  MenuPanelHandle,
  MenuRowHandle,
  MenuRowHooks,
} from "/js/runtime/chrome-host/menu-controller.ts";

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

// Highlight state applied directly to the emotion-styled row box. Emotion
// generates a fixed CSS class per StyleObject at spec-build time, so there is no
// `[data-state="highlighted"]` selector in play — the only way to update the
// visual state is inline CSS (through the row's BoxHandle). Values mirror
// ITEM_STYLE so the look matches v1 exactly.
function menuHostHighlight(box: BoxHandle, highlighted: boolean, _origState: string): void {
  if (highlighted) {
    box.setStyle("background", "rgb(var(--c-accent) / 0.32)");
    box.setStyle("outline", "1px solid rgb(var(--c-accent) / 0.7)");
    box.setStyle("outline-offset", "-1px");
  } else {
    box.setStyle("background", "");
    box.setStyle("outline", "");
    box.setStyle("outline-offset", "");
  }
}

// Grace period (ms) after a menu opens before hover-to-open fires on a
// submenu-parent row — prevents the cursor's initial position from instantly
// flashing a submenu. Matches v1 menu.js HOVER_OPEN_DELAY_MS.
const HOVER_OPEN_DELAY_MS = 200;
// Close animation duration (100ms transition + 10ms slack), then dispose.
const CLOSE_MS = 110;

// Module-global unique id sequence — each panel (root + flyout) gets a fresh id.
let menuSeq = 0;

// A DOM row handle the surface hands the controller through MenuRowHandle. The
// controller treats it opaquely (reads only `.entry`); the surface downcasts it
// in mountFlyout to recover the parent row + panel boxes for placement/tint.
interface DomRowHandle extends MenuRowHandle {
  box: BoxHandle;
  panelBox: BoxHandle;
}

// The surface's panel record — richer than the controller's opaque
// MenuPanelHandle (which sees only `.id`). Holds the teardown state.
interface DomPanel extends MenuPanelHandle {
  id: string;
  closed: boolean;
  isRoot: boolean;
  contentBox: BoxHandle | null;
  dispose: (() => void) | null;
  unregisterKb: (() => void) | null;
  unregisterPopup: (() => void) | null;
  // For a flyout: the parent row + parent panel boxes (tint + safe-zone clearing).
  parentRowBox: BoxHandle | null;
  parentPanelBox: BoxHandle | null;
}

// An activatable row's live state: its MenuItem datum, its realized box (set via
// controllerRef), and its index among activatable rows (the nav index). Built in
// declaration order by renderMenu — never re-derived by querying the DOM.
interface RowRt {
  entry: MenuItem;
  box: BoxHandle | null;
  index: number;
}

// Per-render mutable context the inert row handlers read LATE (after mount): the
// panel's hooks + content box + nav are unknown at spec-build time (the handlers
// only fire on user interaction, well after mount populates these). This is what
// lets per-row pointer behavior be inert spec handlers instead of post-mount
// addEventListener on a captured node.
interface PanelCtx {
  hooks: MenuRowHooks | null;
  contentBox: BoxHandle | null;
  openedAt: number;
  nav: MenuKeyboardNavHandle | null;
  rows: RowRt[];
}

// The opaque row handle the controller round-trips: the row's own box (placement
// /tint) + the box of the panel it lives in (flyout placement + safe-zone).
function rowHandle(ctx: PanelCtx, rt: RowRt): DomRowHandle {
  const box = rt.box;
  const panelBox = ctx.contentBox;
  // Both are set synchronously during the panel's mountInBody (controllerRef
  // fires inside realize; ctx.contentBox is assigned right after) — long before
  // any row handler can fire, so this guard only narrows the type.
  if (!box || !panelBox) throw new Error("menu: row handle used before mount");
  return { entry: rt.entry, box, panelBox };
}

// Pointer-enter: a submenu parent opens its flyout (after the grace window, gated
// by the safe-zone triangle); a leaf closes any open sibling flyout. Reads the
// late-bound ctx — a no-op until the panel is wired.
function onRowEnter(ctx: PanelCtx, rt: RowRt, e: PointerEvent): void {
  if (!ctx.hooks) return;
  if (rt.entry.items != null) {
    if (performance.now() - ctx.openedAt < HOVER_OPEN_DELAY_MS) return;
    safeOpen(e.clientX, e.clientY, () => ctx.hooks?.openFlyout(rowHandle(ctx, rt), { x: e.clientX, y: e.clientY }));
  } else {
    safeOpen(e.clientX, e.clientY, () => ctx.hooks?.hoverLeaf());
  }
}

// Pointer-down: a submenu parent opens immediately (v1 menu.js:153-158); a leaf
// activates (close-then-fire is the controller's). preventDefault/stopPropagation
// keep the press from stealing focus / bubbling to a click-outside handler.
function onRowDown(ctx: PanelCtx, rt: RowRt, e: PointerEvent): void {
  e.preventDefault();
  e.stopPropagation();
  if (!ctx.hooks) return;
  if (rt.entry.items != null) {
    cancelPending();
    ctx.hooks.openFlyout(rowHandle(ctx, rt), { x: e.clientX, y: e.clientY });
  } else {
    ctx.hooks.selectLeaf(rt.entry);
  }
}

// Render the menu panel from the canonical MenuEntry[] data. Each enabled ACTION
// row carries `controllerRef` (captures its box into a fresh RowRt pushed to
// `ctx.rows`, in declaration order) + inert pointer handlers that read `ctx` late.
// Separators / headers / disabled rows are rendered but not activatable.
function renderMenu(items: MenuEntry[], ctx: PanelCtx): ElementSpec {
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
    const body = [
      it.icon ? <Icon name={it.icon} size={14} style={{ marginRight: "6px" }} /> : null,
      <Text style={{ flex: "1 1 auto" }}>{it.label}</Text>,
      it.indicator != null
        ? <Box style={getIndicatorStyle(it.indicator, !!it.current)} />
        : hasSub
        ? <Text style={{ marginLeft: "12px", flex: "0 0 auto", fontSize: "0.9em", opacity: 0.7 }}>▸</Text>
        : null,
    ];
    // data-menu-item-action marks activatable rows (CSS hook for the safe-zone
    // :hover suppression selector). data-current mirrors the menu.tsx declarative
    // widget so the keyboard nav initial-highlight pre-selects a current:true
    // item. data-has-submenu marks submenu-parent rows. data-indicator prevents
    // the ITEM_STYLE &[data-current] check from firing (the :not([data-indicator])
    // guard keeps them distinct).
    if (disabled) {
      return (
        <Box
          role="menuitem"
          style={style}
          data-current={it.current ? "" : undefined}
          data-disabled=""
          data-indicator={it.indicator ?? undefined}
        >
          {body}
        </Box>
      );
    }
    // Activatable: capture the box + wire inert pointer behavior reading `ctx`.
    const rt: RowRt = { entry: it, box: null, index: ctx.rows.length };
    ctx.rows.push(rt);
    return (
      <Box
        role="menuitem"
        style={style}
        data-menu-item-action={it.label}
        data-current={it.current ? "" : undefined}
        data-has-submenu={hasSub ? "" : undefined}
        data-indicator={it.indicator ?? undefined}
        controllerRef={(b) => { rt.box = b; }}
        onPointerEnter={(e) => onRowEnter(ctx, rt, e)}
        onPointerLeave={() => cancelPending()}
        onPointerDown={(e) => onRowDown(ctx, rt, e)}
        onPointerMove={() => ctx.nav?.setActive(rt.index)}
      >
        {body}
      </Box>
    );
  });
  return <Box role="menu" style={MENU_STYLE_WITH_SAFEZONE}>{rows}</Box>;
}

/**
 * Create a DOM MenuSurface for ONE menu session (root + its flyouts). `rootId`
 * is captured on mountRoot so flyouts register under it (registry cascade +
 * click-outside subtree). `onRootClose` fires after the root finishes closing.
 */
export function createMenuSurface(onRootClose?: () => void): MenuSurface {
  let rootId = "";

  // Idempotent teardown of one panel — both close paths funnel here. The
  // controller's closePanel (active close) and the popup-registry's out-of-band
  // close callback both call it; the `closed` flag makes the second a no-op.
  const teardown = (panel: DomPanel): void => {
    if (panel.closed) return;
    panel.closed = true;
    panel.unregisterKb?.();
    // Remove the registry record WITHOUT calling its close() (avoids re-entry).
    panel.unregisterPopup?.();
    // Clear the parent row's open tint + the parent panel's safe-zone marker.
    if (panel.parentRowBox) {
      panel.parentRowBox.setAttribute("data-open", null);
      panel.parentRowBox.setStyle("background", "");
    }
    panel.parentPanelBox?.setAttribute("data-safe-zone-active", null);
    endSafeZone();
    // Reverse the open animation, then dispose the layer.
    const contentBox = panel.contentBox;
    const dispose = panel.dispose;
    if (contentBox) contentBox.setAttribute("data-state", "closing");
    setTimeout(() => {
      dispose?.();
      if (panel.isRoot) onRootClose?.();
    }, CLOSE_MS);
  };

  // Build the activatable NavItem list from the captured rows, routing every
  // keyboard activation through the controller's hooks. No DOM re-query — the
  // RowRt list already pairs each realized box with its MenuItem in order.
  const buildNavItems = (ctx: PanelCtx): NavItem[] =>
    ctx.rows.map((rt): NavItem => {
      const box = rt.box;
      // Set synchronously by controllerRef during mountInBody, before this runs.
      if (!box) throw new Error("menu: nav item built before row mount");
      if (rt.entry.items != null) {
        const h = rowHandle(ctx, rt);
        return {
          box,
          label: rt.entry.label,
          // Enter/Space opens the flyout + suppresses parent auto-close (false).
          activate: (): false => {
            ctx.hooks?.openFlyout(h, null);
            return false;
          },
          // ArrowRight opens the flyout (no cursor → no safe-zone needed).
          expand: (): void => ctx.hooks?.openFlyout(h, null),
        };
      }
      // Leaf row — activation closes the whole menu then fires the action.
      return {
        box,
        label: rt.entry.label,
        activate: (): void => ctx.hooks?.selectLeaf(rt.entry),
      };
    });

  const mountRoot: MenuSurface["mountRoot"] = (items, x, y, kind, ownerWindow, hooks) => {
    const id = `menu-${++menuSeq}`;
    rootId = id;
    const ctx: PanelCtx = { hooks: null, contentBox: null, openedAt: performance.now(), nav: null, rows: [] };
    const handle = activePlatform().renderer.mountInBody(renderMenu(items, ctx), popupZ());
    ctx.contentBox = handle.contentBox;
    const panel: DomPanel = {
      id,
      closed: false,
      isRoot: true,
      contentBox: handle.contentBox,
      dispose: handle.dispose,
      unregisterKb: null,
      unregisterPopup: null,
      parentRowBox: null,
      parentPanelBox: null,
    };
    ctx.hooks = hooks(panel);

    const navItems = buildNavItems(ctx);
    snapshotNavStates(navItems);
    const kb = wireMenuKeyboardNav(navItems, {
      onClose: ctx.hooks.closeSelf,
      onLeft: null,
      handlerName: `menu-kb:${id}`,
      onHighlightChange: menuHostHighlight,
    });
    panel.unregisterKb = kb.unregister;
    ctx.nav = kb;

    // Measure + place point-anchored (drops down-right; flips/clamps near an
    // edge). Synchronous so the browser paints it already positioned (no flash).
    const rect = handle.box.getBoundingClientRect();
    const vp = { width: window.innerWidth || 1024, height: window.innerHeight || 768 };
    // gap 0: a point-anchored menu sits AT the click. pad 8: v1 EDGE_MARGIN.
    const pos = computePlacement(
      { x, y, width: 0, height: 0 },
      { width: rect.width, height: rect.height },
      "bottom-start",
      vp,
      0,
      8,
    );
    handle.box.setStyle("left", `${pos.x}px`);
    handle.box.setStyle("top", `${pos.y}px`);
    if (pos.maxHeight != null) {
      handle.contentBox.setStyle("max-height", `${pos.maxHeight}px`);
      handle.contentBox.setStyle("overflow-y", "auto");
    }

    requestAnimationFrame(() => { handle.contentBox.setAttribute("data-state", "open"); });

    panel.unregisterPopup = registerPopup({
      id,
      // kind is the caller's PopupKind, forwarded unchanged (default contextmenu).
      kind: kind ?? "contextmenu",
      ownerWindow,
      parent: null,
      closeOnFocusLoss: true,
      closeOnClickOutside: true,
      // Esc owned by the menu-kb broker (depth-aware); registry closeOnEsc would
      // double-close.
      closeOnEsc: false,
      close: () => {
        ctx.hooks?.notifyClosed();
        teardown(panel);
      },
      contains: (n) => n != null && handle.box.contains(n),
    });
    return panel;
  };

  const mountFlyout: MenuSurface["mountFlyout"] = (parentRow, cursor, ownerWindow, hooks) => {
    // The controller passes back the exact handle the surface minted in
    // buildNavItems, so the downcast recovers the parent row + panel boxes.
    // oxlint-disable-next-line typescript/consistent-type-assertions
    const dom = parentRow as DomRowHandle;
    const panel: DomPanel = {
      id: `menu-${++menuSeq}`,
      closed: false,
      isRoot: false,
      contentBox: null,
      dispose: null,
      unregisterKb: null,
      unregisterPopup: null,
      parentRowBox: dom.box,
      parentPanelBox: dom.panelBox,
    };

    // Resolve the submenu items off the parent row's MenuItem (lazy thunk →
    // plain array or a Promise). Mount synchronously when the items are already
    // an array (the universal case); defer for an async thunk.
    const itemsRaw = typeof parentRow.entry.items === "function" ? parentRow.entry.items() : parentRow.entry.items;
    if (itemsRaw instanceof Promise) {
      void itemsRaw.then((items) => {
        if (!panel.closed) mountFlyoutBody(panel, items, cursor, ownerWindow, hooks);
      });
    } else if (itemsRaw) {
      mountFlyoutBody(panel, itemsRaw, cursor, ownerWindow, hooks);
    }
    return panel;
  };

  // Render + place + wire a flyout panel against its already-set parent
  // row/panel. Split out so the async-thunk path can defer it past the resolve.
  const mountFlyoutBody = (
    panel: DomPanel,
    items: MenuEntry[],
    cursor: { x: number; y: number } | null,
    ownerWindow: string | null,
    hooks: (panel: MenuPanelHandle) => MenuRowHooks,
  ): void => {
    const parentPanelBox = panel.parentPanelBox;
    const parentRowBox = panel.parentRowBox;
    // A flyout always has a parent row + panel; bail defensively if not.
    if (!parentPanelBox || !parentRowBox) return;
    // Guard: the parent menu may have closed during an async items resolve.
    if (!parentPanelBox.isConnected()) return;

    const ctx: PanelCtx = { hooks: null, contentBox: null, openedAt: performance.now(), nav: null, rows: [] };
    const handle = activePlatform().renderer.mountInBody(renderMenu(items, ctx), popupZ());
    ctx.contentBox = handle.contentBox;
    panel.contentBox = handle.contentBox;
    panel.dispose = handle.dispose;

    // Apply the open tint to the parent row (v1 .has-submenu.is-open).
    parentRowBox.setAttribute("data-open", "");
    parentRowBox.setStyle("background", ITEM_OPEN_BG);

    // Position: right-start of the parent panel, top-aligned with the parent
    // row; flip to left-start near the right viewport edge.
    const vp = { width: window.innerWidth || 1024, height: window.innerHeight || 768 };
    const panelRect = parentPanelBox.getBoundingClientRect();
    const rowRect = parentRowBox.getBoundingClientRect();
    const flyoutRect = handle.box.getBoundingClientRect();

    let side: "right" | "left" = "right";
    let flyoutX = panelRect.right;
    if (flyoutX + flyoutRect.width + 8 > vp.width) {
      flyoutX = Math.max(8, panelRect.left - flyoutRect.width);
      side = "left";
    }
    let flyoutY = rowRect.top;
    if (flyoutY + flyoutRect.height + 8 > vp.height) {
      flyoutY = Math.max(8, vp.height - flyoutRect.height - 8);
    }
    handle.box.setStyle("left", `${flyoutX}px`);
    handle.box.setStyle("top", `${flyoutY}px`);

    // Re-measure post-layout for the safe zone, then begin it (a cursor sweeping
    // toward the flyout shouldn't let the parent yank it away).
    const positionedRect = handle.box.getBoundingClientRect();
    if (cursor) {
      beginSafeZone({
        submenuRect: positionedRect,
        parentMenuRect: panelRect,
        cursorX: cursor.x,
        cursorY: cursor.y,
        side,
      });
    }
    parentPanelBox.setAttribute("data-safe-zone-active", "");

    ctx.hooks = hooks(panel);
    const navItems = buildNavItems(ctx);
    snapshotNavStates(navItems);
    // ArrowLeft (and Esc) collapse this flyout back to the parent depth.
    const kb = wireMenuKeyboardNav(navItems, {
      onClose: ctx.hooks.closeSelf,
      onLeft: ctx.hooks.closeSelf,
      handlerName: `menu-kb:${panel.id}`,
      onHighlightChange: menuHostHighlight,
    });
    panel.unregisterKb = kb.unregister;
    ctx.nav = kb;

    requestAnimationFrame(() => { handle.contentBox.setAttribute("data-state", "open"); });

    panel.unregisterPopup = registerPopup({
      id: panel.id,
      kind: "menu",
      ownerWindow,
      // parent = root so Esc + click-outside cascade correctly under the root.
      parent: rootId,
      closeOnFocusLoss: true,
      closeOnClickOutside: true,
      closeOnEsc: false,
      close: () => {
        ctx.hooks?.notifyClosed();
        teardown(panel);
      },
      contains: (n) => n != null && handle.box.contains(n),
    });
  };

  return {
    mountRoot,
    mountFlyout,
    // oxlint-disable-next-line typescript/consistent-type-assertions
    closePanel: (panel) => teardown(panel as DomPanel),
    endSafeZone: () => endSafeZone(),
  };
}
