// menu.ts — the toolkit's menu engine (shell-migration epic #420, menu
// convergence PR1).
//
// Full js/menu.js feature parity, built ON Surface (sdk/gui/surface.ts):
// submenus with hover-open + the safe-zone triangle, lazy/async items,
// keepOpen + radioGroup repaint, checked/radio indicators, keyboard nav +
// typeahead, viewport clamping with oversize scroll, native-modal top-layer
// parenting (inherited from Surface.mountToBody()), and menu-stack semantics
// (closeAllMenus; a submenu chain closes as a unit). js/menu.js + its
// friends (context-menu.js, context-menu-keyboard.js, menu-triangle.js) stay
// in place until PR2 converts their ~38 callers to import from here instead
// — from THIS PR on, this is the only menu ENGINE; menu.js becomes a
// deprecated caller of nothing, just old code waiting to be deleted.
//
// ── Class-vocabulary contract (do not rename) ──
// The floater HOST (the Surface element) stamps `cb-context-menu` (+ caller
// `className`) — six guards across the app hit-test against this class via
// closest()/contains() against the (shadow-retargeted) host: window-manager's
// CHROME_GUARD, desktop/context-menu.js, desktop/index.js, drop-targets.js,
// taskbar/start-menu.js, crosshair/index.js. Row classes (`cbm-item`,
// `is-current`, `is-highlighted`, `has-submenu`, …) are shadow-sealed
// engine-internal detail with no external reader — free to change.
//
// sdk/gui stays decoupled from js/: layeredBaseSheets + the keyboard broker
// are reached via runtime dynamic import(), same seam surface.ts uses.

import { Box, Span, type ClickInfo } from "./toolkit.ts";
import {
  Surface,
  EDGE_MARGIN,
  computePlacement,
  type Bounds,
  type Placement,
  type ZBand,
} from "./surface.ts";

interface KeyboardModule {
  pushHandler(name: string, handler: (e: KeyboardEvent) => boolean | void): () => void;
}
let keyboardPromise: Promise<KeyboardModule> | null = null;
function loadKeyboard(): Promise<KeyboardModule> {
  return (keyboardPromise ??= import("../../js/keyboard.js") as Promise<KeyboardModule>);
}
interface AppStylesModule {
  layeredBaseSheets(): Promise<CSSStyleSheet[]>;
}
let appStylesPromise: Promise<AppStylesModule> | null = null;
function loadAppStyles(): Promise<AppStylesModule> {
  return (appStylesPromise ??= import("../../js/app-styles.js") as Promise<AppStylesModule>);
}

// ── Public types ──

