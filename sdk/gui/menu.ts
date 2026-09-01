// menu.ts — the toolkit's menu engine (shell-migration epic #420, menu
// convergence PR1+PR2).
//
// Full js/menu.js feature parity, built ON Surface (sdk/gui/surface.ts):
// submenus with hover-open + the safe-zone triangle, lazy/async items,
// keepOpen + radioGroup repaint, checked/radio indicators, keyboard nav +
// typeahead, viewport clamping with oversize scroll, and menu-stack semantics
// (closeAllMenus; a submenu chain closes as a unit). This is now the ONLY
// menu implementation in the codebase — PR2 converted every caller and
// deleted js/menu.js, js/context-menu.js, js/context-menu-keyboard.js, and
// js/menu-triangle.js (the legacy DOM engine this module was ported from).
//
// ── Class-vocabulary contract (do not rename) ──
// The floater HOST (the Surface element) stamps `yore-context-menu` (+ caller
// `className`) — the menu engine's own historical name for the `yore-popup`
// hit-test class every OTHER Surface-based floater uses (openPopover,
// openListbox). The full contract — the six guard sites, why `yore-context-menu`
// didn't get renamed to `yore-popup` when the engine landed, and what's free to
// change — is documented ONCE, canonically, in sdk/gui/surface.ts (the
// "Class-vocabulary contract" section). Row classes (`cbm-item`, `is-current`,
// `is-highlighted`, `has-submenu`, …) are shadow-sealed engine-internal detail
// with no external reader — free to change.
//
// sdk/gui stays decoupled from js/: layeredBaseSheets + the keyboard broker
// are reached via runtime dynamic import(), same seam surface.ts uses.

import { Box, Icon, Span, Widget, em, signal, type ClickInfo } from "./toolkit.ts";
import {
  EDGE_MARGIN,
  Z_BANDS,
  computePlacement,
  type Bounds,
  type Placement,
  type ZBand,
} from "./surface.ts";
import { viewport } from "../platform/dom.ts";

interface KeyboardModule {
  pushHandler(name: string, handler: (e: KeyboardEvent) => boolean | void): () => void;
}
let keyboardPromise: Promise<KeyboardModule> | null = null;
function loadKeyboard(): Promise<KeyboardModule> {
  return (keyboardPromise ??= import("../../js/keyboard.ts") as Promise<KeyboardModule>);
}
interface AppStylesModule {
  layeredBaseSheets(): Promise<CSSStyleSheet[]>;
}
let appStylesPromise: Promise<AppStylesModule> | null = null;
function loadAppStyles(): Promise<AppStylesModule> {
  return (appStylesPromise ??= import("../../js/app-styles.ts") as Promise<AppStylesModule>);
}

// ── Public types ──

export interface MenuItem {
  label?: string;
  /** Widget rendered in the leading icon slot. */
  icon?: Icon;
  /** Semantic icon name for retained callers that do not own legacy widgets. */
  iconName?: string;
  /** A resolved CSS color rendered as a flat chip in the icon slot instead
   *  of `icon` (Stickies' paper picker). */
  swatch?: string;
  /** Activated on click/Enter. `run` is accepted as an alias. */
  action?: () => void;
  run?: () => void;
  /** An array OR an async/sync function returning one (lazy submenus). A
   *  row with `items` becomes a submenu parent. */
  items?: MenuItem[] | (() => MenuItem[] | Promise<MenuItem[]>);
  current?: boolean;
  disabled?: boolean;
  separator?: boolean;
  header?: string;
  /** Right-aligned indicator glyph. `current` marks the on state. */
  indicator?: "radio" | "check";
  /** With `keepOpen`: activating this row repaints `is-current` across every
   *  row sharing the group, in place. */
  radioGroup?: string;
  /** Widget rendered right-aligned before the indicator. */
  trailingIcon?: Icon;
  /** Semantic icon name for retained callers that do not own legacy widgets. */
  trailingIconName?: string;
  /** Action runs but the menu stays open (settings rows). */
  keepOpen?: boolean;
}

export interface MenuHandle {
  close(): void;
}

