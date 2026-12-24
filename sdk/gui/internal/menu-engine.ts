// menu-engine.ts — the toolkit's menu engine (private: programs open a
// `Menu` through ../menu.ts; the engine's rows are its internal format) (shell-migration epic #420, menu
// convergence PR1+PR2).
//
// Full js/menu.js feature parity, sharing floating-layer geometry/z-bands:
// submenus with hover-open + the safe-zone triangle, lazy/async items,
// keepOpen + radioGroup repaint, checked/radio indicators, keyboard nav +
// typeahead, viewport clamping with oversize scroll, and menu-stack semantics
// (closeAllMenus; a submenu chain closes as a unit). This is now the ONLY
// menu implementation in the codebase — PR2 converted every caller and
// deleted js/menu.js, js/context-menu.js, js/context-menu-keyboard.js, and
// js/menu-triangle.js (the legacy DOM engine this module was ported from).
//
// ── Class-vocabulary contract (do not rename) ──
// The floater host stamps `yore-context-menu` (+ caller
// `className`) — the menu engine's own historical name for the `yore-popup`
// hit-test class retained popovers/listboxes use. The canonical contract is in
// sdk/gui/internal/floating-layer.ts. Row classes (`cbm-item`, `is-current`,
// `is-highlighted`, `has-submenu`, …) are shadow-sealed engine-internal detail
// with no external reader — free to change.
//
// sdk/gui stays decoupled from js/: keyboard handling is a value-only platform
// capability. Surface style adoption is renderer-owned.

import { Color } from "../../std/color.ts";
import { Box } from "./widgets/box.ts";
import { Icon } from "./widgets/icon.ts";
import { Text } from "./widgets/text.ts";
import { accentColor, em, foregroundColor, px, type Widget } from "./widgets/widget.ts";
import type { WidgetId } from "../../platform/renderer/types.ts";
import { MenuIndicator } from "./widgets/menu-indicator.ts";
import { ListTypeAhead } from "./list-typeahead.ts";
import { captionContent, captionText, parseMnemonic } from "./mnemonic.ts";
import { requiredItem } from "../../std/array.ts";
import { requiredValue } from "./invariant.ts";
import { observeActionFailure } from "./action-completion.ts";

/** A row label shown as written: its `&`s are not access keys (a file's
 *  name in a Recents menu). */
export { literalCaption } from "./mnemonic.ts";
import { MenuRow } from "./widgets/menu-row.ts";
import { shortcutContent } from "./shortcut-glyphs.ts";
import { Menu, menuOpening, menuRows, watchMenu } from "./menu-tree.ts";
import { MenuSurface } from "./widgets/menu-surface.ts";
import { menuFrame } from "./menu-frame.ts";
import { openedBy } from "./opened-by.ts";
import { dismissTooltip } from "./tooltips.ts";
import {
  EDGE_MARGIN,
  SLIDE_MS,
  Z_BANDS,
  clampMenuMaxWidth,
  fitFloating,
  floatingArea,
  slideFrom,
  taskbarEdgeAt,
  usesDrillDownSubmenu,
  type Bounds,
  type Placement,
  type Viewport,
  type ZBand,
} from "./floating-layer.ts";
import { coarsePointer, initializeMobileShell } from "../../platform/mobile.ts";
import type { UiEnvironment, UiScheduler } from "../../platform/ui-environment.ts";
import { widgetKernel } from "./widget-kernel-access.ts";
import type { WidgetNode } from "../widget-kernel.ts";

/** Maximum pointer movement (px) for a touch tap to still activate a menu row;
 *  larger drags are treated as touch scrolling so tall menus scroll cleanly. */
const TOUCH_TAP_SLOP_PX = 8;

function isTouchMenu(environment: UiEnvironment): boolean {
  return (
    Boolean(environment.services.pointer?.coarse?.()) || initializeMobileShell() || coarsePointer()
  );
}

/** Bind primary activation to a menu row: mouse/pen activates immediately on
 *  press (classic menu drag/click), while touch activates on release only when
 *  finger travel stays under `TOUCH_TAP_SLOP_PX` so vertical drags scroll. */
function bindMenuRowActivation(
  row: Widget,
  onActivate: (point: { readonly x: number; readonly y: number }) => void,
): void {
  let touchDown: {
    readonly pointerId: number;
    readonly x: number;
    readonly y: number;
    moved: boolean;
  } | null = null;
  row.onPointer((event) => {
    if (event.pointerType === "touch") {
      if (event.phase === "down") {
        touchDown = {
          pointerId: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          moved: false,
        };
        return;
      }
      if (event.phase === "move") {
        if (
          touchDown &&
          event.pointerId === touchDown.pointerId &&
          Math.hypot(event.clientX - touchDown.x, event.clientY - touchDown.y) >= TOUCH_TAP_SLOP_PX
        ) {
          touchDown.moved = true;
        }
        return;
      }
      if (event.phase === "cancel") {
        if (touchDown && event.pointerId === touchDown.pointerId) touchDown = null;
        return;
      }
      if (event.phase === "up") {
        if (!touchDown || event.pointerId !== touchDown.pointerId) return;
        const moved =
          touchDown.moved ||
          Math.hypot(event.clientX - touchDown.x, event.clientY - touchDown.y) >= TOUCH_TAP_SLOP_PX;
        touchDown = null;
        if (moved) return;
        onActivate({ x: event.clientX, y: event.clientY });
        return { type: "consume" };
      }
      return;
    }
    if (event.phase !== "down" || event.button !== 0) return;
    onActivate({ x: event.clientX, y: event.clientY });
    return { type: "consume" };
  });
}
// ── Public types ──

export interface MenuItem {
  label?: string;
  /** Widget rendered in the leading icon slot. */
  icon?: Icon;
  /** Semantic icon name for callers that do not already own an Icon. */
  iconName?: string;
  /** A resolved color rendered as a flat chip in the icon slot instead of
   *  `icon` (Stickies' paper picker). */
  swatch?: Color;
  /** Activated on click/Enter. `run` is accepted as an alias. */
  action?: () => void | Promise<void>;
  run?: () => void | Promise<void>;
  /** An array, an async/sync function returning one (lazy submenus), or a
   *  `Menu` tree (read live: an open level follows its changes). A row with
   *  `items` becomes a submenu parent. */
  items?: MenuSource;
  current?: boolean;
  disabled?: boolean;
  /** Drawn dimmed but still chosen like any row (what a list does not
   *  suggest, as against `disabled`, which cannot be chosen). */
  muted?: boolean;
  separator?: boolean;
  header?: string;
  /** Right-aligned indicator glyph. `current` marks the on state. */
  indicator?: "radio" | "check";
  /** With `keepOpen`: activating this row repaints `is-current` across every
   *  row sharing the group, in place. */
  radioGroup?: string;
  /** Widget rendered right-aligned before the indicator. */
  trailingIcon?: Icon;
  /** Semantic icon name for callers that do not already own an Icon. */
  trailingIconName?: string;
  /** The row's keyboard shortcut as text ("Ctrl+S"), shown dim at the right.
   *  A hint only: the key itself is bound by whoever owns the command. */
  shortcut?: string;
  /** Action runs but the menu stays open (settings rows). */
  keepOpen?: boolean;
  /** Leave this row — or this submenu and everything in it — out of a
   *  command palette (commands.ts): its rows are data (recent files, saved
   *  versions), not commands. */
  noPalette?: boolean;
}