export interface MenuItem {
  label?: string;
  /** px- class rendered in the icon slot. */
  icon?: string;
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
  /** px- class rendered right-aligned (before the indicator). */
  trailingIcon?: string;
  /** Action runs but the menu stays open (settings rows). */
  keepOpen?: boolean;
  /** Raw inline CSS for the label (e.g. a font-family preview). */
  labelStyle?: string;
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
  className?: string;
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

const stack = new MenuStack<HTMLElement>();

export function closeAllMenus(): void {
  stack.closeAll();
}

// ── Keyboard nav (absorbed from context-menu-keyboard.js) ──

export interface KbRow {
  el: HTMLElement;
  label?: string;
  /** Runs on Enter/Space/click. Return `false` to opt out of auto-close
   *  (submenu-parent rows, keepOpen rows). */
  activate: () => boolean | void;
  /** Runs on ArrowRight (folders/submenus that expand without closing). */
  expand?: () => void;
}

const HIGHLIGHT_CLASS = "is-highlighted";

/** Wire a freshly-mounted menu level for keyboard navigation. Returns an
 *  unregister function — call it from the menu's close path so the broker
 *  handler doesn't outlive the DOM. Exported so custom-chrome menus (the
 *  start menu's sidebar + slide animation) can wire themselves directly
 *  instead of going through `openMenu`. */
export function wireMenuKeyboard(
  _menuEl: HTMLElement,
  items: KbRow[],
  onClose: () => void,
  opts: { onLeft?: () => void } = {},
): () => void {
  if (items.length === 0) return () => {};

  let active = items.findIndex((it) => it.el.classList.contains("is-current"));
  if (active < 0) active = 0;
  applyHighlight(items, active);

  const moveListeners: Array<() => void> = [];
  items.forEach((it, i) => {
    const onMove = () => {
      if (active !== i) {
        active = i;
        applyHighlight(items, active);
      }
    };
    it.el.addEventListener("mousemove", onMove);
    moveListeners.push(() => it.el.removeEventListener("mousemove", onMove));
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
        if (ret !== false) onClose();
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
    items[i].el.classList.toggle(HIGHLIGHT_CLASS, i === idx);
  }
  const el = items[idx]?.el;
  el?.scrollIntoView({ block: "nearest" });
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
const RADIO_ON_ICON = new URL("../../img/icons/pc/radio-on.svg", import.meta.url).href;
const CHECK_OFF_ICON = new URL("../../img/icons/pixelarticons/checkbox.svg", import.meta.url).href;
const CHECK_ON_ICON = new URL("../../img/icons/pixelarticons/checkbox-on.svg", import.meta.url)
  .href;

function accentColor(a: number): string {
  return `rgb(var(--c-accent) / ${a})`;
}
function fgColor(a: number): string {
  return `rgb(var(--c-fg) / ${a})`;
}

// The engine-owned rootCss micro-sheet — the genuinely CSS-only residue
// (::after indicator masks + the safe-zone hover-suppress rule keyed on a
// DOM-owned class toggle carried on the shadow HOST, reachable from inside
// the shadow only via :host()). Everything else below is fluent inline
// styling, matching the toolkit's zero-CSS posture for app code (this is
// sdk/gui's own engine, not app code — the documented rootCss exception).
const MENU_ROOT_CSS = `
.cbm-item.is-current::after {
  content: '';
  display: inline-block;
  width: 0.9em;
  height: 0.9em;
  margin-left: 6px;
  vertical-align: -0.125em;
  background-color: currentColor;
  mask: url(${CHECK_ICON}) center/contain no-repeat;
  -webkit-mask: url(${CHECK_ICON}) center/contain no-repeat;
  opacity: 0.7;
}
.cbm-item.has-radio::after,
.cbm-item.has-check::after {
  content: '';
  margin-left: 0;
  width: 0.9em;
  height: 0.9em;
  background-color: currentColor;
  opacity: 0.7;
}
.cbm-item.has-radio::after {
  mask: url(${RADIO_OFF_ICON}) center/contain no-repeat;
  -webkit-mask: url(${RADIO_OFF_ICON}) center/contain no-repeat;
  opacity: 0.35;
}
.cbm-item.has-radio.is-current::after {
  mask: url(${RADIO_ON_ICON}) center/contain no-repeat;
  -webkit-mask: url(${RADIO_ON_ICON}) center/contain no-repeat;
  opacity: 1;
}
.cbm-item.has-check::after {
  mask: url(${CHECK_OFF_ICON}) center/contain no-repeat;
  -webkit-mask: url(${CHECK_OFF_ICON}) center/contain no-repeat;
  opacity: 0.45;
}
.cbm-item.has-check.is-current::after {
  mask: url(${CHECK_ON_ICON}) center/contain no-repeat;
  -webkit-mask: url(${CHECK_ON_ICON}) center/contain no-repeat;
  opacity: 1;
}
:host(.safe-zone-active) .cbm-item:not(.is-open):not(.is-highlighted):hover {
  background: transparent;
}
.cbm-item.is-highlighted {
  background: rgb(var(--c-accent) / 0.32);
  outline: 1px solid rgb(var(--c-accent) / 0.7);
  outline-offset: -1px;
}
.cbm-item.has-submenu.is-open {
  background: rgb(var(--c-accent) / 0.18);
}
`;

class Glyph extends Box {
  constructor(pxClass: string | null, url?: string) {
    super();
    this.flexNone().w(14).h(14);
    if (pxClass) this.cls("px-icon").cls(pxClass);
    if (url) {
      this.set("background-color", "currentColor");
      this.set("-webkit-mask", `url(${url}) center/contain no-repeat`);
      this.set("mask", `url(${url}) center/contain no-repeat`);
    }
  }
}

function addClassNames(el: HTMLElement, names: string): void {
  for (const n of names.split(/\s+/).filter(Boolean)) el.classList.add(n);
}

/** Animate a menu host from scale(0.94)+fade to its resting state, ending on
 *  an EXPLICIT inline opacity/transform (never removed) — see the call
 *  site's comment for why this can't be `Widget.enter()`. */
function revealMenu(host: HTMLElement, ms: number): void {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    host.style.opacity = "1";
    host.style.transform = "none";
    return;
  }
  host.style.transition = `opacity ${ms}ms ease-out, transform ${ms}ms ease-out`;
  host.style.opacity = "0";
  host.style.transform = "scale(0.94)";
  void host.offsetHeight; // force reflow: commit the "from" state before clearing it
  requestAnimationFrame(() => {
    host.style.opacity = "1";
    host.style.transform = "none";
  });
}

function toBounds(a: ClickInfo | Bounds): Bounds {
  return { left: a.left, top: a.top, right: a.right, bottom: a.bottom };
}

interface LevelCtrl {
  surface: Surface;
  container: Box;
  depth: number;
  parentRowEl?: HTMLElement;
  parentSurfaceEl?: HTMLElement;
  outsideListener?: (ev: Event) => void;
  unregisterKb?: () => void;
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
  ctrl.parentRowEl?.classList.remove("is-open");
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
  className?: string;
  band?: ZBand;
  attachTo?: { parentRow: HTMLElement; parentSurfaceEl: HTMLElement; parentDepth: number };
  depth: number;
  cursor: Point | null;
  root?: RootAnchor;
  onClose?: () => void;
}

function mountLevel(opts: MountOpts): void {
  stack.closeFrom(opts.depth);

  const surface = new Surface();
  surface.band(opts.band ?? "menu");
  addClassNames(surface.el, "cb-context-menu");
  if (opts.className) addClassNames(surface.el, opts.className);
  surface.el.style.transformOrigin = "top left";
  surface.el.style.visibility = "hidden";
  surface.mountToBody();

  const shadow = surface.el.attachShadow({ mode: "open" });
  const container = new Box()
    .flexCol()
    .minW(120)
    .boxBorder()
    .border(accentColor(0.55))
    .bg("var(--bg-window)")
    .shadow(`2px 2px 0 ${accentColor(0.2)}`)
    .font("'VT323', monospace")
    .size(14)
    .padY(2)
    .rootCss(MENU_ROOT_CSS);
  shadow.appendChild(container.el);
  surface.own(() => container.dispose());

  const ctrl: LevelCtrl = {
    surface,
    container,
    depth: opts.depth,
    parentRowEl: opts.attachTo?.parentRow,
    parentSurfaceEl: opts.attachTo?.parentSurfaceEl,
  };
  stack.push({
    depth: opts.depth,
    teardown: () => teardownLevel(ctrl),
    onClose: opts.onClose,
    data: surface.el,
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
      if (!surface.el.isConnected) return; // torn down while sheets/items resolved
      shadow.adoptedStyleSheets = sheets;
      layoutLevel(ctrl, opts, kbItems);
    });
}

function layoutLevel(ctrl: LevelCtrl, opts: MountOpts, kbItems: KbRow[]): void {
  const host = ctrl.surface.el;
  const vp: Viewport = { width: window.innerWidth, height: window.innerHeight };
  // offsetWidth/Height are layout-based (transform-free) — the menu starts
  // at scale(0.94) so getBoundingClientRect would report the pre-animation
  // size and clamp against the wrong edge.
  const menuW = host.offsetWidth;
  const menuH = host.offsetHeight;

  if (opts.attachTo) {
    const parentRect = opts.attachTo.parentSurfaceEl.getBoundingClientRect();
    const rowRect = opts.attachTo.parentRow.getBoundingClientRect();
    const { left, top, side } = placeFlyoutMenu(parentRect, rowRect, menuW, menuH, vp);
    host.style.left = `${left}px`;
    host.style.top = `${top}px`;
    opts.attachTo.parentRow.classList.add("is-open");
    if (opts.cursor) {
      safeZone.begin({
        rect: host.getBoundingClientRect(),
        cursorX: opts.cursor.x,
        cursorY: opts.cursor.y,
        side,
        onActive: (active) =>
          opts.attachTo!.parentSurfaceEl.classList.toggle("safe-zone-active", active),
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
    host.style.left = `${left}px`;
    host.style.top = `${top}px`;
    if (maxHeight != null) {
      host.style.maxHeight = `${maxHeight}px`;
      host.style.overflowY = "auto";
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
    host.style.left = `${left}px`;
    host.style.top = `${top}px`;
    if (opts.root.matchWidth) host.style.minWidth = `${bounds.right - bounds.left}px`;
  }

  // Final clamp — pulls the box back to at least EDGE_MARGIN from every
  // viewport edge (re-reads post-clamp size since max-height may have
  // shrunk it).
  {
    const finalW = host.offsetWidth;
    const finalH = host.offsetHeight;
    const curLeft = parseFloat(host.style.left || "0");
    const curTop = parseFloat(host.style.top || "0");
    const { left, top } = clampToViewport(curLeft, curTop, finalW, finalH, vp);
    host.style.left = `${left}px`;
    host.style.top = `${top}px`;
  }

  host.style.visibility = "";
  // Match js/menu.js's open feel: scale(0.94)+fade → resting, ~100ms. NOT
  // Widget.enter() — that helper reveals the resting state by REMOVING the
  // transient inline "from" properties (relying on the element's base style
  // for the rest value), which is correct for a fresh Popover host but wrong
  // here: this host also carries the `cb-context-menu` class for the
  // hit-test contract (see the header comment), and css/cb-menu.css — still
  // globally loaded until PR3 deletes it — declares that class at
  // `opacity: 0` (un-important) with `opacity: 1` gated behind an `.open`
  // class this engine never adds. Removing the inline opacity would fall
  // through to that legacy default and the menu would render invisible.
  // Ending on an EXPLICIT inline "1"/"none" (never removed) always beats an
  // un-important external rule regardless of class state.
  revealMenu(host, 100);

  ctrl.unregisterKb = wireMenuKeyboard(host, kbItems, () => stack.closeFrom(ctrl.depth), {
    onLeft: ctrl.depth > 0 ? () => stack.closeFrom(ctrl.depth) : undefined,
  });

  // One outside-click listener per stack — registered on the root, next
  // tick (so the click that opened the menu can't immediately close it).
  if (ctrl.depth === 0) {
    setTimeout(() => {
      const onOutside = (ev: Event) => {
        const path = (ev as PointerEvent).composedPath?.() ?? [];
        for (const entry of stack.all()) {
          if (entry.data && path.includes(entry.data)) return;
        }
        closeAllMenus();
      };
      ctrl.outsideListener = onOutside;
      document.addEventListener("pointerdown", onOutside, true);
    }, 0);
  }
}

function openChildren(
  it: MenuItem,
  ctrl: LevelCtrl,
  cursor: Point | null,
  className?: string,
): void {
  const itemsRaw = it.items!;
  void resolveItems(itemsRaw).then((items) => {
    // Re-check: this level might have been torn down while items resolved.
    if (!ctrl.surface.el.isConnected) return;
    mountLevel({
      items,
      className,
      attachTo: {
        parentRow: (it as unknown as { _rowEl: HTMLElement })._rowEl,
        parentSurfaceEl: ctrl.surface.el,
        parentDepth: ctrl.depth,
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

  const row = new Box()
    .cls("cbm-item")
    .flexRow()
    .gap(8)
    .padX(10)
    .padY(6)
    .cursor(it.disabled ? "default" : "pointer")
    .color(it.disabled ? fgColor(0.35) : fgColor(0.85));
  const hasSub = !!it.items;
  if (hasSub) row.cls("has-submenu");
  if (it.indicator === "radio") row.cls("has-radio");
  if (it.indicator === "check") row.cls("has-check");
  if (it.current) {
    row.cls("is-current");
    if (!it.indicator) row.bg(accentColor(0.18));
  }
  if (it.radioGroup) row.el.dataset.radioGroup = it.radioGroup;
  if (it.disabled) row.noPointer();
  // Plain hover wash — matches cb-menu.css's `:hover { background: accent(.1) }`.
  // Indicator rows (has-radio/has-check) skip it: the ORIGINAL rule ordering
  // puts their `background: transparent` reset AFTER the hover rule at equal
  // specificity, so they never show the wash (the ::after glyph alone
  // conveys interaction there). `.is-current`'s own inline tint always wins
  // regardless (inline beats any class), matching the original too.
  if (!it.disabled && !it.indicator) row.hover((s) => s.bg(accentColor(0.1)));
  // Stash the row element ON the item so a lazily-resolved submenu (built
  // asynchronously, after the row already exists) can still attach to it.
  (it as unknown as { _rowEl: HTMLElement })._rowEl = row.el;

  if (it.icon) row.child(new Glyph(it.icon));
  else if (it.swatch) {
    const chip = new Box().flexNone().w(14).h(14).mR(6);
    chip.el.style.background = it.swatch;
    chip.el.style.border = "1px solid rgb(0 0 0 / 0.25)";
    row.child(chip);
  }
  const label = new Span(it.label ?? "").grow();
  if (it.labelStyle) label.el.setAttribute("style", it.labelStyle);
  row.child(label);
  if (it.trailingIcon) {
    row.cls("has-trailing");
    row.child(new Glyph(it.trailingIcon).opacity(0.55));
  }
  if (hasSub) row.child(new Span("▸").opacity(0.7).size("0.9em"));

  if (it.disabled) return { el: row, kb: null };

  let activate: (() => void) | null = null;

  if (hasSub) {
    row.on("pointerenter", (e) => {
      if (performance.now() - openedAt < HOVER_OPEN_DELAY_MS) return;
      const pe = e as PointerEvent;
      safeZone.open(pe.clientX, pe.clientY, () =>
        openChildren(it, ctrl, { x: pe.clientX, y: pe.clientY }),
      );
    });
    row.on("pointerleave", () => safeZone.cancelPending());
    row.on("pointerdown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      safeZone.cancelPending();
      const pe = e as PointerEvent;
      openChildren(it, ctrl, { x: pe.clientX, y: pe.clientY });
    });
  } else {
    row.on("pointerenter", (e) => {
      const pe = e as PointerEvent;
      safeZone.open(pe.clientX, pe.clientY, () => stack.closeFrom(ctrl.depth + 1));
    });
    row.on("pointerleave", () => safeZone.cancelPending());
    activate = () => {
      try {
        if (it.action) it.action();
        else it.run?.();
      } catch (err) {
        console.error("[menu] action threw:", err);
      }
      if (!it.keepOpen) return;
      if (it.radioGroup) {
        const siblings = ctrl.container.el.querySelectorAll(
          `[data-radio-group="${it.radioGroup}"]`,
        );
        for (const el of siblings) el.classList.toggle("is-current", el === row.el);
      }
    };
    const doActivate = activate;
    row.on("pointerdown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!it.keepOpen) closeAllMenus();
      doActivate();
    });
  }

  const kb: KbRow = {
    el: row.el,
    label: it.label,
    activate: hasSub
      ? () => {
          openChildren(it, ctrl, null);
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
    expand: hasSub ? () => openChildren(it, ctrl, null) : undefined,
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
      className: opts.className,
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