export interface MenuOpenOpts {
  /** Context-menu anchor — a viewport point. */
  x?: number;
  y?: number;
  /** Dropdown anchor — a rect (Select/MenuButton). */
  anchor?: ClickInfo | Bounds;
  placement?: Placement;
  matchWidth?: boolean;
  items: MenuItem[] | (() => MenuItem[] | Promise<MenuItem[]>);
  band?: ZBand;
  /** Extra px pulled between the menu's near edge and the anchor point —
   *  e.g. the taskbar's flip-up context menu keeps its bottom edge 4px
   *  ABOVE the cursor so the next tap can't land on the top row. */
  cursorGap?: number;
  onClose?: () => void;
}

/** Convenience 2-liner for the ~18 plain context-menu call sites. */
export function openContextMenu(x: number, y: number, items: MenuItem[]): MenuHandle {
  return openMenu({ x, y, items });
}

// ── Pure positioning (bun-testable, no DOM) ──

export const HOVER_OPEN_DELAY_MS = 200;
export const SAFE_ZONE_DELAY_MS = 300;

export interface Viewport {
  width: number;
  height: number;
}

export interface RootPlacement {
  left: number;
  top: number;
  maxHeight?: number;
}

/** The context-menu root placement algorithm — anchored at a point (x, y):
 *  flips left when it would overflow the right edge; when it would overflow
 *  the bottom edge, picks whichever side (above/below) has more room and
 *  flips there, and when NEITHER side fits clamps `maxHeight` to that space
 *  so the menu scrolls instead of overflowing past the viewport. Mirrors
 *  js/menu.js's point-anchor branch line for line. */
export function placeRootMenu(
  x: number,
  y: number,
  menuW: number,
  menuH: number,
  vp: Viewport,
  margin = EDGE_MARGIN,
): RootPlacement {
  let left = x;
  let top = y;
  if (left + menuW + margin > vp.width) {
    left = Math.max(margin, x - menuW);
  }
  let maxHeight: number | undefined;
  if (top + menuH + margin > vp.height) {
    const spaceAbove = y - margin;
    const spaceBelow = vp.height - y - margin;
    if (spaceAbove >= spaceBelow) {
      if (menuH <= spaceAbove) {
        top = y - menuH;
      } else {
        top = margin;
        maxHeight = spaceAbove;
      }
    } else if (menuH > spaceBelow) {
      maxHeight = spaceBelow;
    }
  }
  return { left, top, maxHeight };
}

export interface FlyoutPlacement {
  left: number;
  top: number;
  side: "left" | "right";
}

/** The flyout placement algorithm — opens right of the parent menu at the
 *  row's top edge, flips to the parent's left edge when it wouldn't fit, and
 *  clamps `top` so it never overflows the bottom edge. Mirrors js/menu.js's
 *  `attachTo` branch. */
export function placeFlyoutMenu(
  parentRect: Bounds,
  rowRect: Bounds,
  menuW: number,
  menuH: number,
  vp: Viewport,
  margin = EDGE_MARGIN,
): FlyoutPlacement {
  let left = parentRect.right;
  let top = rowRect.top;
  let side: "left" | "right" = "right";
  if (left + menuW + margin > vp.width) {
    left = Math.max(margin, parentRect.left - menuW);
    side = "left";
  }
  if (top + menuH + margin > vp.height) {
    top = Math.max(margin, vp.height - menuH - margin);
  }
  return { left, top, side };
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
  private pendingTimer: ReturnType<typeof setTimeout> | null = null;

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
      clearTimeout(this.pendingTimer);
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
    this.pendingTimer = setTimeout(() => {
      this.pendingTimer = null;
      action();
    }, delay);
    return false;
  }

  cancelPending(): void {
    if (this.pendingTimer) {
      clearTimeout(this.pendingTimer);
      this.pendingTimer = null;
    }
  }
}

// Module-scoped (menu-triangle.js's globals were module-scoped too — the
// safe zone is only meaningful while the current deepest flyout is open, and
// the whole menu engine is itself a module-scoped singleton stack).
const safeZone = new SafeZone();

// ── Typeahead (pure) ──

/** First-letter jump: the index of the next item (wrapping from `active`)
 *  whose label starts with `ch` (case-insensitive), or null if nothing
 *  matches. Ported from context-menu-keyboard.js's jumpToLetter. Consumes a
 *  printable key ONLY on a match — the caller must let a non-match fall
 *  through to any other handler. */