/** What a menu level shows: rows, a function giving them, or a Menu tree. */
export type MenuSource = MenuItem[] | (() => MenuItem[] | Promise<MenuItem[]>) | Menu;

export interface MenuHandle {
  close(): void;
}

export interface MenuOpenOpts {
  /** Context-menu anchor — a viewport point. */
  x?: number;
  y?: number;
  /** Dropdown anchor — a rect (Select/MenuButton). */
  anchor?: Bounds;
  placement?: Placement;
  matchWidth?: boolean;
  items: MenuSource;
  band?: ZBand;
  /** The widget it was opened from (opened-by.ts). */
  opener?: WidgetNode;
  onClose?: () => void;
}

/** Convenience 2-liner for the ~18 plain context-menu call sites. */
export function openContextMenu(
  x: number,
  y: number,
  items: MenuItem[],
  environment: UiEnvironment,
  opener?: WidgetNode,
): MenuHandle {
  return openMenu({ x, y, items, ...(opener ? { opener } : {}) }, environment);
}

// ── Pure positioning (bun-testable, no DOM) ──

export const HOVER_OPEN_DELAY_MS = 200;
export const SAFE_ZONE_DELAY_MS = 300;

export type { Viewport };

export interface RootPlacement {
  left: number;
  top: number;
  maxHeight?: number;
}

/** The context-menu root placement — anchored at a point (x, y), through
 *  the shared `fitFloating`: below the point when it fits, else above when
 *  it fits there, else on the side with more room with `maxHeight` capped to
 *  it so the menu scrolls; flipped left of the point when it would overflow
 *  the right edge. */
export function placeRootMenu(
  x: number,
  y: number,
  menuW: number,
  menuH: number,
  vp: Viewport,
  margin = EDGE_MARGIN,
): RootPlacement {
  const fit = fitFloating(
    { left: x, right: x, top: y, bottom: y },
    menuW,
    menuH,
    "bottom-start",
    vp,
    margin,
  );
  // Past the right edge it opens to the point's left, as a context menu does.
  const left = x + menuW + margin > vp.width ? Math.max(margin, x - menuW) : fit.left;
  return fit.maxHeight == null
    ? { left, top: fit.top }
    : { left, top: fit.top, maxHeight: fit.maxHeight };
}

export interface FlyoutPlacement {
  left: number;
  top: number;
  side: "left" | "right";
  /** The height it is capped at (it scrolls), when taller than the viewport. */
  maxHeight?: number;
}

/** The flyout placement — through the shared `fitFloating`: opens right of
 *  the parent menu at the row's top edge, flips to the parent's left edge
 *  when it wouldn't fit, shifts up so it never overflows the bottom edge,
 *  and is capped (it scrolls) when taller than the viewport. */
export function placeFlyoutMenu(
  parentRect: Bounds,
  rowRect: Bounds,
  menuW: number,
  menuH: number,
  vp: Viewport,
  margin = EDGE_MARGIN,
  preferredSide: "left" | "right" = "right",
): FlyoutPlacement {
  const fit = fitFloating(
    { left: parentRect.left, right: parentRect.right, top: rowRect.top, bottom: rowRect.bottom },
    menuW,
    menuH,
    preferredSide === "left" ? "left-start" : "right-start",
    vp,
    margin,
  );
  const side = fit.side === "left" ? "left" : "right";
  return fit.maxHeight == null
    ? { left: fit.left, top: fit.top, side }
    : { left: fit.left, top: fit.top, side, maxHeight: fit.maxHeight };
}

/** Final re-clamp after layout (max-height may have shrunk the box) — pulls
 *  every edge back to at least `margin` from the viewport. */
export function clampToViewport(
  left: number,
  top: number,
  w: number,
  h: number,
  vp: Viewport,
  margin = EDGE_MARGIN,
): { left: number; top: number } {
  if (left + w > vp.width - margin) left = Math.max(margin, vp.width - w - margin);
  if (left < margin) left = margin;
  if (top + h > vp.height - margin) top = Math.max(margin, vp.height - h - margin);
  if (top < margin) top = margin;
  return { left, top };
}

// ── Safe-zone triangle (submenu hover trick) ──
// Pure geometry + state, no DOM — ported from js/menu-triangle.js. The caller
// supplies `onActive` to toggle a DOM class instead of this module touching
// the DOM directly, so the whole thing stays bun-testable.

export interface Point {
  x: number;
  y: number;
}