export function jumpToLetter(
  labels: ReadonlyArray<string | undefined>,
  active: number,
  ch: string,
): number | null {
  const lo = ch.toLowerCase();
  const n = labels.length;
  for (let off = 1; off <= n; off++) {
    const i = (active + off) % n;
    if (labels[i]?.toLowerCase().startsWith(lo)) return i;
  }
  return null;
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
      const ctrl = this.entries.pop()!;
      ctrl.teardown();
      ctrl.onClose?.();
    }
  }
  closeAll(): void {
    this.closeFrom(0);
  }
}

const stack = new MenuStack<MenuSurface>();

export function closeAllMenus(): void {
  stack.closeAll();
}

// ── Keyboard nav (absorbed from context-menu-keyboard.js) ──

interface KbRow {
  row: Widget;
  label?: string;
  /** Initial selection used by menu-owned rows. */
  current?: boolean;
  setHighlighted: (highlighted: boolean) => void;
  /** Runs on Enter/Space/click. Return `false` to opt out of auto-close
   *  (submenu-parent rows, keepOpen rows). */
  activate: () => boolean | void;
  /** Runs on ArrowRight (folders/submenus that expand without closing). */
  expand?: () => void;
}

/** Wire a freshly-mounted private menu level for keyboard navigation. */
function wireMenuKeyboard(
  items: KbRow[],
  onClose: () => void,
  opts: { onLeft?: () => void; onActivateClose?: () => void } = {},
): () => void {
  if (items.length === 0) return () => {};

  let active = items.findIndex((it) => it.current);
  if (active < 0) active = 0;
  applyHighlight(items, active);

  const moveListeners: Array<() => void> = [];
  items.forEach((it, i) => {
    const onMove = (hovered: boolean) => {
      if (!hovered) return;
      if (active !== i) {
        active = i;
        applyHighlight(items, active);
      }
    };
    it.row.onHoverChange(onMove);
    moveListeners.push(() => {});
  });

  const unregisterBroker = pendingKeyboard((kb) =>
    kb.pushHandler("context-menu", (e) => {
      if (e.key === "Escape") {
        onClose();
        return true;
      }
      if (e.key === "ArrowDown") {
        active = (active + 1) % items.length;
        applyHighlight(items, active);
        return true;
      }
      if (e.key === "ArrowUp") {
        active = (active - 1 + items.length) % items.length;
        applyHighlight(items, active);
        return true;
      }
      if (e.key === "Home") {
        active = 0;
        applyHighlight(items, active);
        return true;
      }
      if (e.key === "End") {
        active = items.length - 1;
        applyHighlight(items, active);
        return true;
      }
      if (e.key === "ArrowRight") {
        const it = items[active];
        if (it?.expand) {
          it.expand();
          return true;
        }
        return false;
      }
      if (e.key === "ArrowLeft") {
        if (opts.onLeft) {
          opts.onLeft();
          return true;
        }
        return false;
      }
      if (e.key === "Enter" || e.key === " ") {
        const ret = items[active].activate();
        // A selected leaf dismisses the whole menu stack, just like the
        // pointer path in buildRow. Escape/ArrowLeft still close only the
        // current submenu level so keyboard users can walk back up.
        if (ret !== false) (opts.onActivateClose ?? onClose)();
        return true;
      }
      if (e.key === "Tab") {
        onClose();
        return true;
      }
      if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const labels = items.map((it) => it.label);
        const jump = jumpToLetter(labels, active, e.key);
        if (jump == null) return false;
        active = jump;
        applyHighlight(items, active);
        return true;
      }
      return false;
    }),
  );

  return () => {
    for (const off of moveListeners) off();
    unregisterBroker();
  };
}

function applyHighlight(items: KbRow[], idx: number): void {
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const highlighted = i === idx;
    item.setHighlighted(highlighted);
  }
  items[idx]?.row.scrollIntoView();
}

/** A broker registration that resolves from cache (a microtask in every real
 *  run) but tolerates the handler being unregistered before it lands. */
function pendingKeyboard(register: (kb: KeyboardModule) => () => void): () => void {
  let unregister: (() => void) | null = null;
  let cancelled = false;
  void loadKeyboard().then((kb) => {
    if (cancelled) return;
    unregister = register(kb);
  });
  return () => {
    cancelled = true;
    unregister?.();
  };
}

// ── DOM engine ──

const CHECK_ICON = new URL("../../img/icons/pixelarticons/check.svg", import.meta.url).href;
const RADIO_OFF_ICON = new URL("../../img/icons/pixelarticons/circle.svg", import.meta.url).href;
const RADIO_ON_ICON = new URL("../../img/icons/yore/radio-on.svg", import.meta.url).href;
const CHECK_OFF_ICON = new URL("../../img/icons/pixelarticons/checkbox.svg", import.meta.url).href;
const CHECK_ON_ICON = new URL("../../img/icons/pixelarticons/checkbox-on.svg", import.meta.url)
  .href;

function accentColor(a: number): string {
  return `rgb(var(--c-accent) / ${a})`;
}
function fgColor(a: number): string {
  return `rgb(var(--c-fg) / ${a})`;
}

class Glyph extends Box {
  constructor(pxClass: string | null, url?: string) {
    super();
    this.flexNone().w(14).h(14);
    if (pxClass) this.child(new Icon(pxClass.replace(/^px-/, "")).w(14).h(14));
    if (url) {
      this.set("background-color", "currentColor");
      this.set("-webkit-mask", `url(${url}) center/contain no-repeat`);
      this.set("mask", `url(${url}) center/contain no-repeat`);
    }
  }
}

class MenuIndicator extends Box {
  constructor(
    private readonly kind: "radio" | "check",
    current: boolean,
  ) {
    super();
    this.flexNone().w("0.9em").h("0.9em");
    this.setCurrent(current);
  }

  setCurrent(current: boolean): this {
    const url =
      this.kind === "radio"
        ? current
          ? RADIO_ON_ICON
          : RADIO_OFF_ICON
        : current
          ? CHECK_ON_ICON
          : CHECK_OFF_ICON;
    return this.bg("currentColor")
      .set("-webkit-mask", `url(${url}) center/contain no-repeat`)
      .set("mask", `url(${url}) center/contain no-repeat`)
      .opacity(current ? 1 : this.kind === "radio" ? 0.35 : 0.45);
  }
}

class MenuRow extends Box {
  private highlighted = false;
  private open = false;
  private hovered = false;
  private hoverSuppressed = false;
  private indicator: MenuIndicator | null = null;

  constructor(
    private current: boolean,
    private readonly indicatorKind: "radio" | "check" | undefined,
  ) {
    super();
    this.renderState();
  }

  setIndicator(indicator: MenuIndicator): this {
    this.indicator = indicator;
    return this;
  }

  setCurrent(current: boolean): void {
    this.current = current;
    this.indicator?.setCurrent(current);
    this.renderState();
  }

  setHighlighted(highlighted: boolean): void {
    this.highlighted = highlighted;
    this.renderState();
  }

  setOpen(open: boolean): void {
    this.open = open;
    this.renderState();
  }

  setHovered(hovered: boolean): void {
    this.hovered = hovered;
    this.renderState();
  }

  setHoverSuppressed(suppressed: boolean): void {
    this.hoverSuppressed = suppressed;
    this.renderState();
  }

  private renderState(): void {
    const background = this.highlighted
      ? accentColor(0.32)
      : this.open || (this.current && !this.indicatorKind)
        ? accentColor(0.18)
        : this.hovered && !this.hoverSuppressed && !this.indicatorKind
          ? accentColor(0.1)
          : "transparent";
    this.bg(background)
      .outline(this.highlighted ? `1px solid ${accentColor(0.7)}` : "none")
      .outlineOffset(-1);
  }
}

function toBounds(a: ClickInfo | Bounds): Bounds {
  return { left: a.left, top: a.top, right: a.right, bottom: a.bottom };
}

interface LevelCtrl {
  surface: MenuSurface;
  container: Box;
  depth: number;
  rows: Array<{ item: MenuItem; row: MenuRow }>;
  parentRow?: MenuRow;
  outsideListener?: (ev: Event) => void;
  unregisterKb?: () => void;
}

class MenuSurface extends Widget {
  private readonly contentRoot: ShadowRoot;

  constructor() {
    super("yore-surface");
    // Stable host hook used by desktop/window hit-testing and visual tooling.
    this.bindClass("yore-context-menu", signal(true));
    this.fixed().z(Z_BANDS.modal);
    this.node.setAttribute("role", "menu");
    this.contentRoot = this.node.attachShadow({ mode: "open" });
  }