export function pointInTriangle(p: Point, a: Point, b: Point, c: Point): boolean {
  const sign = (p1: Point, p2: Point, p3: Point) =>
    (p1.x - p3.x) * (p2.y - p3.y) - (p2.x - p3.x) * (p1.y - p3.y);
  const d1 = sign(p, a, b);
  const d2 = sign(p, b, c);
  const d3 = sign(p, c, a);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

interface SafeZoneState {
  origin: Point;
  a: Point;
  b: Point;
  onActive: (active: boolean) => void;
}

export class SafeZone {
  private active: SafeZoneState | null = null;
  private pendingTimer: (() => void) | null = null;

  constructor(private readonly scheduler: UiScheduler) {}

  begin(opts: {
    rect: Bounds;
    cursorX: number;
    cursorY: number;
    side?: "left" | "right";
    onActive: (active: boolean) => void;
  }): void {
    this.end();
    const side = opts.side ?? "right";
    const edgeX = side === "right" ? opts.rect.left : opts.rect.right;
    this.active = {
      origin: { x: opts.cursorX, y: opts.cursorY },
      a: { x: edgeX, y: opts.rect.top },
      b: { x: edgeX, y: opts.rect.bottom },
      onActive: opts.onActive,
    };
    opts.onActive(true);
  }

  end(): void {
    if (this.pendingTimer) {
      this.pendingTimer();
      this.pendingTimer = null;
    }
    this.active?.onActive(false);
    this.active = null;
  }

  /** Called from a sibling row's pointerenter. Runs `action` immediately when
   *  the cursor is outside the triangle (or no zone is active); otherwise
   *  defers it `delay`ms — the caller aborts via `cancelPending()` on
   *  pointerleave. Returns whether it ran synchronously (test convenience). */
  open(cursorX: number, cursorY: number, action: () => void, delay = SAFE_ZONE_DELAY_MS): boolean {
    this.cancelPending();
    const inside =
      this.active != null &&
      pointInTriangle({ x: cursorX, y: cursorY }, this.active.origin, this.active.a, this.active.b);
    if (!inside) {
      action();
      return true;
    }
    this.pendingTimer = this.scheduler.delay(delay, () => {
      this.pendingTimer = null;
      action();
    });
    return false;
  }

  cancelPending(): void {
    if (this.pendingTimer) {
      this.pendingTimer();
      this.pendingTimer = null;
    }
  }
}

// ── Menu stack (pure controller) ──

export interface StackEntry<T = unknown> {
  depth: number;
  teardown: () => void;
  onClose?: () => void;
  /** Opaque caller payload (the DOM engine stashes the host element here for
   *  outside-click hit testing) — untyped so this stays a pure, DOM-free
   *  controller. */
  data?: T;
}

export class MenuStack<T = unknown> {
  private entries: StackEntry<T>[] = [];
  get length(): number {
    return this.entries.length;
  }
  push(entry: StackEntry<T>): void {
    this.entries.push(entry);
  }
  all(): ReadonlyArray<StackEntry<T>> {
    return this.entries;
  }
  /** Pop and tear down every entry at `depth` or deeper, deepest first —
   *  each entry is detached from the stack SYNCHRONOUSLY (before its
   *  `teardown` runs any closing animation) so a subsequent open can never
   *  see a still-registered, mid-close entry. */
  closeFrom(depth: number): void {
    while (this.entries.length > depth) {
      const ctrl = requiredItem(this.entries, this.entries.length - 1);
      this.entries.pop();
      ctrl.teardown();
      ctrl.onClose?.();
    }
  }
  closeAll(): void {
    this.closeFrom(0);
  }
}

interface MenuContext {
  readonly stack: MenuStack<MenuSurface>;
  readonly safeZone: SafeZone;
  /** Closes each menu that shows here and is drawn by somebody else. */
  readonly foreign: Set<() => void>;
  sequence: number;
}
const contexts = new WeakMap<UiEnvironment, MenuContext>();
const hoverListeners = new Set<() => void>();

/** Observe pointer entry into enabled menu rows. */
export function onMenuItemHover(listener: () => void): () => void {
  hoverListeners.add(listener);
  return () => hoverListeners.delete(listener);
}

/** The Start menu uses its own rows but shares the menu hover cue. */
export function notifyMenuItemHover(): void {
  for (const listener of hoverListeners) listener();
}

function menuContext(environment: UiEnvironment): MenuContext {
  let context = contexts.get(environment);
  if (!context) {
    context = {
      stack: new MenuStack<MenuSurface>(),
      safeZone: new SafeZone(environment.services.scheduler),
      foreign: new Set(),
      sequence: 0,
    };
    contexts.set(environment, context);
  }
  return context;
}

export function closeAllMenus(environment: UiEnvironment): void {
  const context = menuContext(environment);
  context.sequence++;
  context.stack.closeAll();
  for (const close of Array.from(context.foreign)) close();
}

/** A menu shown in this environment whose rows are elsewhere (an app in a
 *  worker has its own): `closeAllMenus` closes it with the others. */
export function addForeignMenu(environment: UiEnvironment, close: () => void): () => void {
  const { foreign } = menuContext(environment);
  foreign.add(close);
  return () => foreign.delete(close);
}

/** Whether a menu is open in this environment. */
export function menuIsOpen(environment: UiEnvironment): boolean {
  return (contexts.get(environment)?.stack.length ?? 0) > 0;
}

/** Whether a press belongs to an active menu in this environment. */
export function isMenuTarget(
  environment: UiEnvironment,
  targetWidgets: readonly WidgetId[],
): boolean {
  return (
    contexts
      .get(environment)
      ?.stack.all()
      .some((entry) => entry.data !== undefined && targetWidgets.includes(entry.data.id)) ?? false
  );
}

// ── Keyboard nav (absorbed from context-menu-keyboard.js) ──

interface KbRow {
  row: Widget;
  /** The label as it reads (its access key's `&` gone). */
  label?: string;
  /** The `&x` of its label, lowercased: typing it chooses the row. */
  accessKey?: string | null;
  /** Initial selection used by menu-owned rows. */
  current?: boolean;
  setHighlighted: (highlighted: boolean) => void;
  /** Runs on Enter/Space/click. Return `false` to opt out of auto-close
   *  (submenu-parent rows, keepOpen rows). */
  activate: (() => boolean) | (() => void);
  /** Runs on ArrowRight (folders/submenus that expand without closing). */
  expand?: () => void;
}

interface MenuKeyboard {
  /** Swaps in a rebuilt level's rows, keeping the highlight where it was (or
   *  moving it to `selectIndex` when drilling in/out of a submenu). */
  replace(items: KbRow[], selectIndex?: number | null): void;
  /** Scrolls the highlighted row into view (once the level is placed and
   *  capped: the reveal at mount runs before the level has a height). */
  reveal(): void;
  dispose(): void;
}

/** Wire a freshly-mounted private menu level for keyboard navigation. */
function wireMenuKeyboard(
  environment: UiEnvironment,
  initial: KbRow[],
  onClose: () => void,
  opts: {
    onLeft?: () => void;
    onEscape?: () => void;
    onActivateClose?: () => void;
    /** The row a key would choose is another one. */
    onHighlight?: (row: Widget | undefined) => void;
  } = {},
): MenuKeyboard {
  let items: KbRow[] = [];
  let active = 0;
  // Where the pointer last was over a row, and whether a key moved the
  // highlight since. A key that scrolls a long level slides rows under a
  // pointer that has not moved; the row it lands on reports a hover at the
  // same place, which must not take the highlight back from the keyboard.
  let pointer: { x: number; y: number } | null = null;
  let keyed = false;
  const typeAhead = new ListTypeAhead();
  const highlight = () => {
    applyHighlight(items, active);
    opts.onHighlight?.(items[active]?.row);
  };
  const adopt = (next: KbRow[], keep: number | null) => {
    items = next;
    if (keep === null) {
      active = items.findIndex((it) => it.current);
      if (active < 0) active = 0;
    } else active = Math.max(0, Math.min(items.length - 1, keep));
    items.forEach((it, i) =>
      it.row.onHoverChange((hovered, at) => {
        const still = pointer !== null && pointer.x === at.x && pointer.y === at.y;
        pointer = { x: at.x, y: at.y };
        if (!hovered || items !== next) return;
        if (keyed && still) return;
        keyed = false;
        if (active !== i) {
          active = i;
          highlight();
        }
      }),
    );
    if (items.length) highlight();
  };
  adopt(initial, null);

  // An open menu has the keyboard: a key it has no use for goes nowhere, so it
  // cannot change the text behind the menu.
  const unregisterBroker = environment.services.keyboard.push(
    "context-menu",
    (e) => {
      if (e.kind !== "down") return;
      keyed = true;
      if (e.key === "Escape") {
        (opts.onEscape ?? onClose)();
        return true;
      }
      if (e.key === "Tab") {
        onClose();
        return true;
      }
      if (items.length === 0) return true;
      if (e.key === "ArrowDown") {
        active = (active + 1) % items.length;
        highlight();
        return true;
      }
      if (e.key === "ArrowUp") {
        active = (active - 1 + items.length) % items.length;
        highlight();
        return true;
      }
      if (e.key === "Home") {
        active = 0;
        highlight();
        return true;
      }
      if (e.key === "End") {
        active = items.length - 1;
        highlight();
        return true;
      }
      if (e.key === "ArrowRight") {
        items[active]?.expand?.();
        return true;
      }
      if (e.key === "ArrowLeft") {
        opts.onLeft?.();
        return true;
      }
      if (e.key === " " && !e.meta && !e.ctrl && !e.alt) {
        // In the middle of a name it is typed; else it picks the row.
        const jump = typeAhead.findSpace(items, active, (it) => it.label);
        if (jump >= 0) {
          active = jump;
          highlight();
          return true;
        }
      }
      if (e.key === "Enter" || e.key === " ") {
        const item = items[active];
        if (!item) return true;
        const ret = item.activate();
        // A selected leaf dismisses the whole menu stack, just like the
        // pointer path in buildRow. Escape/ArrowLeft still close only the
        // current submenu level so keyboard users can walk back up.
        if (ret !== false) (opts.onActivateClose ?? onClose)();
        return true;
      }
      if (e.key.length === 1 && !e.meta && !e.ctrl && !e.alt) {
        // A row whose label marks the key (`&Open`): the only one is chosen;
        // several take turns being highlighted.
        const marked = items
          .map((it, i) => (it.accessKey === e.key.toLowerCase() ? i : -1))
          .filter((i) => i >= 0);
        if (marked.length === 1) {
          const index = marked[0];
          const it = index === undefined ? undefined : items[index];
          if (index === undefined || !it) return true;
          active = index;
          highlight();
          const ret = it.activate();
          if (ret !== false) (opts.onActivateClose ?? onClose)();
          return true;
        }
        if (marked.length > 1) {
          const next = marked.find((i) => i > active) ?? marked[0];
          if (next === undefined) return true;
          active = next;
          highlight();
          return true;
        }
        const jump = typeAhead.find(e.key, items, active, (it) => it.label);
        if (jump < 0) return true;
        active = jump;
        highlight();
      }
      return true;
    },
    { keys: "all" },
  );

  return {
    replace: (next, selectIndex) => {
      adopt(next, selectIndex === undefined ? active : selectIndex);
    },
    reveal: () => {
      items[active]?.row.scrollIntoView();
    },
    dispose: unregisterBroker,
  };
}

function applyHighlight(items: KbRow[], idx: number): void {
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const highlighted = i === idx;
    item?.setHighlighted(highlighted);
  }
  items[idx]?.row.scrollIntoView();
}