  band(band: ZBand): this {
    return this.z(Z_BANDS[band]);
  }

  mount(): this {
    document.body.appendChild(this.node);
    return this;
  }

  mountContainer(container: MenuContainer): this {
    container.mountIn(this.contentRoot);
    return this.own(() => container.dispose());
  }

  adoptStyles(sheets: CSSStyleSheet[]): void {
    this.contentRoot.adoptedStyleSheets = sheets;
  }

  containsPath(path: EventTarget[]): boolean {
    return path.includes(this.node);
  }

  layoutSize(): { width: number; height: number } {
    return { width: this.node.offsetWidth, height: this.node.offsetHeight };
  }

  currentPosition(): { left: number; top: number } {
    return {
      left: parseFloat(this.node.style.left || "0"),
      top: parseFloat(this.node.style.top || "0"),
    };
  }
}

class MenuContainer extends Box {
  mountIn(root: ShadowRoot): void {
    root.appendChild(this.node);
  }
}

async function resolveItems(
  src: MenuItem[] | (() => MenuItem[] | Promise<MenuItem[]>),
): Promise<MenuItem[]> {
  const v = typeof src === "function" ? src() : src;
  return Promise.resolve(v);
}

function teardownLevel(ctrl: LevelCtrl): void {
  ctrl.unregisterKb?.();
  if (ctrl.outsideListener) {
    document.removeEventListener("pointerdown", ctrl.outsideListener, true);
    ctrl.outsideListener = undefined;
  }
  ctrl.parentRow?.setOpen(false);
  void ctrl.surface
    .exit({ opacity: "0", transform: "scale(0.94)" }, 120)
    .then(() => ctrl.surface.dispose());
  safeZone.end();
}

interface RootAnchor {
  mode: "point" | "rect";
  x?: number;
  y?: number;
  bounds?: Bounds;
  placement?: Placement;
  matchWidth?: boolean;
  cursorGap?: number;
}

interface MountOpts {
  items: MenuItem[];
  band?: ZBand;
  attachTo?: { parentRow: MenuRow; parentCtrl: LevelCtrl };
  depth: number;
  cursor: Point | null;
  root?: RootAnchor;
  onClose?: () => void;
}

function mountLevel(opts: MountOpts): void {
  stack.closeFrom(opts.depth);

  const surface = new MenuSurface();
  surface.band(opts.band ?? "menu");
  surface.transformOrigin("top left").visibility("hidden");
  surface.mount();

  const container = new MenuContainer()
    .flexCol()
    .minW(120)
    .boxBorder()
    .border(accentColor(0.55))
    .bg("var(--bg-window)")
    .shadow(`2px 2px 0 ${accentColor(0.2)}`)
    .font("'VT323', monospace")
    .size(14)
    .padY(2);
  surface.mountContainer(container);

  const ctrl: LevelCtrl = {
    surface,
    container,
    depth: opts.depth,
    rows: [],
    parentRow: opts.attachTo?.parentRow,
  };
  stack.push({
    depth: opts.depth,
    teardown: () => teardownLevel(ctrl),
    onClose: opts.onClose,
    data: surface,
  });

  const openedAt = performance.now();
  const kbItems: KbRow[] = [];
  let rowCount = 0;
  for (const it of opts.items) {
    const { el, kb } = buildRow(it, ctrl, openedAt);
    if (it.header != null && rowCount > 0) el.borderTop(accentColor(0.4));
    container.child(el);
    if (kb) kbItems.push(kb);
    rowCount++;
  }

  void loadAppStyles()
    .then((m) => m.layeredBaseSheets())
    .then((sheets) => {
      if (!surface.isConnected()) return; // torn down while sheets/items resolved
      surface.adoptStyles(sheets);
      layoutLevel(ctrl, opts, kbItems);
    });
}