// ── Environment-owned menu composition ──

function toBounds(a: Bounds): Bounds {
  return { left: a.left, top: a.top, right: a.right, bottom: a.bottom };
}

interface DrillFrame {
  readonly title: string | null;
  readonly items: MenuItem[];
  readonly source?: Menu;
  readonly returnIndex: number;
}

interface LevelCtrl {
  environment: UiEnvironment;
  surface: MenuSurface;
  container: Widget;
  /** Where menu rows are mounted: `container` at root, or a scrollable body
   *  below the sticky back header while drilled into a narrow submenu. */
  rowsHost: Widget;
  depth: number;
  readonly touch: boolean;
  drillDown: boolean;
  drillStack: DrillFrame[];
  drillWatchDispose?: () => void;
  rootOpts?: MountOpts;
  openedAt: number;
  rows: Array<{ item: MenuItem; row: MenuRow }>;
  parentRow?: MenuRow;
  /** The item whose submenu is open from this level, and that level. */
  child?: { item: MenuItem; ctrl: LevelCtrl };
  /** Which side of its parent this flyout opened on; deeper submenus continue that way. */
  side?: "left" | "right";
  keyboard?: MenuKeyboard;
  closed?: boolean;
  /** Where it slid in from, and slides back to as it closes. */
  from?: { readonly x: number; readonly y: number };
}

async function resolveItems(src: MenuSource): Promise<MenuItem[]> {
  if (src instanceof Menu) {
    menuOpening(src);
    return menuRows(src);
  }
  const v = typeof src === "function" ? src() : src;
  return Promise.resolve(v);
}

function teardownLevel(ctrl: LevelCtrl): void {
  if (ctrl.closed || ctrl.surface.lifecycle === "disposed") return;
  ctrl.closed = true;
  ctrl.drillWatchDispose?.();
  ctrl.drillWatchDispose = undefined;
  ctrl.keyboard?.dispose();
  ctrl.parentRow?.setOpen(false);
  const from = ctrl.from ?? { x: 0, y: 0 };
  observeActionFailure(
    ctrl.surface
      .exit({ opacity: 0, translateX: px(from.x), translateY: px(from.y) }, SLIDE_MS)
      .then(() => {
        ctrl.surface.close();
      }),
    "[menu] close rejected:",
  );
  menuContext(ctrl.environment).safeZone.end();
}

type RootAnchor =
  | { mode: "point"; x: number; y: number }
  | { mode: "rect"; bounds: Bounds; placement?: Placement; matchWidth?: boolean };

interface MountOpts {
  environment: UiEnvironment;
  items: MenuItem[];
  /** The tree the level shows, when it is one: the level follows it. */
  source?: Menu;
  band?: ZBand;
  attachTo?: { parentRow: MenuRow; parentCtrl: LevelCtrl; item: MenuItem };
  depth: number;
  cursor: Point | null;
  root?: RootAnchor;
  opener?: WidgetNode;
  onClose?: () => void;
}