function layoutLevel(ctrl: LevelCtrl, opts: MountOpts, kbItems: KbRow[]): void {
  const vp: Viewport = viewport();
  // offsetWidth/Height are layout-based (transform-free) — the menu starts
  // at scale(0.94) so getBoundingClientRect would report the pre-animation
  // size and clamp against the wrong edge.
  const { width: menuW, height: menuH } = ctrl.surface.layoutSize();

  if (opts.attachTo) {
    const parentRect = opts.attachTo.parentCtrl.surface.rect();
    const rowRect = opts.attachTo.parentRow.rect();
    const { left, top, side } = placeFlyoutMenu(parentRect, rowRect, menuW, menuH, vp);
    ctrl.surface.left(left).top(top);
    opts.attachTo.parentRow.setOpen(true);
    if (opts.cursor) {
      safeZone.begin({
        rect: ctrl.surface.rect(),
        cursorX: opts.cursor.x,
        cursorY: opts.cursor.y,
        side,
        onActive: (active) => {
          for (const { row } of opts.attachTo!.parentCtrl.rows) {
            row.setHoverSuppressed(active);
          }
        },
      });
    }
  } else if (opts.root?.mode === "point") {
    const gap = opts.root.cursorGap ?? 0;
    const { left, top, maxHeight } = placeRootMenu(
      opts.root.x!,
      opts.root.y! - gap,
      menuW,
      menuH,
      vp,
    );
    ctrl.surface.left(left).top(top);
    if (maxHeight != null) {
      ctrl.surface.maxH(maxHeight).scrollY();
    }
  } else if (opts.root?.mode === "rect") {
    const bounds = opts.root.bounds!;
    const { left, top } = computePlacement(
      bounds,
      menuW,
      menuH,
      opts.root.placement ?? "bottom-start",
      vp,
    );
    ctrl.surface.left(left).top(top);
    if (opts.root.matchWidth) ctrl.surface.minW(bounds.right - bounds.left);
  }

  // Final clamp — pulls the box back to at least EDGE_MARGIN from every
  // viewport edge (re-reads post-clamp size since max-height may have
  // shrunk it).
  {
    const { width: finalW, height: finalH } = ctrl.surface.layoutSize();
    const { left: curLeft, top: curTop } = ctrl.surface.currentPosition();
    const { left, top } = clampToViewport(curLeft, curTop, finalW, finalH, vp);
    ctrl.surface.left(left).top(top);
  }

  ctrl.surface.visibility("visible");
  // Match the classic js/menu.js open feel: scale(0.94)+fade → resting,
  // ~100ms — same call `openPopover`/`openListbox` make. Plain `Widget.enter()`
  // is safe here now that css/yore-menu.css (PR3 deleted it) no longer declares
  // `.yore-context-menu { opacity: 0 }` as a legacy un-important default for
  // `enter()`'s "remove the inline from-properties" reveal to fall through to
  // — this host's resting opacity/transform now come from nothing but the
  // browser default (1 / none), exactly what `enter()` assumes.
  ctrl.surface.enter({ opacity: "0", transform: "scale(0.94)" }, 100);

  ctrl.unregisterKb = wireMenuKeyboard(kbItems, () => stack.closeFrom(ctrl.depth), {
    onLeft: ctrl.depth > 0 ? () => stack.closeFrom(ctrl.depth) : undefined,
    onActivateClose: closeAllMenus,
  });

  // One outside-click listener per stack — registered on the root, next
  // tick (so the click that opened the menu can't immediately close it).
  if (ctrl.depth === 0) {
    setTimeout(() => {
      const onOutside = (ev: Event) => {
        const path = (ev as PointerEvent).composedPath?.() ?? [];
        for (const entry of stack.all()) {
          if (entry.data?.containsPath(path)) return;
        }
        closeAllMenus();
      };
      ctrl.outsideListener = onOutside;
      document.addEventListener("pointerdown", onOutside, true);
    }, 0);
  }
}

function openChildren(it: MenuItem, row: MenuRow, ctrl: LevelCtrl, cursor: Point | null): void {
  const itemsRaw = it.items!;
  void resolveItems(itemsRaw).then((items) => {
    // Re-check: this level might have been torn down while items resolved.
    if (!ctrl.surface.isConnected()) return;
    mountLevel({
      items,
      attachTo: {
        parentRow: row,
        parentCtrl: ctrl,
      },
      depth: ctrl.depth + 1,
      cursor,
    });
  });
}

function buildRow(it: MenuItem, ctrl: LevelCtrl, openedAt: number): { el: Box; kb: KbRow | null } {
  if (it.separator) {
    return { el: new Box().h(1).mY(2).bg(accentColor(0.35)), kb: null };
  }
  if (it.header != null) {
    const el = new Box()
      .text(it.header)
      .padX(10)
      .padY(4)
      .size(11)
      .letterSpacing(0.05)
      .color(fgColor(0.55))
      .borderBottom(accentColor(0.4));
    return { el, kb: null };
  }

  const row = new MenuRow(!!it.current, it.indicator)
    .flexRow()
    .gap(8)
    .padX(10)
    .padY(6)
    .cursor(it.disabled ? "default" : "pointer")
    .color(it.disabled ? fgColor(0.35) : fgColor(0.85));
  const hasSub = !!it.items;
  if (it.disabled) row.noPointer();

  if (it.icon) row.child(it.icon);
  else if (it.iconName) row.child(new Icon(it.iconName));
  else if (it.swatch) {
    const chip = new Box().flexNone().w(14).h(14).mR(6);
    chip.bg(it.swatch).border("rgb(0 0 0 / 0.25)");
    row.child(chip);
  }
  const label = new Span(it.label ?? "").grow();
  row.child(label);
  if (it.trailingIcon) {
    row.child(it.trailingIcon.opacity(0.55));
  } else if (it.trailingIconName) {
    row.child(new Icon(it.trailingIconName).opacity(0.55));
  }
  if (hasSub) row.child(new Span("▸").opacity(0.7).size(em(0.9)));
  if (it.indicator) {
    const indicator = new MenuIndicator(it.indicator, !!it.current);
    row.setIndicator(indicator).child(indicator);
  } else if (it.current) {
    row.child(new Glyph(null, CHECK_ICON).mL(6).opacity(0.7));
  }

  ctrl.rows.push({ item: it, row });

  if (it.disabled) return { el: row, kb: null };

  row.onHoverChange((hovered) => row.setHovered(hovered));

  let activate: (() => void) | null = null;

  if (hasSub) {
    row.onHoverChange((hovered, pointer) => {
      if (!hovered) {
        safeZone.cancelPending();
        return;
      }
      if (performance.now() - openedAt < HOVER_OPEN_DELAY_MS) return;
      safeZone.open(pointer.x, pointer.y, () =>
        openChildren(it, row, ctrl, { x: pointer.x, y: pointer.y }),
      );
    });
    row.onPointerPress((event) => {
      event.preventDefault();
      event.consume();
      safeZone.cancelPending();
      openChildren(it, row, ctrl, { x: event.x, y: event.y });
    });
  } else {
    row.onHoverChange((hovered, pointer) => {
      if (!hovered) {
        safeZone.cancelPending();
        return;
      }
      safeZone.open(pointer.x, pointer.y, () => stack.closeFrom(ctrl.depth + 1));
    });
    activate = () => {
      try {
        if (it.action) it.action();
        else it.run?.();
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
    row.onPointerPress((event) => {
      event.preventDefault();
      event.consume();
      if (!it.keepOpen) closeAllMenus();
      doActivate();
    });
  }

  const kb: KbRow = {
    row,
    label: it.label,
    current: !!it.current,
    setHighlighted: (highlighted) => row.setHighlighted(highlighted),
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
          },
    expand: hasSub ? () => openChildren(it, row, ctrl, null) : undefined,
  };
  return { el: row, kb };
}

/** Full js/menu.js feature-parity menu, built on Surface. Accepts EITHER
 *  anchor form: `{ x, y }` (context menus) or `{ anchor, placement?,
 *  matchWidth? }` (dropdowns — Select/MenuButton). */
export function openMenu(opts: MenuOpenOpts): MenuHandle {
  let cancelled = false;
  void resolveItems(opts.items).then((items) => {
    if (cancelled) return; // close() ran before the (possibly async) items resolved
    const root: RootAnchor = opts.anchor
      ? {
          mode: "rect",
          bounds: toBounds(opts.anchor),
          placement: opts.placement,
          matchWidth: opts.matchWidth,
        }
      : { mode: "point", x: opts.x ?? 0, y: opts.y ?? 0, cursorGap: opts.cursorGap };
    mountLevel({
      items,
      band: opts.band,
      depth: 0,
      cursor: null,
      root,
      onClose: opts.onClose,
    });
  });
  return {
    close: () => {
      cancelled = true;
      closeAllMenus();
    },
  };
}