function mountLevel(opts: MountOpts): void {
  dismissTooltip(opts.environment);
  const { stack } = menuContext(opts.environment);
  stack.closeFrom(opts.depth);

  const surface = new MenuSurface();
  const band = opts.band ?? "menu";
  surface.band(band);
  if (opts.opener) openedBy(surface, opts.opener, Z_BANDS[band]);
  surface.transformOrigin("left", "top").visibility("hidden");

  const initialVp = opts.environment.services.geometry.read();
  const touch = isTouchMenu(opts.environment);
  const maxWidth = clampMenuMaxWidth(initialVp.width);
  const container = menuFrame({ maxWidth, touch }).minW(120);

  const initialItems = opts.source ? menuRows(opts.source) : opts.items;
  const openedAt = opts.environment.services.scheduler.now();
  const drillDown = opts.depth === 0 && usesDrillDownSubmenu(initialVp.width, touch);
  const ctrl: LevelCtrl = {
    environment: opts.environment,
    surface,
    container,
    rowsHost: container,
    depth: opts.depth,
    touch,
    drillDown,
    drillStack: [{ title: null, items: initialItems, source: opts.source, returnIndex: 0 }],
    rootOpts: opts,
    openedAt,
    rows: [],
    parentRow: opts.attachTo?.parentRow,
    closed: false,
  };
  // Populate rows before opening the surface so the initial mount/flush
  // already carries the complete menu tree (avoiding an empty menu frame
  // across the worker overlay bridge). A tree is read again now: an Open
  // handler may have changed it while its rows were on their way here.
  const kbItems = fillLevel(ctrl, initialItems, openedAt);

  surface.child(container).open(opts.environment);
  stack.push({
    depth: opts.depth,
    teardown: () => {
      teardownLevel(ctrl);
    },
    onClose: opts.onClose,
    data: surface,
  });

  surface.own(() => {
    ctrl.closed = true;
    ctrl.drillWatchDispose?.();
    ctrl.drillWatchDispose = undefined;
    ctrl.keyboard?.dispose();
  });
  if (opts.attachTo) opts.attachTo.parentCtrl.child = { item: opts.attachTo.item, ctrl };

  // Keyboard ownership starts with semantic mounting, before fonts/styles
  // finish. A fast Enter after ArrowRight must reach the new submenu.
  ctrl.keyboard = wireMenuKeyboard(
    ctrl.environment,
    kbItems,
    () => {
      stack.closeFrom(ctrl.depth);
    },
    {
      onEscape: () => {
        if (ctrl.drillDown && ctrl.drillStack.length > 1) {
          popDrillFrame(ctrl);
          return;
        }
        stack.closeFrom(ctrl.depth);
      },
      onLeft: () => {
        if (ctrl.drillDown && ctrl.drillStack.length > 1) {
          popDrillFrame(ctrl);
          return;
        }
        if (ctrl.depth > 0) stack.closeFrom(ctrl.depth);
      },
      onHighlight: (row) => {
        widgetKernel(ctrl.surface).semantics({ activeDescendant: row?.id });
      },
      onActivateClose: () => {
        closeAllMenus(ctrl.environment);
      },
    },
  );

  // A Menu tree is live: a change while the level is open redraws it (once
  // per turn, however many changes the turn made).
  const source = opts.source;
  if (source) {
    let queued = false;
    const off = watchMenu(source, () => {
      if (queued || ctrl.closed) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        if (ctrl.closed || ctrl.surface.lifecycle !== "mounted") return;
        const fresh = menuRows(source);
        const rootFrame = ctrl.drillStack[0];
        if (rootFrame) ctrl.drillStack[0] = { ...rootFrame, items: fresh };
        if (ctrl.drillStack.length > 1) return;
        refillLevel(ctrl, fresh, openedAt);
      });
    });
    surface.own(off);
  }

  void surface
    .whenReady()
    .then(() => {
      if (ctrl.closed || ctrl.surface.lifecycle !== "mounted") return;
      layoutLevel(ctrl, opts);
    })
    .catch(() => undefined);
}

/** Builds a level's rows into its container; returns their keyboard rows. */
function fillLevel(ctrl: LevelCtrl, items: MenuItem[], openedAt: number): KbRow[] {
  const kbItems: KbRow[] = [];
  let rowCount = 0;
  // A level whose rows mix glyphs and none keeps a glyph's slot in every
  // row, so all its labels start at one edge.
  const glyphSlot = items.some((it) => !it.separator && (it.icon || it.iconName || it.swatch));
  for (const it of items) {
    const { el, kb } = buildRow(it, ctrl, openedAt, glyphSlot);
    // A capped level scrolls its rows; they never squeeze to fit.
    el.shrink(0);
    if (it.header != null && rowCount > 0) el.borderTop(accentColor(0.4));
    ctrl.rowsHost.child(el);
    if (kb) kbItems.push(kb);
    rowCount++;
  }
  return kbItems;
}

/** Build the sticky back header shown at the top of a narrow drill-down submenu. */
function buildDrillBackRow(ctrl: LevelCtrl, title: string | null): { el: MenuRow; kb: KbRow } {
  const row = new MenuRow(false, undefined)
    .flexRow()
    .flexNone()
    .items("center")
    .gap(8)
    .padX(ctrl.touch ? 12 : 10)
    .padY(ctrl.touch ? 10 : 6)
    .cursor("pointer")
    .foreground(foregroundColor(0.95))
    .background(accentColor(0.08))
    .borderBottom(accentColor(0.4));
  if (ctrl.touch) row.minH(44);
  row
    .child(new Text("◂").style("inline").opacity(0.85).flexNone())
    .child(new Text(title || "Back").style("inline").growAuto().minW(0).ellipsis().weight("bold"));
  row.onHoverChange((hovered) => {
    row.setHovered(hovered);
  });
  bindMenuRowActivation(row, () => {
    popDrillFrame(ctrl);
  });
  const kb: KbRow = {
    row,
    label: title || "Back",
    accessKey: null,
    current: false,
    setHighlighted: (highlighted) => {
      row.setHighlighted(highlighted);
    },
    activate: () => {
      popDrillFrame(ctrl);
      return false;
    },
  };
  return { el: row, kb };
}

/** Render the top frame of `ctrl.drillStack` inside the single menu card and
 *  re-clamp the card inside the viewport without replaying the open slide. */
function renderDrillFrame(ctrl: LevelCtrl, selectIndex: number | null): void {
  if (ctrl.closed || ctrl.surface.lifecycle !== "mounted") return;
  ctrl.drillWatchDispose?.();
  ctrl.drillWatchDispose = undefined;
  const frame = requiredItem(ctrl.drillStack, ctrl.drillStack.length - 1);
  ctrl.rows = [];
  ctrl.container.replaceChildren([]);
  ctrl.container.maxH("none");

  const inSubmenu = ctrl.drillStack.length > 1;
  let kbItems: KbRow[];
  if (inSubmenu) {
    const back = buildDrillBackRow(ctrl, frame.title);
    const body = new Box().flexCol().flex("0 1 auto").minH(0).scrollY().thinScrollbar();
    ctrl.rowsHost = body;
    widgetKernel(ctrl.container).layout({ overflowY: "hidden" });
    ctrl.container.child(back.el).child(body);
    const subKb = fillLevel(ctrl, frame.items, ctrl.openedAt);
    kbItems = [back.kb, ...subKb];
    const initialActive = selectIndex ?? (subKb.length > 0 ? 1 : 0);
    ctrl.keyboard?.replace(kbItems, initialActive);
    if (frame.source) {
      let queued = false;
      const source = frame.source;
      ctrl.drillWatchDispose = watchMenu(source, () => {
        if (queued || ctrl.closed) return;
        queued = true;
        queueMicrotask(() => {
          queued = false;
          if (ctrl.closed || ctrl.surface.lifecycle !== "mounted") return;
          const top = ctrl.drillStack[ctrl.drillStack.length - 1];
          if (!top || top.source !== source) return;
          ctrl.drillStack[ctrl.drillStack.length - 1] = { ...top, items: menuRows(source) };
          renderDrillFrame(ctrl, null);
        });
      });
    }
  } else {
    ctrl.rowsHost = ctrl.container;
    widgetKernel(ctrl.container).layout({ overflowY: undefined });
    kbItems = fillLevel(ctrl, frame.items, ctrl.openedAt);
    ctrl.keyboard?.replace(kbItems, selectIndex);
  }

  ctrl.surface.flush();
  void ctrl.surface
    .whenReady()
    .then(() => {
      if (ctrl.closed || ctrl.surface.lifecycle !== "mounted") return;
      relayoutDrillLevel(ctrl);
    })
    .catch(() => undefined);
}

function popDrillFrame(ctrl: LevelCtrl): void {
  if (ctrl.drillStack.length <= 1) return;
  const popped = ctrl.drillStack.pop();
  renderDrillFrame(ctrl, popped?.returnIndex ?? 0);
}

/** Re-cap and re-clamp a drill-down menu after its rows change height. */
function relayoutDrillLevel(ctrl: LevelCtrl): void {
  const opts = ctrl.rootOpts;
  if (!opts) return;
  const area = floatingArea(ctrl.surface, ctrl.environment, levelAnchor(opts));
  const vp: Viewport = area;
  ctrl.container.maxW(clampMenuMaxWidth(Math.min(vp.width, vp.most?.width ?? vp.width)));
  const fromArea = (x: number, y: number) => ({ x: x + area.left, y: y + area.top });
  const inArea = (b: Bounds): Bounds => ({
    left: b.left - area.left,
    right: b.right - area.left,
    top: b.top - area.top,
    bottom: b.bottom - area.top,
  });
  const { width: menuW, height: menuH } = ctrl.surface.layoutSize();
  const inSubmenu = ctrl.drillStack.length > 1;
  const cap = (maxHeight: number | null | undefined) => {
    if (maxHeight == null) return;
    if (inSubmenu) {
      ctrl.container.maxH(maxHeight);
      widgetKernel(ctrl.container).layout({ overflowY: "hidden" });
    } else {
      ctrl.container.maxH(maxHeight).scrollY().thinScrollbar();
    }
  };
  const root = standing(ctrl, opts.root);
  if (root?.mode === "point") {
    const { left, top, maxHeight } = placeRootMenu(
      root.x - area.left,
      root.y - area.top,
      menuW,
      menuH,
      vp,
    );
    cap(maxHeight);
    const at = fromArea(left, top);
    ctrl.surface.position(at.x, at.y);
  } else if (root?.mode === "rect") {
    const { bounds } = root;
    const width = root.matchWidth ? Math.max(menuW, bounds.right - bounds.left) : menuW;
    const { left, top, maxHeight } = fitFloating(
      inArea(bounds),
      width,
      menuH,
      root.placement ?? "bottom-start",
      vp,
    );
    cap(maxHeight);
    const at = fromArea(left, top);
    ctrl.surface.position(at.x, at.y);
  }
  ctrl.surface.flush();
  const { width: finalW, height: finalH } = ctrl.surface.layoutSize();
  const current = ctrl.surface.currentPosition();
  const clamped = clampToViewport(
    current.left - area.left,
    current.top - area.top,
    finalW,
    finalH,
    vp,
  );
  const at = fromArea(clamped.left, clamped.top);
  ctrl.surface.position(at.x, at.y);
  ctrl.keyboard?.reveal();
}

/** Redraws an open level from its tree's current rows. An open submenu stays
 *  open while its item is still there (its row is the new one); otherwise it
 *  closes. */
function refillLevel(ctrl: LevelCtrl, items: MenuItem[], openedAt: number): void {
  const openChild = ctrl.child && !ctrl.child.ctrl.closed ? ctrl.child : null;
  ctrl.rows = [];
  ctrl.container.replaceChildren([]);
  const kbItems = fillLevel(ctrl, items, openedAt);
  ctrl.keyboard?.replace(kbItems);
  if (!openChild) return;
  const source = openChild.item.items;
  const kept = ctrl.rows.find((r) => r.item.items !== undefined && r.item.items === source);
  if (kept && source instanceof Menu) {
    openChild.ctrl.parentRow = kept.row;
    ctrl.child = { item: kept.item, ctrl: openChild.ctrl };
    kept.row.setOpen(true);
  } else {
    menuContext(ctrl.environment).stack.closeFrom(ctrl.depth + 1);
    ctrl.child = undefined;
  }
}

/** What a level's menu was opened at, in the desktop's coordinates: it says
 *  where all its levels may lie (`floatingArea`). */
function levelAnchor(opts: MountOpts): Bounds | null {
  if (opts.attachTo) return opts.attachTo.parentRow.measureLayout();
  return opts.root ? rootBounds(opts.root) : null;
}

function rootBounds(root: RootAnchor): Bounds {
  if (root.mode === "rect") return root.bounds;
  const { x, y } = root;
  return { left: x, right: x, top: y, bottom: y };
}

/** What a menu hangs from: where it was opened, or the taskbar's edge there
 *  when that is on the taskbar. */
function standing(ctrl: LevelCtrl, root: RootAnchor | undefined): RootAnchor | undefined {
  if (!root) return undefined;
  const edge = taskbarEdgeAt(ctrl.surface, ctrl.environment, rootBounds(root));
  if (!edge) return root;
  return {
    mode: "rect",
    ...(root.mode === "rect" ? { matchWidth: root.matchWidth } : {}),
    ...edge,
  };
}

function layoutLevel(ctrl: LevelCtrl, opts: MountOpts): void {
  const { safeZone } = menuContext(ctrl.environment);
  // Placed inside the area the host lets the menu lie in, in the menu's
  // coordinates: the viewport at (0, 0), or (a standalone app's popup) its
  // display in its opener window's coordinates. The placement rules work
  // from the area's corner; `inArea`/`fromArea` move between the two.
  const area = floatingArea(ctrl.surface, ctrl.environment, levelAnchor(opts));
  const vp: Viewport = area;
  ctrl.container.maxW(clampMenuMaxWidth(Math.min(vp.width, vp.most?.width ?? vp.width)));
  if (ctrl.depth === 0) ctrl.drillDown = usesDrillDownSubmenu(vp.width, ctrl.touch);
  const fromArea = (x: number, y: number) => ({ x: x + area.left, y: y + area.top });
  const inArea = (b: Bounds): Bounds => ({
    left: b.left - area.left,
    right: b.right - area.left,
    top: b.top - area.top,
    bottom: b.bottom - area.top,
  });
  const position = (left: number, top: number) => {
    const at = fromArea(left, top);
    ctrl.surface.position(at.x, at.y);
  };
  // offsetWidth/Height are layout-based (transform-free) — the menu starts
  // slid aside, so getBoundingClientRect would report the pre-animation
  // place and clamp against the wrong edge.
  const { width: menuW, height: menuH } = ctrl.surface.layoutSize();
  // What it opened out of: the parent menu, the point, or the box.
  let anchor: Bounds | null = null;
  const root = standing(ctrl, opts.root);

  // A level taller than the room it gets is capped there and its rows
  // scroll inside the frame (the frame's border and shadow stay put).
  const cap = (maxHeight: number | null | undefined) => {
    if (maxHeight != null) ctrl.container.maxH(maxHeight).scrollY().thinScrollbar();
  };

  if (opts.attachTo) {
    const attachment = opts.attachTo;
    const parentRect = attachment.parentCtrl.surface.measureLayout();
    anchor = parentRect;
    const rowRect = attachment.parentRow.measureLayout();
    const { left, top, side, maxHeight } = placeFlyoutMenu(
      inArea(parentRect),
      inArea(rowRect),
      menuW,
      menuH,
      vp,
      EDGE_MARGIN,
      attachment.parentCtrl.side ?? "right",
    );
    ctrl.side = side;
    cap(maxHeight);
    position(left, top);
    opts.attachTo.parentRow.setOpen(true);
    if (opts.cursor) {
      safeZone.begin({
        rect: ctrl.surface.measureLayout(),
        cursorX: opts.cursor.x,
        cursorY: opts.cursor.y,
        side,
        onActive: (active) => {
          for (const { row } of attachment.parentCtrl.rows) {
            row.setHoverSuppressed(active);
          }
        },
      });
    }
  } else if (root?.mode === "point") {
    const { x, y } = root;
    anchor = { left: x, right: x, top: y, bottom: y };
    const { left, top, maxHeight } = placeRootMenu(x - area.left, y - area.top, menuW, menuH, vp);
    cap(maxHeight);
    position(left, top);
  } else if (root?.mode === "rect") {
    const { bounds } = root;
    anchor = bounds;
    if (root.matchWidth) ctrl.surface.minW(bounds.right - bounds.left);
    const width = root.matchWidth ? Math.max(menuW, bounds.right - bounds.left) : menuW;
    const { left, top, maxHeight } = fitFloating(
      inArea(bounds),
      width,
      menuH,
      root.placement ?? "bottom-start",
      vp,
    );
    cap(maxHeight);
    position(left, top);
  }

  // Final clamp — pulls the box back to at least EDGE_MARGIN from every
  // viewport edge (re-reads post-clamp size since max-height may have
  // shrunk it).
  ctrl.surface.flush();
  const { width: finalW, height: finalH } = ctrl.surface.layoutSize();
  const current = ctrl.surface.currentPosition();
  const clamped = clampToViewport(
    current.left - area.left,
    current.top - area.top,
    finalW,
    finalH,
    vp,
  );
  const at = fromArea(clamped.left, clamped.top);
  const placed = { left: at.x, top: at.y };
  ctrl.surface.position(placed.left, placed.top);
  // The highlighted row (a drop-down's current choice) shows on open, now
  // that the level has its height.
  ctrl.keyboard?.reveal();

  ctrl.surface.visibility("visible");
  // It slides out of what it opened from (a dropdown down from its button,
  // a submenu sideways out of its parent, a context menu down from the
  // pointer) and back the same way as it closes, as a popover does.
  // `enter()` rests on the browser default (opacity 1, no transform): no
  // stylesheet sets either on the menu host.
  ctrl.from = anchor
    ? slideFrom(anchor, {
        left: placed.left,
        top: placed.top,
        right: placed.left + finalW,
        bottom: placed.top + finalH,
      })
    : { x: 0, y: 0 };
  ctrl.surface.enter(
    { opacity: 0, translateX: px(ctrl.from.x), translateY: px(ctrl.from.y) },
    SLIDE_MS,
  );

  // The renderer routes outside presses to every open surface. Keep clicks
  // within any menu level from dismissing the stack; anything else closes it.
  if (ctrl.depth === 0) {
    widgetKernel(ctrl.surface).onOutsidePressEvent((event) => {
      if (isMenuTarget(ctrl.environment, event.targetWidgets)) return;
      closeAllMenus(ctrl.environment);
    });
  }
}

function openChildren(it: MenuItem, row: MenuRow, ctrl: LevelCtrl, cursor: Point | null): void {
  const itemsRaw = requiredValue(it.items, "menu-engine.ts: expected submenu items");
  const returnIndex = Math.max(
    0,
    ctrl.rows.filter((entry) => !entry.item.disabled).findIndex((entry) => entry.row === row),
  );
  void resolveItems(itemsRaw).then((items) => {
    // Re-check: this level might have been torn down while items resolved.
    if (ctrl.closed || ctrl.surface.lifecycle !== "mounted") return;
    if (ctrl.drillDown) {
      ctrl.drillStack.push({
        title: captionText(it.label ?? ""),
        items,
        ...(itemsRaw instanceof Menu ? { source: itemsRaw } : {}),
        returnIndex: returnIndex + (ctrl.drillStack.length > 1 ? 1 : 0),
      });
      renderDrillFrame(ctrl, null);
      return;
    }
    mountLevel({
      items,
      ...(itemsRaw instanceof Menu ? { source: itemsRaw } : {}),
      environment: ctrl.environment,
      attachTo: {
        parentRow: row,
        parentCtrl: ctrl,
        item: it,
      },
      opener: ctrl.surface,
      depth: ctrl.depth + 1,
      cursor,
    });
  });
}

/** A menu row's glyph, and the slot kept for one in a row without. */
const MENU_GLYPH = 16;

function buildRow(
  it: MenuItem,
  ctrl: LevelCtrl,
  openedAt: number,
  glyphSlot = false,
): { el: Widget; kb: KbRow | null } {
  const { stack, safeZone } = menuContext(ctrl.environment);
  if (it.separator) {
    const el = new Box().h(1).marginY(2).background(accentColor(0.35));
    widgetKernel(el).semantics({ role: "separator" });
    return { el, kb: null };
  }
  if (it.header != null) {
    const el = new Box()
      .text(it.header)
      .padX(10)
      .padY(4)
      .size(11)
      .letterSpacing(0.05)
      .foreground(foregroundColor(0.55))
      .borderBottom(accentColor(0.4));
    return { el, kb: null };
  }

  const row = new MenuRow(!!it.current, it.indicator)
    .flexRow()
    .items("center")
    .gap(8)
    .padX(ctrl.touch ? 12 : 10)
    .padY(ctrl.touch ? 10 : 6)
    .cursor(it.disabled ? "default" : "pointer")
    .foreground(
      it.disabled ? foregroundColor(0.35) : it.muted ? foregroundColor(0.5) : foregroundColor(0.85),
    );
  if (ctrl.touch) row.minH(44);
  const hasSub = !!it.items;
  if (it.disabled || hasSub) {
    widgetKernel(row).semantics({
      ...(it.disabled ? { disabled: true } : {}),
      ...(hasSub ? { hasPopup: "menu" } : {}),
    });
  }
  if (it.disabled) row.noPointer();

  if (it.icon) row.child(it.icon);
  else if (it.iconName) row.child(new Icon(it.iconName).w(MENU_GLYPH).h(MENU_GLYPH).flexNone());
  else if (it.swatch) {
    const chip = new Box().flexNone().w(14).h(14).mR(6);
    chip.background(it.swatch).border(foregroundColor(0.25));
    row.child(chip);
  } else if (glyphSlot) row.child(new Box().w(MENU_GLYPH).h(MENU_GLYPH).flexNone());
  // `&Open` underlines the O; typing O while the menu is open chooses it.
  // A menu is as wide as its longest row, so the label grows from its own
  // width (flex-basis auto) and never wraps. `grow()`'s zero basis gave the
  // label no width under Yoga: Skia's menus stayed at their 120px minimum,
  // long rows wrapped, and the menu was placed by a stale height.
  const label = new Text()
    .style("inline")
    .text(captionContent(it.label ?? "").content)
    .growAuto()
    .minW(0)
    .nowrap()
    .ellipsis();
  row.child(label);
  if (it.trailingIcon) {
    row.child(it.trailingIcon.opacity(0.55));
  } else if (it.trailingIconName) {
    row.child(new Icon(it.trailingIconName).opacity(0.55));
  }
  // The key symbols the UI face lacks (⌘, ⇧, ⇥) are pixel key-cap glyphs,
  // inline 1em boxes; a fixed line height keeps a row with a shortcut as
  // tall as one without (⌃⇥ once grew Surf's Next Tab row from 26px to 41px).
  // Hide desktop shortcut hints on touch/mobile menus to reclaim width.
  if (it.shortcut && !ctrl.touch)
    row.child(
      new Text()
        .style("inline")
        .text(shortcutContent(it.shortcut))
        .flexNone()
        .mL(16)
        .opacity(0.55)
        .lineHeight(1),
    );
  if (hasSub) row.child(new Text("▸").style("inline").opacity(0.7).size(em(0.9)));
  if (it.indicator) {
    const indicator = new MenuIndicator(it.indicator, !!it.current);
    row.setIndicator(indicator).child(indicator);
  } else if (it.current) {
    row.child(new Icon("check").flexNone().w(14).h(14).mL(6).opacity(0.7));
  }

  ctrl.rows.push({ item: it, row });

  if (it.disabled) return { el: row, kb: null };

  row.onHoverChange((hovered) => {
    row.setHovered(hovered);
    if (hovered && !ctrl.environment.services.pointer?.coarse?.()) notifyMenuItemHover();
  });

  let activate: (() => void) | null = null;

  if (hasSub) {
    row.onHoverChange((hovered, pointer) => {
      if (ctrl.drillDown) return;
      if (!hovered) {
        safeZone.cancelPending();
        return;
      }
      if (ctrl.environment.services.scheduler.now() - openedAt < HOVER_OPEN_DELAY_MS) return;
      safeZone.open(pointer.x, pointer.y, () => {
        openChildren(it, row, ctrl, { x: pointer.x, y: pointer.y });
      });
    });
    bindMenuRowActivation(row, (point) => {
      safeZone.cancelPending();
      openChildren(it, row, ctrl, point);
    });
  } else {
    row.onHoverChange((hovered, pointer) => {
      if (ctrl.drillDown) return;
      if (!hovered) {
        safeZone.cancelPending();
        return;
      }
      safeZone.open(pointer.x, pointer.y, () => {
        stack.closeFrom(ctrl.depth + 1);
      });
    });
    activate = () => {
      try {
        if (it.action)
          observeActionFailure(Promise.resolve(it.action()), "[menu] action rejected:");
        else if (it.run) observeActionFailure(Promise.resolve(it.run()), "[menu] action rejected:");
      } catch (err) {
        console.error("[menu] action threw:", err);
      }
      if (!it.keepOpen) return;
      if (it.radioGroup) {
        for (const sibling of ctrl.rows) {
          if (sibling.item.radioGroup !== it.radioGroup) continue;
          const current = sibling.row === row;
          sibling.item.current = current;
          sibling.row.setCurrent(current);
        }
      }
    };
    const doActivate = activate;
    bindMenuRowActivation(row, () => {
      if (!it.keepOpen) closeAllMenus(ctrl.environment);
      doActivate();
    });
  }

  const kb: KbRow = {
    row,
    label: it.label === undefined ? undefined : captionText(it.label),
    accessKey: it.label === undefined ? null : parseMnemonic(it.label).key,
    current: !!it.current,
    setHighlighted: (highlighted) => {
      row.setHighlighted(highlighted);
    },
    activate: hasSub
      ? () => {
          openChildren(it, row, ctrl, null);
          return false;
        }
      : it.keepOpen
        ? () => {
            activate?.();
            return false;
          }
        : () => {
            activate?.();
            return undefined;
          },
    expand: hasSub
      ? () => {
          openChildren(it, row, ctrl, null);
        }
      : undefined,
  };
  return { el: row, kb };
}

/** Full js/menu.js feature-parity menu, built on Surface. Accepts EITHER
 *  anchor form: `{ x, y }` (context menus) or `{ anchor, placement?,
 *  matchWidth? }` (dropdowns — Select/MenuButton). */
export function openMenu(opts: MenuOpenOpts, environment: UiEnvironment): MenuHandle {
  if (environment.disposed) throw new Error("UI environment is disposed");
  dismissTooltip(environment);
  const context = menuContext(environment);
  const sequence = ++context.sequence;
  let cancelled = false;
  const source = opts.items instanceof Menu ? opts.items : undefined;
  void resolveItems(opts.items).then((items) => {
    if (cancelled || environment.disposed || context.sequence !== sequence) return;
    const root: RootAnchor = opts.anchor
      ? {
          mode: "rect",
          bounds: toBounds(opts.anchor),
          placement: opts.placement,
          matchWidth: opts.matchWidth,
        }
      : { mode: "point", x: opts.x ?? 0, y: opts.y ?? 0 };
    mountLevel({
      items,
      ...(source ? { source } : {}),
      environment,
      band: opts.band,
      depth: 0,
      cursor: null,
      root,
      ...(opts.opener ? { opener: opts.opener } : {}),
      onClose: opts.onClose,
    });
  });
  return {
    close: () => {
      cancelled = true;
      if (context.sequence === sequence) closeAllMenus(environment);
    },
  };
}
