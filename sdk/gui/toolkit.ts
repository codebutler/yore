// toolkit.ts — a GPUI-style typed fluent widget toolkit that builds real DOM.
//
// There is ZERO CSS — in the toolkit, apps, or a stylesheet. Styling is typed
// fluent methods (`.bg(accent(.12))`, `.padX(12)`, `.rounded()`), GPUI-style.
// Static props resolve to inline `el.style`. Pseudo-states (hover / press /
// focus / selected) are style REFINEMENTS composed in JS — GPUI's model: a
// widget keeps a base style plus overlay layers and re-merges them inline on
// the matching pointer/focus state (see the layer machinery on Widget below).
// Reactivity is the TC39-shaped signal seam (reactive.ts), re-exported so apps
// import only the toolkit. Model: Solid-style fine-grained + retained tree.
//
// The toolkit talks to the DOM directly — widgets own their element. The single
// seam to the host window is `WindowChrome` (mount root + title + key routing),
// which the app fills from its yore-window; the toolkit never imports app chrome.

import {
  signal,
  computed,
  effect,
  root,
  onCleanup,
  mapArray,
  untrack,
  type ReadSignal,
  type Signal,
} from "./reactive.ts";
import {
  Virtualizer,
  elementScroll,
  observeElementRect,
  observeElementOffset,
} from "../../vendor/tanstack-virtual/tanstack-virtual.mjs";
import { TableGridModel, type TableGridModelHeader } from "./table-grid-model.ts";
import type { MenuItem } from "./menu.ts";
// The icon-tile grid substrate (marquee/deselect + the shared
// .yore-tile-rename micro-sheet) — plain JS, statically importable
// here because toolkit.ts itself is only ever reached via a dynamic import
// from a post-boot call site (see icon-tile.js's own header + CLAUDE.md's
// TypeScript section). IconGrid below wraps it for a real grid CONTAINER;
// the free-positioned desktop keeps calling these directly (see IconGrid's
// class doc for why).
import {
  arrowKeyTileNav,
  wireMarquee,
  wireTileBehaviors,
  iconTileSheet,
} from "../../js/icon-tile.ts";
// Type-only — erased at runtime, so CodeMirror is NOT pulled into the shared
// toolkit bundle. CodeEditor loads js/code-editor.js via dynamic import() at
// mount time (see #mount), so apps that never use an editor pay nothing.
import type { createCodeEditor } from "../../js/code-editor.ts";
import {
  styleRule,
  styleKeyframes,
  transitionValue,
  type StyleMap as RuleStyleMap,
  type StyleValue,
  type Keyframes,
} from "./style-rule.ts";
import { snapWithElastic } from "./drag-math.ts";
import { type ReorderableOpts } from "./drag-reorder.ts";
import {
  keySampleFrom,
  onElementPointerStream,
  pointerSampleFrom,
  type DelegatedDragEvent,
  type DelegatedEvent,
  type DelegatedTarget,
  type DragData,
  type DragMechanics,
  type KeySample,
  type PointerSample,
  type PointerStreamOpts,
  type Rect,
} from "../platform/dom.ts";
// #627 Phase 5 stage 1: Input/TextArea's text-editing internals (value,
// selection, keys, composition) ride the platform's TextField primitive —
// typed value samples instead of `as KeyboardEvent` casts in widget code.
import { attachTextField, type TextField } from "../platform/text-input.ts";
import { DomRetainedRenderer } from "../platform/renderer/dom-renderer.ts";
import { type RetainedNode } from "./retained.ts";

export { signal, computed, effect, untrack } from "./reactive.ts";
export type { Signal, ReadSignal } from "./reactive.ts";
export type { PointerSample, PointerStreamOpts } from "../platform/dom.ts";
export { applyReorder } from "./drag-reorder.ts";
export type { ReorderableOpts } from "./drag-reorder.ts";

type Dispose = () => void;

// Same "wait for a real root, then adopt, retry" shape as adoptMicroSheet
// above, but for IconGrid's marquee/rename micro-sheet specifically — it
// adopts icon-tile.js's OWN singleton CSSStyleSheet (iconTileSheet()), not a
// second parse of the same CSS text, so a shadow root that hosts BOTH an
// IconGrid and a hand-rolled icon-tile.js consumer (there are none today,
// but the desktop's `adoptIconTileStyles()` targets `document` the same
// way) never ends up with two equivalent sheets adopted side by side.
function adoptIconTileMicroSheet(el: Element): boolean {
  const root = el.getRootNode();
  if (!(root instanceof ShadowRoot) && root !== document) return false;
  const sheet = iconTileSheet();
  const target = root instanceof ShadowRoot ? root : document;
  if (!target.adoptedStyleSheets.includes(sheet)) {
    target.adoptedStyleSheets = [...target.adoptedStyleSheets, sheet];
  }
  return true;
}

// ── animation — CSS-backed where CSS is the right tool (Widget.transition/
// enter/exit/play), imperative (WAAPI/rAF) only for genuinely imperative
// motion (animate/rafTween below). Central prefers-reduced-motion gate: this
// module's half is the JS one — it short-circuits enter/exit/play/animate/
// rafTween straight to their end state; the CSS half (any compiled
// styleRule/keyframes class, incl. Widget.transition()'s own output and
// Throbber's hover/loading spin) is neutralized by the one `[class*="yore-"]`
// override style-rule.ts's `styleSheet()` inserts once, unlayered — see its
// comment for why a single rule covers every compiled class app-wide.
let reducedMotionQuery: MediaQueryList | null = null;
export function prefersReducedMotion(): boolean {
  reducedMotionQuery ??= matchMedia("(prefers-reduced-motion: reduce)");
  return reducedMotionQuery.matches;
}

// Host-provided tooltip wiring. The toolkit can't import the host's tooltip
// module without coupling sdk/gui to the js/ tree, so the host registers one
// at boot (gui-app.ts) and `Widget.tooltip(text)` routes through it.
let tooltipProvider: ((el: HTMLElement, text: string) => void) | null = null;
export function setTooltipProvider(fn: (el: HTMLElement, text: string) => void): void {
  tooltipProvider = fn;
}

// Host-provided glyph painter (js/icon-glyph.js paintGlyph) — same seam shape
// as tooltips. `spec` is whatever the host's glyph vocabulary accepts (a px-
// class string, an app glyph spec from glyphForApp, …); the app treats it as
// opaque data.
let glyphProvider: ((el: HTMLElement, spec: unknown) => void) | null = null;
export function setGlyphProvider(fn: (el: HTMLElement, spec: unknown) => void): void {
  glyphProvider = fn;
}

// Typed token colors → CSS values. Theme-driven, so dark mode flips for free.
export const accent = (a = 1): string => `rgb(var(--c-accent) / ${a})`;
export const fg = (a = 1): string => `rgb(var(--c-fg) / ${a})`;
export const warn = (a = 1): string => `rgb(var(--c-warn) / ${a})`;
export const success = (a = 1): string => `rgb(var(--c-success) / ${a})`;
export const danger = (a = 1): string => `rgb(var(--c-danger) / ${a})`;
export const share = (a = 1): string => `rgb(var(--c-share) / ${a})`;
export const bgButton = (): string => "var(--bg-button)";
export const bgInput = (): string => "var(--bg-input)";
export const bgWindow = (): string => "var(--bg-window)";

// The canonical monospace code stack — for code blocks, log/console output,
// and other content that wants a fixed-width face distinct from the default
// UI font. Callers use `.font(monoFont())` rather than hand-rolling the stack
// per app (the same drift risk as a hex color).
export const monoFont = (): string => '"Geist Mono", monospace';

// Reactive dark-mode flag — for CANVAS paint closures, which need concrete
// colors (a ctx fillStyle can't resolve `var(--c-fg)`). Style properties
// should keep using the token helpers above; reach for this only when
// painting pixels. Reading it inside `.paint(fn)` re-paints on theme flip.
// The matchMedia wiring lives here because toolkit.ts IS the DOM boundary —
// apps can't touch matchMedia under the no-DOM gate.
let darkSignal: Signal<boolean> | null = null;
export function prefersDark(): boolean {
  if (!darkSignal) {
    const mq = globalThis.matchMedia?.("(prefers-color-scheme: dark)");
    darkSignal = signal(mq?.matches ?? false);
    mq?.addEventListener("change", (e) => darkSignal?.set(e.matches));
  }
  return darkSignal.get();
}

export interface KeyInfo {
  readonly key: string;
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
  /** True when a text-entry control has focus — so list/grid keyboard nav can
   *  step aside while the user is typing (the host computes this; apps can't
   *  read the DOM's activeElement). */
  readonly inText: boolean;
}

// What a click handler receives — GPUI's ClickEvent analog. Carries the pointer
// position and the clicked element's viewport bounds, so an app can anchor a
// popup (menu/dialog) from the event instead of holding an element reference.
export interface ClickInfo {
  readonly x: number;
  readonly y: number;
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  /** Prevent a containing widget from also treating this activation as its own. */
  consume(): void;
}

/** A pointer press projected into values before it leaves the widget owner. */
export interface PressInfo extends ClickInfo {
  readonly button: number;
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
  preventDefault(): void;
}

/** Pointer position reported while entering or leaving a widget. */
export interface HoverInfo {
  readonly x: number;
  readonly y: number;
}

// What a `Widget.draggable` callback receives — GPUI's drag-event analog,
// same "data not the DOM event" contract as ClickInfo above. `dx`/`dy` are
// the delta from the gesture's start point (post-snap/elastic when `snap` is
// set); `x`/`y` are the pointer's current viewport position.
export interface DragInfo {
  readonly dx: number;
  readonly dy: number;
  readonly x: number;
  readonly y: number;
  readonly shift: boolean;
  readonly alt: boolean;
  readonly pointerType: "mouse" | "touch" | "pen";
}

export interface DraggableOpts {
  /** Called on every pointermove while the drag is in flight. */
  onMove(i: DragInfo): void;
  /** Called once, at pointerdown (before the first onMove). */
  onStart?(i: DragInfo): void;
  /** Called once, at pointerup/pointercancel. */
  onEnd?(i: DragInfo): void;
  /** Drag starts only when the pointerdown lands on this widget (e.g. a
   *  titlebar child of a window widget) rather than the widget `draggable`
   *  was called on. Defaults to the widget itself. */
  handle?: Widget;
  /** A `composedPath()` skip-list selector — a pointerdown whose path
   *  contains a matching element does not start a drag (e.g.
   *  `"input,textarea,button,[data-no-drag]"`). */
  ignore?: string;
  /** Restrict the reported delta to one axis; the other is always 0.
   *  Default `"both"`. */
  axis?: "x" | "y" | "both";
  /** Grid cell size (px) — when set (or when a getter returns a positive
   *  number), `dx`/`dy` are run through the snap-to-cell + quadratic
   *  sub-cell elastic (`sdk/gui/drag-math.ts`) instead of reporting the
   *  raw pointer delta. A zero/undefined result disables snap. Re-read on
   *  every move so a live preference toggle (Appearance → Snap windows to
   *  grid) takes effect on the next gesture without rewiring. */
  snap?: number | (() => number | undefined);
  /** Cursor applied to the drag surface for the duration of the drag (e.g.
   *  `var(--cursor-grabbing)`), restored to whatever it was on release. */
  cursor?: string;
}

// The seam between the toolkit and the host window. The app builds one from its
// yore-window: `root` is where the widget tree mounts (a shadow-root element),
// `setTitle` retitles the window, `onKey` registers a window-level key handler.
export interface WindowChrome {
  readonly root: Widget;
  /** @internal Mount one semantic retained application root into this chrome.
   *  The target and renderer attachment remain private to the toolkit. */
  mountRetained(root: RetainedNode): Dispose;
  setTitle(title: string): void;
  onKey(handler: (e: KeyInfo) => boolean | void): void;
  /** Bring the window to front (the host's activateWindow) — call from
   *  interactions that should also claim focus, e.g. clicking app content. */
  activate(): void;
  /** Reactive window visibility — false while minimized/hidden/closed. Read
   *  it in an effect to pause tickers/animations without touching the DOM
   *  (the host watches the yore-window's classes; clock's 1s tick is the
   *  reference user). */
  readonly visible: ReadSignal<boolean>;
  /** Opaque host window token for sheeting dialogs (yore-window). */
  readonly host?: unknown;
}

// No stylesheet. Pseudo-states (hover / press / focus / selected) are style
// REFINEMENTS composed in JS — GPUI's model — not CSS rules. A widget keeps a
// base style plus optional overlay layers; on the matching pointer/focus state
// it re-merges base → groupHover → hover → press → selected → focus and writes
// the result inline. This is why the toolkit ships zero global CSS.
type StyleMap = Record<string, string>;

// What a pseudo-state callback (.hover/.active/.selected/.focusStyle/.groupHover)
// receives — GPUI's `|style| style.bg(...)`: the visual setters ONLY, so a
// refinement can't accidentally add a child, wire a handler, or nest a state.
// Chaining stays within the refinement (each setter returns a StyleRefinement).
type StyleKey =
  | "bg"
  | "color"
  | "border"
  | "borderTop"
  | "borderBottom"
  | "borderLeft"
  | "borderRight"
  | "rounded"
  | "shadow"
  | "textShadow"
  | "opacity"
  | "weight"
  | "size"
  | "outline"
  | "outlineOffset"
  | "p"
  | "padX"
  | "padY"
  | "w"
  | "h"
  | "cursor"
  | "align"
  | "font"
  | "italic"
  | "strike"
  | "underline"
  | "nowrap"
  | "wrapAnywhere"
  | "lineHeight"
  | "translate";
export type StyleRefinement = {
  [K in StyleKey]: (...args: Parameters<Widget[K]>) => StyleRefinement;
};

// The DOM class stamped on a `.group()` container — deliberately literal
// "group" (not a `yore-`-prefixed name): style-rule.ts's LAYER_MARKERS table
// routes a nested key into the "groupHover" @layer only when its selector
// text contains the literal substring ".group:hover", so the ancestor
// marker class and this constant must match exactly.
const GROUP_CLASS = "group";

/** True for the "there is no border here" keywords a caller may hand the
 *  border family in place of a color. Composing one of these into the
 *  shorthand (`border: 1px solid none`) yields an INVALID declaration that
 *  the browser drops on the floor, silently leaving the previous border in
 *  place — so the border methods detect them and emit `none` instead. */
function isNoBorderValue(v: string): boolean {
  const t = v.trim();
  return t === "" || t === "none" || t === "0";
}

const ITEM_SEL = "[draggable][data-id]";
const REORDER_DRAG_VISUAL = Symbol("reorderDragVisual");
const REORDER_DROP_VISUAL = Symbol("reorderDropVisual");
const widgetByElement = new WeakMap<Element, Widget>();
let mimeSeq = 0;

function cssAttrEscape(value: string): string {
  return value.replace(/["\\]/g, "\\$&");
}

function measureElement(element: HTMLElement): Rect {
  const rect = element.getBoundingClientRect();
  return {
    left: rect.left,
    top: rect.top,
    right: rect.right,
    bottom: rect.bottom,
    width: rect.width,
    height: rect.height,
  };
}

function observeElementSize(
  element: HTMLElement,
  fn: (width: number, height: number) => void,
): Dispose {
  const observer = new ResizeObserver(() => fn(element.clientWidth, element.clientHeight));
  observer.observe(element);
  return () => observer.disconnect();
}

function inputElement(element: HTMLElement): HTMLInputElement {
  if (!(element instanceof HTMLInputElement)) {
    throw new Error("Widget root is not an input");
  }
  return element;
}

function textAreaElement(element: HTMLElement): HTMLTextAreaElement {
  if (!(element instanceof HTMLTextAreaElement)) {
    throw new Error("Widget root is not a textarea");
  }
  return element;
}

function listen(element: HTMLElement, event: string, handler: (event: Event) => void): Dispose {
  element.addEventListener(event, handler);
  return () => element.removeEventListener(event, handler);
}

function delegatedTarget(path: readonly EventTarget[]): DelegatedTarget {
  return {
    closest: (selector) =>
      path.some((target) => target instanceof Element && target.matches(selector)),
    dataOf: (selector, key) => {
      const match = path.find((target) => target instanceof Element && target.matches(selector));
      return match instanceof HTMLElement ? (match.dataset[key] ?? null) : null;
    },
  };
}

function listenDelegated(
  element: HTMLElement,
  event: string,
  handler: (target: DelegatedTarget, event: DelegatedEvent) => void,
  opts?: { capture?: boolean },
): Dispose {
  const listener = (nativeEvent: Event) => {
    const mouse = nativeEvent as MouseEvent;
    handler(delegatedTarget(nativeEvent.composedPath()), {
      x: mouse.clientX,
      y: mouse.clientY,
      shift: mouse.shiftKey,
      alt: mouse.altKey,
      preventDefault: () => nativeEvent.preventDefault(),
      stopPropagation: () => nativeEvent.stopPropagation(),
    });
  };
  const capture = !!opts?.capture;
  element.addEventListener(event, listener, capture);
  return () => element.removeEventListener(event, listener, capture);
}

function listenDragDelegated(
  element: HTMLElement,
  event: string,
  handler: (target: DelegatedTarget, event: DelegatedDragEvent) => void,
): Dispose {
  const listener = (nativeEvent: Event) => {
    const drag = nativeEvent as DragEvent;
    const transfer = drag.dataTransfer;
    const data: DragData = {
      getData: (mime) => transfer?.getData(mime) ?? "",
      setData: (mime, value) => transfer?.setData(mime, value),
      setDropEffect: (effect) => {
        if (transfer) transfer.dropEffect = effect;
      },
      setEffectAllowed: (effect) => {
        if (transfer) transfer.effectAllowed = effect as DataTransfer["effectAllowed"];
      },
      hasType: (mime) => !!transfer && transfer.types.includes(mime),
      raw: () => transfer,
    };
    handler(delegatedTarget(drag.composedPath()), {
      x: drag.clientX,
      y: drag.clientY,
      shift: drag.shiftKey,
      alt: drag.altKey,
      preventDefault: () => drag.preventDefault(),
      stopPropagation: () => drag.stopPropagation(),
      data,
      relatedInside: () => element.contains(drag.relatedTarget as Node | null),
    });
  };
  element.addEventListener(event, listener);
  return () => element.removeEventListener(event, listener);
}

function listenKeys(element: HTMLElement, fn: (key: KeySample) => void): Dispose {
  const down = (event: Event) => fn(keySampleFrom(event as KeyboardEvent, "down"));
  const up = (event: Event) => fn(keySampleFrom(event as KeyboardEvent, "up"));
  element.addEventListener("keydown", down);
  element.addEventListener("keyup", up);
  return () => {
    element.removeEventListener("keydown", down);
    element.removeEventListener("keyup", up);
  };
}

function dragElement(element: HTMLElement, opts: DragMechanics): Dispose {
  const stream: EventTarget = opts.scope === "window" ? window : element;
  let active: { pointerId: number; cursor: string } | null = null;
  const sample = (event: PointerEvent): PointerSample => pointerSampleFrom(event);
  const onMove = (nativeEvent: Event) => {
    const event = nativeEvent as PointerEvent;
    if (!active || event.pointerId !== active.pointerId) return;
    opts.onMove(sample(event));
  };
  const detach = () => {
    stream.removeEventListener("pointermove", onMove);
    stream.removeEventListener("pointerup", onEnd);
    stream.removeEventListener("pointercancel", onEnd);
  };
  const onEnd = (nativeEvent: Event) => {
    const event = nativeEvent as PointerEvent;
    if (!active || event.pointerId !== active.pointerId) return;
    if (stream === element && element.hasPointerCapture(event.pointerId)) {
      element.releasePointerCapture(event.pointerId);
    }
    if (opts.cursor) element.style.cursor = active.cursor;
    active = null;
    detach();
    opts.onEnd?.(sample(event));
  };
  const onStart = (nativeEvent: Event) => {
    const event = nativeEvent as PointerEvent;
    if (event.button !== 0 || active) return;
    if (
      opts.ignoreSelector &&
      event
        .composedPath()
        .some((target) => target instanceof Element && target.matches(opts.ignoreSelector!))
    ) {
      return;
    }
    event.preventDefault();
    const cursor = element.style.cursor;
    if (opts.cursor) element.style.cursor = opts.cursor;
    if (stream === element) element.setPointerCapture(event.pointerId);
    active = { pointerId: event.pointerId, cursor };
    stream.addEventListener("pointermove", onMove);
    stream.addEventListener("pointerup", onEnd);
    stream.addEventListener("pointercancel", onEnd);
    opts.onStart?.(sample(event));
  };
  element.addEventListener("pointerdown", onStart);
  return () => {
    element.removeEventListener("pointerdown", onStart);
    detach();
  };
}

function clearDropIndicators(host: HTMLElement): void {
  for (const el of host.querySelectorAll(ITEM_SEL)) {
    widgetByElement.get(el)?.[REORDER_DROP_VISUAL](null);
  }
}

function itemEl(host: HTMLElement, id: string): HTMLElement | null {
  const item = host.querySelector(`${ITEM_SEL}[data-id="${cssAttrEscape(id)}"]`);
  return item instanceof HTMLElement ? item : null;
}

function itemWidget(host: HTMLElement, id: string): Widget | null {
  const el = itemEl(host, id);
  return el ? (widgetByElement.get(el) ?? null) : null;
}

function wireReorderable(host: HTMLElement, opts: ReorderableOpts): () => void {
  const axis = opts.axis ?? "x";
  const mime = opts.mime ?? `application/x-yore-reorder-${++mimeSeq}`;
  let dragId: string | null = null;
  let pending: { id: string | null; after: boolean } | null = null;

  function localDragId(): string | null {
    if (dragId && itemEl(host, dragId)) return dragId;
    dragId = null;
    return null;
  }

  function lastItemId(): string | null {
    const items = host.querySelectorAll<HTMLElement>(ITEM_SEL);
    return items.length ? (items[items.length - 1].dataset.id ?? null) : null;
  }

  function markDrop(id: string | null, after: boolean): void {
    clearDropIndicators(host);
    pending = { id, after };
    const el = id ? itemEl(host, id) : null;
    if (!el) return;
    widgetByElement.get(el)?.[REORDER_DROP_VISUAL]({ axis, after });
  }

  const disposers = [
    listenDragDelegated(host, "dragstart", (t, e) => {
      if (t.closest("[data-no-drag]")) {
        e.preventDefault();
        return;
      }
      const id = t.dataOf(ITEM_SEL, "id");
      if (id == null) return;
      dragId = id;
      e.data.setEffectAllowed("move");
      e.data.setData(mime, id);
      itemWidget(host, id)?.[REORDER_DRAG_VISUAL](true);
    }),
    listenDragDelegated(host, "dragend", () => {
      if (dragId) itemWidget(host, dragId)?.[REORDER_DRAG_VISUAL](false);
      dragId = null;
      pending = null;
      clearDropIndicators(host);
    }),
    listenDragDelegated(host, "dragover", (t, e) => {
      if (!e.data.hasType(mime)) return;
      const foreign = localDragId() === null;
      if (foreign && !opts.onAdopt) return;
      const id = t.dataOf(ITEM_SEL, "id");
      if (id == null) {
        if (!foreign) return;
        e.preventDefault();
        e.data.setDropEffect("move");
        markDrop(lastItemId(), true);
        return;
      }
      const el = itemEl(host, id);
      if (!el) return;
      e.preventDefault();
      e.data.setDropEffect("move");
      const rect = measureElement(el);
      const after =
        axis === "y" ? e.y - rect.top > rect.height / 2 : e.x - rect.left > rect.width / 2;
      markDrop(id, after);
    }),
    listenDragDelegated(host, "dragleave", (_t, e) => {
      if (!e.relatedInside()) {
        clearDropIndicators(host);
        pending = null;
      }
    }),
    listenDragDelegated(host, "drop", (t, e) => {
      if (!e.data.hasType(mime)) return;
      const local = localDragId();
      const foreign = local === null;
      if (foreign && !opts.onAdopt) return;
      e.preventDefault();
      e.stopPropagation();
      const drop = pending ?? { id: t.dataOf(ITEM_SEL, "id"), after: false };
      const srcId = e.data.getData(mime) || local;
      clearDropIndicators(host);
      if (dragId) itemWidget(host, dragId)?.[REORDER_DRAG_VISUAL](false);
      dragId = null;
      pending = null;
      if (!srcId) return;
      if (foreign) {
        opts.onAdopt?.(srcId, drop.id, drop.after);
        return;
      }
      if (!drop.id || srcId === drop.id) return;
      opts.onReorder(srcId, drop.id, drop.after);
    }),
  ];

  return () => {
    for (const d of disposers) d();
  };
}

export class Widget {
  protected readonly node: HTMLElement;
  /** @deprecated Migrate the caller to a named Widget operation. This method
   *  exists only to make the remaining native-DOM debt explicit and
   *  mechanically countable while the public `el` property is removed. */
  get __deprecated_el(): HTMLElement {
    return this.node;
  }
  protected disposers: Dispose[] = [];

  // Style layers — same shape/capture mechanism as before (a flat prop→value
  // bag per pseudo-state, populated by `.hover(s => s.bg(...))` etc.), but
  // COMPILED to real CSS via styleRule() instead of JS-recomposed inline on
  // every pointer/focus event. `_base` still applies directly as inline
  // style for the common case (no state layer touches that property); a
  // property that's ALSO painted by a state layer is promoted to a
  // `--yore-v-<prop>` custom property (see `promoteStateful`/`set`) so the
  // compiled class's base bucket can read it via `var()` while still letting
  // a later plain `.bg(...)`/`.bindStyle(...)` update it with no class churn.
  private _base: StyleMap = {};
  private _hover?: StyleMap;
  private _press?: StyleMap;
  private _selected?: StyleMap;
  private _focus?: StyleMap;
  private _focusVisible = false; // focusStyle({visible:true}) → &:focus-visible, else &:focus
  private _focusWithin?: StyleMap;
  private _groupHover?: StyleMap;
  private _target: StyleMap | null = null;
  private _statefulProps = new Set<string>();
  private _stateClass: string | null = null;
  // Widget.transition()'s compiled class — deliberately its OWN styleRule()
  // call rather than folded into `_base`/recomputeStateClass: it's a plain
  // (non-pseudo-state) declaration with no @layer routing need, and keeping
  // it a separate class means a later inline `el.style.transition = "none"`
  // (mid-drag suppression) still wins — inline beats ANY class, layered or
  // not — without this class needing to know about that at all.
  private _transitionClass: string | null = null;
  private _reorderDragClass: string | null = null;
  private _reorderDropClass: string | null = null;

  protected constructor(tag: string) {
    this.node = document.createElement(tag);
    widgetByElement.set(this.node, this);
  }

  [REORDER_DRAG_VISUAL](active: boolean): void {
    if (this._reorderDragClass) {
      this.node.classList.remove(this._reorderDragClass);
      this._reorderDragClass = null;
    }
    if (!active) return;
    this._reorderDragClass = styleRule({ opacity: "0.4" });
    this.node.classList.add(this._reorderDragClass);
  }

  [REORDER_DROP_VISUAL](visual: { axis: "x" | "y"; after: boolean } | null): void {
    if (this._reorderDropClass) {
      this.node.classList.remove(this._reorderDropClass);
      this._reorderDropClass = null;
    }
    if (!visual) return;
    this._reorderDropClass = styleRule({
      boxShadow:
        visual.axis === "y"
          ? `inset 0 ${visual.after ? -2 : 2}px 0 0 ${accent(0.95)}`
          : `inset ${visual.after ? -2 : 2}px 0 0 0 ${accent(0.95)}`,
    });
    this.node.classList.add(this._reorderDropClass);
  }

  // Run `fn`'s style setters against an overlay layer instead of the base.
  // `fn` sees a StyleRefinement (setters only) — same object, narrowed type.
  // Layer values captured this way are always STATIC (call-time literals —
  // no signal-bound value has ever been passed to a .hover()/.active()/…
  // refinement anywhere in this codebase; inventoried at the time this
  // routed onto CSS, PR "re-back widget states onto CSS"), so they compile
  // straight into the rule text. Only the widget's OWN resting/base value
  // for a property a state layer also paints needs the var() indirection
  // (`promoteStateful`) — that's the genuinely dynamic (bindStyle-able) half.
  private capture(layer: StyleMap, fn: (s: StyleRefinement) => void): void {
    const prev = this._target;
    this._target = layer;
    fn(this as unknown as StyleRefinement);
    this._target = prev;
    if (!prev) this.recomputeStateClass();
  }
  // The first time a property gets a state-layer entry, its resting value
  // (if any was already set on `_base`) moves off plain inline and onto a
  // `--yore-v-<prop>` custom property instead — inline beats ANY class rule
  // (layered or not), so leaving it plain would permanently mask the
  // compiled hover/press/selected/… rule for that property.
  private promoteStateful(prop: string): void {
    if (this._statefulProps.has(prop)) return;
    this._statefulProps.add(prop);
    if (prop in this._base) {
      this.node.style.removeProperty(prop);
      this.node.style.setProperty(`--yore-v-${prop}`, this._base[prop]);
    }
  }
  // Rebuild (or drop) this widget's compiled pseudo-state class from the
  // current layer contents. Cheap no-op for the overwhelming common case (no
  // state layer at all) — bails before touching styleRule. Idempotent by
  // content (styleRule dedups), so re-running this on every layer edit
  // during construction is safe, just occasionally redundant.
  private recomputeStateClass(): void {
    if (
      !this._groupHover &&
      !this._hover &&
      !this._press &&
      !this._selected &&
      !this._focusWithin &&
      !this._focus
    ) {
      return;
    }
    const styleObj: RuleStyleMap = {};
    // Base bucket: the var() indirection for every property a state layer
    // also paints, so the resting value participates in the SAME cascade
    // layer as the overrides (base < groupHover < ... < focus) rather than
    // permanently winning via inline-style precedence.
    for (const prop of this._statefulProps) styleObj[prop] = `var(--yore-v-${prop})`;
    // Disabled controls get no hover/press feedback — matches the pre-CSS
    // JS behavior, which gated pointerenter/pointerdown on
    // `!this.el.matches(":disabled")` (the identical check CSS `:disabled`
    // performs, so this reproduces it exactly, not just approximates it).
    // `.group:hover &` is the exact substring style-rule.ts's LAYER_MARKERS
    // table matches for the "groupHover" layer.
    if (this._groupHover) styleObj[`.${GROUP_CLASS}:hover &`] = { ...this._groupHover };
    if (this._hover) styleObj["&:hover:not(:disabled)"] = { ...this._hover };
    if (this._press) styleObj["&:active:not(:disabled)"] = { ...this._press };
    // "Selected" is not a pseudo-class — it's an app-state toggle (a signal),
    // so it stays a class flip (`.is-selected`, matching the project-wide
    // selection convention — see CLAUDE.md's CSS conventions), just now
    // painted by a compiled rule instead of a JS-recomposed inline merge.
    if (this._selected) styleObj["&.is-selected"] = { ...this._selected };
    if (this._focusWithin) styleObj["&:focus-within"] = { ...this._focusWithin };
    if (this._focus)
      styleObj[this._focusVisible ? "&:focus-visible" : "&:focus"] = { ...this._focus };

    const cls = styleRule(styleObj);
    if (cls === this._stateClass) return;
    if (this._stateClass) this.node.classList.remove(this._stateClass);
    this.node.classList.add(cls);
    this._stateClass = cls;
  }

  // ── structure ──
  text(s: string): this {
    this.node.textContent = s;
    return this;
  }
  child(w: Widget): this {
    this.node.append(w.node);
    this.disposers.push(() => w.dispose());
    return this;
  }
  children(ws: Widget[]): this {
    for (const w of ws) this.child(w);
    return this;
  }
  replaceChildren(...children: Widget[]): this {
    this.node.replaceChildren(...children.map((child) => child.node));
    for (const child of children) this.disposers.push(() => child.dispose());
    return this;
  }
  /** Reassert the order of externally-owned retained children. Unlike
   *  replaceChildren(), this does not take over their lifecycle. */
  reconcileChildren(children: Widget[]): this {
    for (const child of children) this.node.appendChild(child.node);
    return this;
  }
  when(cond: boolean, fn: (w: this) => void): this {
    if (cond) fn(this);
    return this;
  }
  whenSome<T>(value: T | null | undefined, fn: (w: this, value: T) => void): this {
    if (value != null) fn(this, value);
    return this;
  }

  // ── GPUI-style styling → inline (or, for a property a state layer also
  // paints, a `--yore-v-<prop>` custom property the compiled class reads) ──
  protected set(prop: string, value: string): this {
    if (this._target) {
      // Writing into a state-layer overlay (inside a .hover()/.active()/…
      // capture) — always a static literal (see `capture`'s doc comment);
      // `capture()` recomputes the compiled class once the whole refinement
      // callback returns, so no per-property class rebuild here.
      this._target[prop] = value;
      this.promoteStateful(prop);
      return this;
    }
    this._base[prop] = value;
    if (this._statefulProps.has(prop)) {
      // A property already painted by some state layer — keep it off plain
      // inline (which would permanently beat the compiled rule) and update
      // the custom property the compiled base bucket reads instead. No
      // class churn: the class's CONTENT (`var(--yore-v-<prop>)`) never
      // changes, only the var's live value does — this is what makes a
      // later `bindStyle`-driven update (e.g. Dot.bindColor) work exactly
      // like a plain inline write would have, even for a stateful prop.
      this.node.style.setProperty(`--yore-v-${prop}`, value);
    } else {
      this.node.style.setProperty(prop, value);
    }
    return this;
  }
  /** Remove a property a constructor/earlier call set — the rare case where a
   *  later recipe (EmptyState's non-overlay `osStyle`) must NOT carry an
   *  inline value at all, not even a "reset" one (an inline `display`, of
   *  any value, permanently beats a plain `hidden` attribute toggle). */
  unset(prop: string): this {
    if (this._target) {
      delete this._target[prop];
      this.recomputeStateClass();
      return this;
    }
    delete this._base[prop];
    if (this._statefulProps.has(prop)) this.node.style.removeProperty(`--yore-v-${prop}`);
    else this.node.style.removeProperty(prop);
    return this;
  }
  bg(v: string): this {
    return this.set("background", v);
  }
  backgroundImage(v: string): this {
    return this.set("background-image", v);
  }
  color(v: string): this {
    return this.set("color", v);
  }
  /** Solid `<color>` border, 1px by default. The border family composes its
   *  argument into a shorthand, so a bare keyword that is NOT a color — `"none"`, `"0"`,
   *  `""` — would build the invalid declaration `border: 1px solid none`,
   *  which the browser silently DROPS: the widget keeps whatever border it
   *  already had (a `Button`'s accent face, say) and the call looks like it
   *  worked. Route those keywords to the real no-border form instead so the
   *  mistake is impossible rather than merely unlikely; `noBorder()` /
   *  `borderNone()` remain the intention-revealing spellings. */
  border(v: string, px = 1, style: "solid" | "dashed" | "dotted" = "solid"): this {
    return this.set("border", isNoBorderValue(v) ? "none" : `${px}px ${style} ${v}`);
  }
  /** Remove the element's border entirely (a UA/base.css face reset — a
   *  chromeless statusbar button, a borderless iframe). */
  noBorder(): this {
    return this.set("border", "0");
  }
  borderNone(): this {
    return this.set("border", "none");
  }
  /** `style` defaults to "solid"; pass "dashed" for a dashed rule (scribe's
   *  REPL prompt-row divider — the one caller so far that isn't solid). */
  borderTop(v: string, style: "solid" | "dashed" = "solid"): this {
    return this.set("border-top", isNoBorderValue(v) ? "none" : `1px ${style} ${v}`);
  }
  borderBottom(v: string, px = 1, style: "solid" | "dashed" | "dotted" = "solid"): this {
    return this.set("border-bottom", isNoBorderValue(v) ? "none" : `${px}px ${style} ${v}`);
  }
  borderLeft(v: string, px = 1): this {
    return this.set("border-left", isNoBorderValue(v) ? "none" : `${px}px solid ${v}`);
  }
  borderRight(v: string, px = 1): this {
    return this.set("border-right", isNoBorderValue(v) ? "none" : `${px}px solid ${v}`);
  }
  /** Border radius — number = px; string passes through (`"50%"`). */
  rounded(v: number | string = 2): this {
    return this.set("border-radius", typeof v === "number" ? `${v}px` : v);
  }
  shadow(v: string): this {
    return this.set("box-shadow", v);
  }
  textShadow(v: string): this {
    return this.set("text-shadow", v);
  }
  /** position: sticky pinned to the scroll container's top (table headers). */
  sticky(topPx = 0): this {
    this.set("position", "sticky");
    return this.set("top", `${topPx}px`);
  }
  wordBreak(v: "break-all" | "break-word" | "normal"): this {
    return this.set("word-break", v);
  }
  p(px: number): this {
    return this.set("padding", `${px}px`);
  }
  padX(px: number): this {
    return this.set("padding-inline", `${px}px`);
  }
  padY(px: number): this {
    return this.set("padding-block", `${px}px`);
  }
  padT(px: number): this {
    return this.set("padding-top", `${px}px`);
  }
  padB(px: number | string): this {
    if (typeof px === "string") return this.set("padding-bottom", px);
    return this.set("padding-bottom", `${px}px`);
  }
  padL(px: number): this {
    return this.set("padding-left", `${px}px`);
  }
  padR(px: number): this {
    return this.set("padding-right", `${px}px`);
  }
  /** Gap — number = px; string passes through (`"4px 16px"` row/column). */
  gap(v: number | string): this {
    return this.set("gap", typeof v === "number" ? `${v}px` : v);
  }
  /** Grid/flex column-gap only, leaving row-gap untouched — for a grid whose
   *  two axes need different values (machines' VM-list row: 8px column gap,
   *  0 row gap between the stacked name/state cells). */
  columnGap(v: number | string): this {
    return this.set("column-gap", typeof v === "number" ? `${v}px` : v);
  }
  /** Grid/flex row-gap only — columnGap's row-axis counterpart. */
  rowGap(v: number | string): this {
    return this.set("row-gap", typeof v === "number" ? `${v}px` : v);
  }
  /** vertical-align for table cells / inline boxes. A number is an em
   *  offset (e.g. -0.2 → "-0.2em" — inline icon baseline nudges). */
  vAlign(v: "top" | "middle" | "bottom" | "baseline" | number): this {
    return this.set("vertical-align", typeof v === "number" ? `${v}em` : v);
  }
  preWrap(): this {
    return this.set("white-space", "pre-wrap");
  }
  whiteSpace(v: "pre" | "pre-wrap" | "pre-line" | "nowrap" | "normal"): this {
    return this.set("white-space", v);
  }
  /** Width — number = px; string passes through raw CSS (`"min(78vw, 320px)"`,
   *  `"50%"`) for responsive values the numeric form can't express. */
  w(v: number | string): this {
    return this.set("width", typeof v === "number" ? `${v}px` : v);
  }
  /** Font size — number = px; string passes through (`"1.4em"`). */
  size(v: number | string): this {
    return this.set("font-size", typeof v === "number" ? `${v}px` : v);
  }
  /** Honor \n as line breaks in bound/plain text (white-space: pre-line). */
  preLine(): this {
    return this.set("white-space", "pre-line");
  }
  weight(n: number): this {
    return this.set("font-weight", `${n}`);
  }
  align(a: "left" | "right" | "center"): this {
    return this.set("text-align", a);
  }
  font(family: string): this {
    return this.set("font-family", family);
  }
  cursor(name: string): this {
    return this.set("cursor", `var(--cursor-${name})`);
  }
  /** A complete CSS cursor value for a runtime-generated cursor image. Static
   *  themed cursors should continue to use cursor(name). */
  cursorValue(value: string): this {
    return this.set("cursor", value);
  }
  flexCol(): this {
    this.set("display", "flex");
    return this.set("flex-direction", "column");
  }
  cols(n: number): this {
    this.set("display", "grid");
    return this.set("grid-template-columns", `repeat(${n}, 1fr)`);
  }
  /** Grid with an explicit column track list (e.g. "160px 1fr"). */
  gridCols(template: string): this {
    this.set("display", "grid");
    return this.set("grid-template-columns", template);
  }
  /** Grid with an explicit row track list (e.g. "auto auto 1fr") — gridCols's
   *  row-axis counterpart, for a grid whose row sizing (not just columns)
   *  needs to be pinned rather than left to content/auto-fr defaults. */
  gridRows(template: string): this {
    this.set("display", "grid");
    return this.set("grid-template-rows", template);
  }
  gridAutoRows(v: number | string): this {
    return this.set("grid-auto-rows", typeof v === "number" ? `${v}px` : v);
  }
  colSpan(n: number): this {
    return this.set("grid-column", `span ${n}`);
  }
  /** Explicit grid-row placement (e.g. "1 / 3" to span two rows) — colSpan's
   *  row-axis counterpart (machines' VM-list icon spans both stacked rows). */
  gridRow(v: string): this {
    return this.set("grid-row", v);
  }
  boxBorder(): this {
    return this.set("box-sizing", "border-box");
  }
  boxContent(): this {
    return this.set("box-sizing", "content-box");
  }
  nowrap(): this {
    this.set("white-space", "nowrap");
    return this.set("overflow", "hidden");
  }
  /** Single-line with an ellipsis when clipped (nowrap + text-overflow). */
  ellipsis(): this {
    this.set("text-overflow", "ellipsis");
    return this.nowrap();
  }
  /** Bind a `sdk/platform/` CAPABILITY to this widget's element and return
   *  whatever it builds. The `HTMLElement` goes to the platform
   *  attach function and never to the caller, so a DOM-free program gets the
   *  capability's own typed surface (`RichTextSurface`, a `TextField`, …)
   *  without an untyped hole in the middle.
   *
   *  This is the seam for a capability the toolkit has not (yet) wrapped in a
   *  widget of its own. When one widget wants it — the way `Input` owns its
   *  `TextField` — wrap it there instead; Page's rich-text body is explicitly
   *  deferred (#862: a generic `RichTextBody` widget waits until Slide and
   *  Burst prove the shape). */
  attachPlatform<T>(attach: (el: HTMLElement) => T): T {
    return attach(this.node);
  }
  /** Observe the widget's CSS box: `fn(w, h)` fires on layout changes
   *  (ResizeObserver — content-box CSS px), disposed with the widget. */
  onResize(fn: (w: number, h: number) => void): this {
    this.disposers.push(observeElementSize(this.node, fn));
    return this;
  }
  /** display:inline-flex + centered items — a button/chip sitting in text
   *  flow (inside a table cell etc.), where block-level flex would inflate
   *  the line. Inside a flex/grid parent use flexRow (items blockify). */
  inlineFlex(): this {
    this.set("display", "inline-flex");
    return this.set("align-items", "center");
  }
  flexRow(): this {
    this.set("display", "flex");
    // Explicit row so flexRow() reverses a prior flexCol() (e.g. Window's
    // constructor default) instead of inheriting its `flex-direction: column`.
    this.set("flex-direction", "row");
    return this.set("align-items", "center");
  }
  grow(n = 1): this {
    return this.set("flex", `${n} 1 0`);
  }
  /** flex: 1 1 auto — grow from the CONTENT size (a wrapping strip of
   *  intrinsic-width buttons), where grow()'s 0 basis would equalize them. */
  growAuto(): this {
    return this.set("flex", "1 1 auto");
  }
  /** Raw flex shorthand for the shapes the named helpers don't cover
   *  (a fixed-basis rail: "0 0 168px"). */
  flex(v: string): this {
    return this.set("flex", v);
  }
  /** Opt out of flex sizing — keep the widget's own width/height in a flex row. */
  flexNone(): this {
    return this.set("flex", "none");
  }
  h(v: number | string): this {
    return this.set("height", typeof v === "number" ? `${v}px` : v);
  }
  /** Margin — number = px; string passes through (`"12px 14px 4px"`). */
  m(v: number | string): this {
    return this.set("margin", typeof v === "number" ? `${v}px` : v);
  }
  mL(v: number | "auto"): this {
    return this.set("margin-left", v === "auto" ? "auto" : `${v}px`);
  }
  mY(px: number): this {
    return this.set("margin-block", `${px}px`);
  }
  mT(px: number): this {
    return this.set("margin-top", `${px}px`);
  }
  mB(px: number): this {
    return this.set("margin-bottom", `${px}px`);
  }
  mR(v: number | "auto"): this {
    return this.set("margin-right", v === "auto" ? "auto" : `${v}px`);
  }
  minW(v: number | "auto"): this {
    return this.set("min-width", typeof v === "number" ? `${v}px` : v);
  }
  minH(px: number): this {
    return this.set("min-height", `${px}px`);
  }
  maxW(v: number | string): this {
    return this.set("max-width", typeof v === "number" ? `${v}px` : v);
  }
  /** Max height — number = px; string passes through raw CSS (`"60%"`) for
   *  proportional caps the numeric form can't express (mirrors `maxW`). */
  maxH(v: number | string): this {
    return this.set("max-height", typeof v === "number" ? `${v}px` : v);
  }
  upper(): this {
    return this.set("text-transform", "uppercase");
  }
  letterSpacing(v: number | "inherit"): this {
    return this.set("letter-spacing", v === "inherit" ? v : `${v}em`);
  }
  items(v: "start" | "center" | "end" | "stretch" | "baseline"): this {
    return this.set("align-items", v);
  }
  justify(v: "start" | "center" | "end" | "between" | "around"): this {
    return this.set(
      "justify-content",
      v === "between" ? "space-between" : v === "around" ? "space-around" : v,
    );
  }
  /** A static transform (e.g. `translate("-50%")` for the classic
   *  left-50%-centered overlay button) — position-only; animated motion goes
   *  through `animate`/`enter`/`exit`, never here. */
  translate(x: number | string, y: number | string = 0): this {
    const u = (v: number | string) => (typeof v === "number" ? `${v}px` : v);
    return this.set("transform", `translate(${u(x)}, ${u(y)})`);
  }
  rotate(degrees: number): this {
    return this.set("transform", `rotate(${degrees}deg)`);
  }
  transformOrigin(v: "top left" | "bottom left" | "bottom center"): this {
    return this.set("transform-origin", v);
  }
  /** `backdrop-filter: blur(px)` — a modal scrim frosting the board behind it
   *  (Hearts' match-over overlay). */
  backdropBlur(px: number): this {
    return this.set("backdrop-filter", `blur(${px}px)`);
  }
  opacity(n: number): this {
    return this.set("opacity", `${n}`);
  }
  scrollY(): this {
    this.set("overflow-y", "auto");
    return this.set("min-height", "0");
  }
  relative(): this {
    return this.set("position", "relative");
  }
  fixed(): this {
    return this.set("position", "fixed");
  }
  z(v: number | string): this {
    return this.set("z-index", `${v}`);
  }
  flexWrap(v: "wrap" | "nowrap"): this {
    return this.set("flex-wrap", v);
  }
  absolute(): this {
    return this.set("position", "absolute");
  }
  inset(px = 0): this {
    return this.set("inset", `${px}px`);
  }
  /** Individual absolute/relative offsets — for a positioned widget that
   *  anchors to ONE or TWO edges (a dropdown hanging below-right of its
   *  anchor) rather than covering all four via `.inset()`. `v` accepts a
   *  raw CSS length string ("100%") alongside a px number. */
  top(v: number | string): this {
    return this.set("top", typeof v === "number" ? `${v}px` : v);
  }
  right(v: number | string): this {
    return this.set("right", typeof v === "number" ? `${v}px` : v);
  }
  bottom(v: number | string): this {
    return this.set("bottom", typeof v === "number" ? `${v}px` : v);
  }
  left(v: number | string): this {
    return this.set("left", typeof v === "number" ? `${v}px` : v);
  }
  fill(): this {
    this.set("width", "100%");
    return this.set("height", "100%");
  }
  strike(): this {
    return this.set("text-decoration", "line-through");
  }
  /** Underline, optionally with a decoration color — the link-style text
   *  affordance (Internals' Catalog launch cells). In a hover() refinement,
   *  re-calling with a brighter color re-tints the decoration. */
  underline(color?: string): this {
    this.set("text-decoration-line", "underline");
    if (color) this.set("text-decoration-color", color);
    return this;
  }
  italic(): this {
    return this.set("font-style", "italic");
  }
  noPointer(): this {
    return this.set("pointer-events", "none");
  }
  pointerEvents(v: "auto" | "none"): this {
    return this.set("pointer-events", v);
  }
  touchAction(v: "auto" | "none" | "pan-x" | "pan-y" | "manipulation"): this {
    return this.set("touch-action", v);
  }
  willChange(value: string): this {
    return this.set("will-change", value);
  }
  wrapAnywhere(): this {
    return this.set("overflow-wrap", "anywhere");
  }
  /** Unitless number, or a raw string for px values ("17px") / "normal". */
  lineHeight(n: number | string): this {
    return this.set("line-height", `${n}`);
  }
  /** Real CSS `transition` — compiled into its own `styleRule()` class (NOT
   *  inline; see `_transitionClass`'s doc comment for why). `props` is a
   *  comma-separated list of CSS property names (e.g. "opacity, transform");
   *  every listed property gets the same `ms`/`ease` clause. Idempotent by
   *  content — calling it again with the same args is a no-op class swap. */
  transition(props: string, ms = 200, ease = "ease"): this {
    const cls = styleRule({ transition: transitionValue(props, ms, ease) });
    if (cls === this._transitionClass) return this;
    if (this._transitionClass) this.node.classList.remove(this._transitionClass);
    this.node.classList.add(cls);
    this._transitionClass = cls;
    return this;
  }
  /** Mount at `from` (applied INLINE — always wins over the transition
   *  class), force a layout flush so the browser commits that state, then
   *  next frame remove it so the just-installed `.transition()` runs the
   *  element to its base/resting style — the `.fade-in`/`.visible` open
   *  shape, generalized. `from`'s keys are plain CSS property names (kebab-
   *  case), matching every other Widget style setter's convention. Under
   *  prefers-reduced-motion this is a no-op: the element is simply never
   *  moved off its resting style, so there's nothing to jump FROM. */
  enter(from: Record<string, StyleValue>, ms = 200): this {
    if (prefersReducedMotion()) return this;
    this.transition(Object.keys(from).join(", "), ms);
    for (const [prop, val] of Object.entries(from)) this.node.style.setProperty(prop, String(val));
    void this.node.offsetHeight; // commit `from` before clearing it next frame
    requestAnimationFrame(() => {
      for (const prop of Object.keys(from)) this.node.style.removeProperty(prop);
    });
    return this;
  }
  /** Transition from the current/base style to `to` (applied inline next
   *  frame), resolving once every listed property's `transitionend` has
   *  fired — or after `ms + 50`ms regardless, so a mid-flight interruption
   *  (the element going `display: none`, being removed, …) can never leave
   *  a caller's `await` hanging. Under prefers-reduced-motion, `to` is
   *  applied immediately with no transition and the promise resolves at
   *  once — the caller always sees the end state, motion or not. */
  exit(to: Record<string, StyleValue>, ms = 200): Promise<void> {
    if (prefersReducedMotion()) {
      for (const [prop, val] of Object.entries(to)) this.node.style.setProperty(prop, String(val));
      return Promise.resolve();
    }
    const props = Object.keys(to);
    this.transition(props.join(", "), ms);
    return new Promise((resolve) => {
      let remaining = props.length;
      let done = false;
      let offEnd: Dispose = () => {};
      const finish = () => {
        if (done) return;
        done = true;
        offEnd();
        clearTimeout(timer);
        resolve();
      };
      const onEnd = (e: Event) => {
        if (!props.includes((e as TransitionEvent).propertyName)) return;
        if (--remaining <= 0) finish();
      };
      offEnd = listen(this.node, "transitionend", onEnd);
      const timer = setTimeout(finish, ms + 50);
      requestAnimationFrame(() => {
        for (const [prop, val] of Object.entries(to))
          this.node.style.setProperty(prop, String(val));
      });
    });
  }
  /** Play a registered `keyframes()` animation once (default) or on `loop`.
   *  Sets the `animation` shorthand inline and clears it on `animationend`
   *  for a one-shot (so a later `.play()` call, or plain inline style, isn't
   *  fighting a stale `animation-name`). Under prefers-reduced-motion, a
   *  LOOPING play is a pure no-op (no persistent decorative motion); a
   *  one-shot still plays — it's a brief, usually meaningful state cue
   *  (a completion pulse), not ambient motion. */
  play(k: Keyframes, o: { ms?: number; loop?: boolean; ease?: string } = {}): this {
    const ms = o.ms ?? 800;
    const ease = o.ease ?? "linear";
    const loop = o.loop ?? false;
    if (loop && prefersReducedMotion()) {
      this.node.style.removeProperty("animation");
      return this;
    }
    if (!loop) {
      let offEnd: Dispose = () => {};
      const onEnd = () => {
        this.node.style.removeProperty("animation");
        offEnd();
      };
      offEnd = listen(this.node, "animationend", onEnd);
    }
    this.node.style.setProperty(
      "animation",
      `${k.name} ${ms}ms ${ease} ${loop ? "infinite" : "1"}`,
    );
    return this;
  }
  outline(v: string): this {
    return this.set("outline", v);
  }
  outlineOffset(px: number): this {
    return this.set("outline-offset", `${px}px`);
  }
  /** Monochrome-icon rendering: paint the element currentColor through an SVG
   *  mask (theme-aware glyphs). Pass null to drop the mask reference so the
   *  browser can evict the decoded bitmap (lazy dehydration). */
  mask(url: string | null): this {
    this.set("background-color", url ? "currentColor" : "transparent");
    this.set("-webkit-mask", url ? `url(${encodeURI(url)}) center/contain no-repeat` : "none");
    return this.set("mask", url ? `url(${encodeURI(url)}) center/contain no-repeat` : "none");
  }
  aspectRatio(n: number): this {
    return this.set("aspect-ratio", `${n}`);
  }
  /** Layout/style containment — stops outer reflows from walking a huge
   *  subtree (a 2000-tile grid would otherwise join every page layout pass). */
  containLayout(): this {
    return this.set("contain", "layout style");
  }
  /** Skip layout/paint for the element while off-screen, reserving w×h so the
   *  scrollbar stays accurate (content-visibility + contain-intrinsic-size). */
  contentVisibility(w: number, h: number): this {
    this.set("content-visibility", "auto");
    return this.set("contain-intrinsic-size", `${w}px ${h}px`);
  }
  /** Grid with as many fixed-width tracks per row as fit (auto-fill). */
  colsAutoFill(px: number): this {
    this.set("display", "grid");
    return this.set("grid-template-columns", `repeat(auto-fill, ${px}px)`);
  }
  alignContent(v: "start" | "center" | "end"): this {
    return this.set("align-content", v);
  }
  /** Scroll container on both axes (overflow: auto). */
  scroll(): this {
    this.set("overflow", "auto");
    return this.set("min-height", "0");
  }
  overflow(v: "auto" | "hidden" | "visible"): this {
    return this.set("overflow", v);
  }
  overflowX(v: "auto" | "hidden" | "visible"): this {
    return this.set("overflow-x", v);
  }
  overflowY(v: "auto" | "hidden" | "visible"): this {
    return this.set("overflow-y", v);
  }
  scrollbarWidth(v: "auto" | "thin" | "none"): this {
    return this.set("scrollbar-width", v);
  }
  display(
    v: "" | "none" | "block" | "flex" | "grid" | "inline" | "inline-block" | "inline-flex",
  ): this {
    return this.set("display", v);
  }
  visibility(v: "visible" | "hidden"): this {
    return this.set("visibility", v);
  }
  alignSelf(v: "start" | "center" | "end" | "stretch" | "flex-end"): this {
    return this.set("align-self", v);
  }
  objectFit(v: "contain" | "cover" | "fill" | "none" | "scale-down"): this {
    return this.set("object-fit", v);
  }
  /** Clip overflowing content (overflow: hidden) without touching wrapping. */
  clip(): this {
    return this.set("overflow", "hidden");
  }
  noSelect(): this {
    this.set("-webkit-user-select", "none");
    return this.set("user-select", "none");
  }
  /** Make this display surface and all of its descendants copy-selectable.
   *  The descendant rule is required because the desktop reset assigns
   *  `user-select:none` to every element individually. */
  selectable(): this {
    this.set("-webkit-user-select", "text");
    this.set("user-select", "text");
    this.node.classList.add(
      styleRule({
        "& *": {
          "-webkit-user-select": "text",
          userSelect: "text",
        },
      }),
    );
    return this;
  }
  /** Compact the themed scrollbar used by subordinate panes to 10px. Do not
   *  set the standardized `scrollbar-width` property here: in Chromium a
   *  non-auto value suppresses the themed `::-webkit-scrollbar` rules and
   *  falls back to the native scrollbar. These structural overrides must be
   *  important because the shared 16px scrollbar theme is deliberately
   *  unlayered, while styleRule() output lives in cascade layers. */
  thinScrollbar(): this {
    this.node.classList.add(
      styleRule({
        "&::-webkit-scrollbar": { width: "10px !important", height: "10px !important" },
        "&::-webkit-scrollbar-button:vertical:start:decrement, &::-webkit-scrollbar-button:vertical:end:increment":
          {
            height: "10px !important",
          },
        "&::-webkit-scrollbar-button:horizontal:start:decrement, &::-webkit-scrollbar-button:horizontal:end:increment":
          {
            width: "10px !important",
          },
      }),
    );
    return this;
  }
  /** Hide scrollbars while preserving programmatic/touch scrolling. */
  hideScrollbar(): this {
    this.set("scrollbar-width", "none");
    this.node.classList.add(
      styleRule({
        "&::-webkit-scrollbar": { display: "none" },
      }),
    );
    return this;
  }
  wFull(): this {
    return this.set("width", "100%");
  }
  hFull(): this {
    return this.set("height", "100%");
  }
  borderCollapse(): this {
    return this.set("border-collapse", "collapse");
  }
  resize(v: "vertical" | "horizontal" | "both" | "none"): this {
    return this.set("resize", v);
  }
  tabularNums(): this {
    return this.set("font-variant-numeric", "tabular-nums");
  }
  pixelated(): this {
    return this.imageRendering("pixelated");
  }
  imageRendering(value: "auto" | "pixelated" | "crisp-edges"): this {
    return this.set("image-rendering", value);
  }
  /** Scroll the nearest scrollable ancestor just enough to show this widget. */
  scrollIntoView(): this {
    this.node.scrollIntoView({ block: "nearest", inline: "nearest" });
    return this;
  }
  /** Scroll the i-th child into view — index-based, so list/grid keyboard nav
   *  doesn't need to hold references to child widgets (they're owned by the
   *  container; the model index is the address). */
  scrollChildIntoView(i: number): this {
    this.node.children[i]?.scrollIntoView({ block: "nearest", inline: "nearest" });
    return this;
  }
  /** Set this widget's own scroll position directly — e.g. snapping a reader
   *  pane back to the top when its content is swapped for something new. */
  resetScroll(top = 0): this {
    this.node.scrollTop = top;
    return this;
  }
  /** Live grid column count — reads the RESOLVED tracks, so it stays correct
   *  through window resizes/zoom (keyboard nav's ArrowUp/Down stride). 1 when
   *  the widget isn't a grid. */
  trackCount(): number {
    const cols = getComputedStyle(this.node).getPropertyValue("grid-template-columns");
    if (!cols || cols === "none") return 1;
    return Math.max(1, cols.split(" ").filter(Boolean).length);
  }

  // ── events (auto-disposed) ──
  private clickInfo(ev: Event): ClickInfo {
    const me = ev as MouseEvent;
    const r = measureElement(this.node);
    return {
      x: me.clientX,
      y: me.clientY,
      left: r.left,
      top: r.top,
      right: r.right,
      bottom: r.bottom,
      consume: () => ev.stopPropagation(),
    };
  }
  onClick(fn: (e: ClickInfo) => void): this {
    return this.own(listen(this.node, "click", (ev) => fn(this.clickInfo(ev))));
  }
  /** Activate a non-native interactive widget with Enter or Space. */
  onActivateKey(fn: () => void): this {
    return this.own(
      listenKeys(this.node, (key) => {
        if (key.kind !== "down" || key.repeat || (key.key !== "Enter" && key.key !== " ")) return;
        key.preventDefault();
        fn();
      }),
    );
  }
  onDoubleClick(fn: (e: ClickInfo) => void): this {
    return this.own(listen(this.node, "dblclick", (ev) => fn(this.clickInfo(ev))));
  }
  /** Pointer-down activation for controls that must act before focus/click. */
  onPointerPress(fn: (e: PressInfo) => void): this {
    return this.own(
      listen(this.node, "pointerdown", (ev) => {
        const me = ev as PointerEvent;
        fn({
          ...this.clickInfo(ev),
          button: me.button,
          ctrl: me.ctrlKey,
          meta: me.metaKey,
          alt: me.altKey,
          shift: me.shiftKey,
          preventDefault: () => ev.preventDefault(),
        });
      }),
    );
  }
  /** Observe this widget's complete pointer stream. Pointer capture and native
   *  event conversion stay inside the toolkit; callers receive plain values. */
  onPointerStream(opts: PointerStreamOpts): this {
    return this.own(onElementPointerStream(this.node, opts));
  }
  onHoverChange(fn: (hovered: boolean, e: HoverInfo) => void): this {
    const report = (hovered: boolean, ev: Event) => {
      const pe = ev as PointerEvent;
      fn(hovered, { x: pe.clientX, y: pe.clientY });
    };
    this.own(listen(this.node, "pointerenter", (ev) => report(true, ev)));
    return this.own(listen(this.node, "pointerleave", (ev) => report(false, ev)));
  }
  /** Observe this widget's scroll position as plain numeric values. */
  onScroll(fn: (left: number, top: number) => void): this {
    return this.own(
      listen(this.node, "scroll", () => fn(this.node.scrollLeft, this.node.scrollTop)),
    );
  }
  /** Right-click handler with preventDefault, carrying the same bounds as
   *  onClick — the seam for a widget whose context menu anchors to its own box
   *  (Terminal's "+" defaults menu). */
  onRightClick(fn: (e: ClickInfo) => void): this {
    return this.own(
      listen(this.node, "contextmenu", (ev) => {
        ev.preventDefault();
        fn(this.clickInfo(ev));
      }),
    );
  }
  /** Tie an external disposer (an effect, a subscription) to this widget's
   *  lifecycle — run when the widget is disposed. */
  own(d: Dispose): this {
    this.disposers.push(d);
    return this;
  }

  /** @internal Compatibility attachment for a complete retained tree. New
   *  application code reaches this only through `mountView`; it never receives
   *  the target element or renderer attachment. */
  mountRetainedRoot(root: RetainedNode): Dispose {
    const mounted = root.mount(new DomRetainedRenderer(), this.node);
    let disposed = false;
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      mounted.dispose();
    };
    this.own(dispose);
    return dispose;
  }

  /** Fire the widget's own click programmatically (a keyboard Enter/Space on a
   *  role="option"/tab forwarding to its click path). */
  click(): void {
    this.node.click();
  }
  /** This widget's layout box (viewport-relative). Public so a sibling widget
   *  (a SplitView measuring its panes) can read geometry without reaching into
   *  another widget's element. */
  rect(): Rect {
    return measureElement(this.node);
  }
  /** Observe this widget's content-box size (ResizeObserver, CSS px); caller
   *  owns the returned disposer. Lets a program re-pin scroll / re-layout on
   *  resize without constructing its own observer over `.el`. */
  observeSize(fn: (w: number, h: number) => void): Dispose {
    return observeElementSize(this.node, fn);
  }
  /** Observe widgets entering this widget's scroll viewport. */
  createViewportHydrator(marginPx = 200): ViewportHydrator {
    const handlers = new Map<Element, { onShow: () => void; onHide: () => void }>();
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const h = handlers.get(entry.target);
          if (!h) continue;
          if (entry.isIntersecting) h.onShow();
          else h.onHide();
        }
      },
      { root: this.node, rootMargin: `${marginPx}px 0px` },
    );
    this.own(() => {
      io.disconnect();
      handlers.clear();
    });
    return {
      observe: (widget, onShow, onHide) => {
        const target = widget.node;
        handlers.set(target, { onShow, onHide });
        io.observe(target);
        widget.own(() => {
          io.unobserve(target);
          handlers.delete(target);
        });
      },
    };
  }
  /** Run a finite Web Animations sequence owned by this widget. */
  animateFrames(frames: AnimFrame[], opts: AnimateOpts): Promise<void> {
    const anim = this.node.animate(frames as Keyframe[], {
      duration: opts.duration,
      easing: opts.easing,
      iterations: opts.iterations,
      fill: opts.fill,
    });
    return anim.finished.then(
      () => undefined,
      () => undefined,
    );
  }
  /** Horizontal scroll extent / position — the counterpart to the vertical
   *  scroll already on the handle (path-bar pins its crumb scroller to the
   *  deepest crumb via `setScrollLeft(scrollWidth())`). */
  scrollWidth(): number {
    return this.node.scrollWidth;
  }
  setScrollLeft(left: number): this {
    this.node.scrollLeft = left;
    return this;
  }
  /** Insert `child` before an existing child `ref` (a container pinning a
   *  trailing widget last — Tabs' trailing slot). Defined on the base so it
   *  can reach both widgets' handles across subclasses. */
  protected insertChildBefore(child: Widget, ref: Widget): void {
    this.node.insertBefore(child.node, ref.node);
  }
  /** Insert `child` as the first child (a header band above content — Panel). */
  protected prependChild(child: Widget): void {
    this.node.prepend(child.node);
  }
  /** Transform-free border-box height (a window frame measures its titlebar
   *  widget this way — `getBoundingClientRect` would be skewed by the frame's
   *  fade-in scale). */
  offsetHeight(): number {
    return this.node.offsetHeight;
  }
  /** Append a child widget WITHOUT the disposer bookkeeping `child()` does — a
   *  container that clears and rebuilds its children each render owns their
   *  lifecycle itself (Tree's row list). */
  protected appendWidget(child: Widget): void {
    this.node.append(child.node);
  }
  /** Remove every child element (a container rebuilding its contents). */
  /** Remove all children — public so a `js/` program re-rendering a list into a
   *  toolkit container (version-history's rows/preview panel) never reaches
   *  `.el.firstChild`/`removeChild`. */
  clearChildren(): void {
    this.node.replaceChildren();
  }
  /** The `hidden` DOM property — imperative show/hide for a program toggling a
   *  panel (the non-reactive counterpart to `bindHidden`). */
  setHidden(on: boolean): this {
    this.node.hidden = on;
    return this;
  }
  isHidden(): boolean {
    return !!this.node.hidden;
  }
  /** Whether this widget is currently attached to a document. */
  isConnected(): boolean {
    return this.node.isConnected;
  }
  /** The ONE pointer-drag loop for the toolkit — pointerdown → pointer
   *  capture → per-move deltas → pointerup/cancel release, with the same
   *  shape SplitView's divider and yore-window.js's titlebar/resize drag each
   *  hand-rolled independently (see PR 1.1). Capture is taken on the drag
   *  surface (`opts.handle`'s element, or this widget's own element) so move/
   *  end events keep arriving even if the pointer leaves it mid-drag — no
   *  document-level listeners needed. A second pointerdown while a drag is
   *  already in flight is ignored (single-pointer drags only). `DragInfo`
   *  carries plain data, never the raw PointerEvent (apps are DOM-free — the
   *  `ClickInfo` precedent). */
  draggable(opts: DraggableOpts): this {
    // The drag SURFACE is the handle widget's node (or this widget's). The
    // platform primitive owns the DOM mechanics (capture, cursor, ignore-
    // selector, single-pointer guard) and hands back plain `PointerSample`s;
    // the axis/snap/delta math is toolkit domain logic and stays here.
    const surface = (opts.handle ?? this).node;
    const axis = opts.axis ?? "both";
    let startX = 0;
    let startY = 0;

    const cellNow = (): number | undefined => {
      const s = typeof opts.snap === "function" ? opts.snap() : opts.snap;
      return s || undefined;
    };

    const applyAxis = (dx: number, dy: number): [number, number] => {
      let x = axis === "y" ? 0 : dx;
      let y = axis === "x" ? 0 : dy;
      const cell = cellNow();
      if (cell) {
        x = snapWithElastic(x, cell).eased;
        y = snapWithElastic(y, cell).eased;
      }
      return [x, y];
    };
    const makeInfo = (p: PointerSample, dx: number, dy: number): DragInfo => {
      const [x, y] = applyAxis(dx, dy);
      return {
        dx: x,
        dy: y,
        x: p.clientX,
        y: p.clientY,
        shift: p.shift,
        alt: p.alt,
        pointerType: p.pointerType,
      };
    };

    this.own(
      dragElement(surface, {
        ignoreSelector: opts.ignore,
        cursor: opts.cursor,
        onStart: (p) => {
          startX = p.clientX;
          startY = p.clientY;
          opts.onStart?.(makeInfo(p, 0, 0));
        },
        onMove: (p) => opts.onMove(makeInfo(p, p.clientX - startX, p.clientY - startY)),
        onEnd: (p) => opts.onEnd?.(makeInfo(p, p.clientX - startX, p.clientY - startY)),
      }),
    );
    return this;
  }

  /** Make this widget a drag-to-reorder STRIP host for its each()-driven
   *  children. Pair with `.reorderItem(id)` on each child; mutate the
   *  backing signal in `onReorder` via `applyReorder` (or equivalent) and
   *  `each()` re-asserts DOM order. Indicators + MIME isolation live in
   *  `sdk/gui/drag-reorder.ts` — terminal's tab strip is the reference. */
  reorderable(opts: ReorderableOpts): this {
    if (opts.axis === "y") this.node.setAttribute("data-reorder-axis", "y");
    this.own(wireReorderable(this.node, opts));
    return this;
  }

  /** Mark this widget as a reorderable strip item (pair with a host's
   *  `.reorderable()`). Sets the stable item id and `draggable`. */
  reorderItem(id: string): this {
    this.id(id);
    this.node.setAttribute("draggable", "true");
    return this;
  }

  /** Opt a nested click target out of a parent `.reorderItem`'s HTML5 drag
   *  (a tab's close button — press must close, never lift the tab). */
  noDrag(): this {
    this.node.setAttribute("data-no-drag", "");
    return this;
  }

  /** Give the element a stable identity — GPUI's stateful-element `.id()`.
   *  Recorded as `data-id` (queryable, no CSS-escaping traps for labels like
   *  "=" or "%"). In GPUI an id also persists interaction state across
   *  re-renders; here the tree is retained so it's an identity/anchor hook. */
  id(name: string): this {
    this.node.setAttribute("data-id", name);
    return this;
  }
  /** Associate this control with assistive-technology text. */
  ariaLabel(label: string): this {
    this.node.setAttribute("aria-label", label);
    return this;
  }
  /** Stable native identity for label/control association. */
  controlId(id: string): this {
    this.node.setAttribute("id", id);
    return this;
  }
  /** Hide purely decorative content from the accessibility tree. */
  ariaHidden(on = true): this {
    if (on) this.node.setAttribute("aria-hidden", "true");
    else this.node.removeAttribute("aria-hidden");
    return this;
  }
  /** Put an interactive widget in (or remove it from) sequential focus order. */
  tabIndex(index: number): this {
    this.node.setAttribute("tabindex", String(index));
    return this;
  }
  /** Reflect a toggle's pressed state for assistive technology. */
  bindPressed(src: ReadSignal<boolean>): this {
    return this.own(
      effect(() => this.node.setAttribute("aria-pressed", src.get() ? "true" : "false")),
    );
  }
  /** Reflect a checkbox/radio-like widget's checked state. */
  checkedState(on: boolean): this {
    this.node.setAttribute("aria-checked", on ? "true" : "false");
    return this;
  }
  bindCheckedState(src: ReadSignal<boolean>): this {
    return this.own(
      effect(() => this.node.setAttribute("aria-checked", src.get() ? "true" : "false")),
    );
  }
  searchRegion(): this {
    this.node.setAttribute("role", "search");
    return this;
  }
  toolbarRegion(): this {
    this.node.setAttribute("role", "toolbar");
    return this;
  }
  statusRegion(): this {
    this.node.setAttribute("role", "status");
    return this;
  }
  dialogRegion(): this {
    this.node.setAttribute("role", "dialog");
    return this;
  }
  radioGroup(): this {
    this.node.setAttribute("role", "radiogroup");
    return this;
  }
  radioControl(): this {
    this.node.setAttribute("role", "radio");
    return this;
  }
  checkboxControl(): this {
    this.node.setAttribute("role", "checkbox");
    return this;
  }
  /** Attach a hover tooltip via the host-registered provider (see
   *  `setTooltipProvider`). No-op until a provider is registered, so the
   *  toolkit stays decoupled from any host tooltip implementation. */
  tooltip(text: string): this {
    tooltipProvider?.(this.node, text);
    return this;
  }
  bindTooltip(src: ReadSignal<string>): this {
    return this.own(effect(() => this.tooltip(src.get())));
  }
  // ── pseudo-state style refinements — real CSS, compiled via styleRule() ──
  // (GPUI's `.hover()`/`.active()`/`.selected()`/… authoring model is
  // unchanged; only what's UNDER it changed — see the class-level comment on
  // the layer fields above. No JS pointer/focus listeners fire per-frame or
  // per-hover anymore: the browser's own `:hover`/`:active`/`:focus-within`/
  // `:focus-visible` do the state tracking, and `.selected()`'s app-driven
  // signal just flips a `.is-selected` class.)
  /** Style applied while the pointer is over the widget (real CSS `:hover`,
   *  suppressed on a disabled control exactly like the old JS gate). */
  hover(fn: (s: StyleRefinement) => void): this {
    this._hover ??= {};
    this.capture(this._hover, fn);
    return this;
  }
  /** Style applied while the widget is pressed (real CSS `:active`). */
  active(fn: (s: StyleRefinement) => void): this {
    this._press ??= {};
    this.capture(this._press, fn);
    return this;
  }
  /** Mark this widget a hover group: every descendant that declared
   *  `.groupHover()` gets that refinement while THIS element is hovered —
   *  GPUI's group()/group_hover. Lets an app express "reveal on row hover"
   *  with no shared signal. Pure CSS (`.group:hover <descendant-class>`) —
   *  stamps the literal `group` class, no listeners. */
  group(): this {
    this.node.classList.add(GROUP_CLASS);
    return this;
  }
  /** Style applied while this widget's nearest `.group()` ancestor is hovered
   *  (real CSS, via the `.group:hover &` marker style-rule.ts routes into the
   *  groupHover @layer). */
  groupHover(fn: (s: StyleRefinement) => void): this {
    this._groupHover ??= {};
    this.capture(this._groupHover, fn);
    return this;
  }
  /** A faint affordance that brightens with context: rests at 0.35 opacity,
   *  0.6 while its `.group()` ancestor (a list row) is hovered, 1 on its own
   *  hover. The standard treatment for per-row secondary actions. */
  reveal(): this {
    return this.opacity(0.35)
      .groupHover((s) => s.opacity(0.6))
      .hover((s) => s.opacity(1));
  }
  /** Highest-priority style, toggled by a signal (a selected/pending state).
   *  Beats hover/press — a selected item stays selected-styled while hovered.
   *  Not a pseudo-class: the signal drives a `.is-selected` class flip (the
   *  project-wide selection convention), painted by a compiled rule in the
   *  "selected" @layer — same priority guarantee as before, just CSS now. */
  selected(src: ReadSignal<boolean>, fn: (s: StyleRefinement) => void): this {
    this._selected ??= {};
    this.capture(this._selected, fn);
    this.disposers.push(
      effect(() => {
        this.node.classList.toggle("is-selected", src.get());
      }),
    );
    return this;
  }
  /** The strong "solid accent, inverted text" selection treatment —
   *  accent(0.85) fill with window-bg text. The classic list-highlight look
   *  shared by machines' VM rows, the OS-gallery tiles, and omnia's scope
   *  pills + A-Z strip (vs ListRow's subtle accent(0.2) wash). Pass `extra`
   *  to fold an additional selected-only refinement (a border, say) into the
   *  SAME selected bag — one effect, not a second `.selected()` call. */
  selectedSolid(src: ReadSignal<boolean>, extra?: (s: StyleRefinement) => void): this {
    return this.selected(src, (s) => {
      s.bg(accent(0.85)).color(bgWindow());
      extra?.(s);
    });
  }
  /** Style applied while any descendant (or the widget itself) has focus —
   *  real CSS `:focus-within`. The composite-field pattern: a bordered
   *  container showing the focus ring for the bare inputs inside it. */
  focusWithin(fn: (s: StyleRefinement) => void): this {
    this._focusWithin ??= {};
    this.capture(this._focusWithin, fn);
    return this;
  }
  /** Style applied while the widget has focus. `visible: true` restricts it to
   *  real CSS `:focus-visible` (keyboard nav — the accessibility ring);
   *  default is real CSS `:focus` (any focus, e.g. an input border on click
   *  or tab) — the same on/off semantics the old JS `focus`/`blur` listeners
   *  drove (`:focus-visible` vs plain `:focus` is exactly what the DOM's own
   *  focus-visible heuristic already computed; no divergence). */
  focusStyle(fn: (s: StyleRefinement) => void, opts: { visible?: boolean } = {}): this {
    this._focusVisible = !!opts.visible;
    this._focus ??= {};
    this.capture(this._focus, fn);
    return this;
  }

  // ── reactivity (Solid model: fine-grained, retained) ──
  bindText(src: ReadSignal<string>): this {
    this.disposers.push(
      effect(() => {
        this.node.textContent = src.get();
      }),
    );
    return this;
  }
  /** Reactive `hidden` attribute (UA display:none — works on widgets that
   *  don't set their own display; a flex/grid widget needs bindWidget/when). */
  bindHidden(src: ReadSignal<boolean>): this {
    this.disposers.push(
      effect(() => {
        this.node.hidden = src.get();
      }),
    );
    return this;
  }
  bindClass(name: string, src: ReadSignal<boolean>): this {
    this.disposers.push(
      effect(() => {
        this.node.classList.toggle(name, src.get());
      }),
    );
    return this;
  }
  /** Reactively drive one inline style property (e.g. a bespoke highlight the
   *  shared pseudo-state classes don't cover). */
  bindStyle(prop: string, src: ReadSignal<string>): this {
    this.disposers.push(
      effect(() => {
        this.set(prop, src.get());
      }),
    );
    return this;
  }
  /** Show/hide reactively (toggles `display: none`, restoring the base display).
   *  Routes through the layer so a later state flush can't clobber it. */
  bindVisible(src: ReadSignal<boolean>): this {
    const shown = this._base["display"] ?? "";
    this.disposers.push(
      effect(() => {
        this.set("display", src.get() ? shown : "none");
      }),
    );
    return this;
  }

  dispose(): void {
    for (const d of this.disposers) d();
    this.disposers = [];
    this.node.remove();
  }
}

export class Window extends Widget {
  constructor(private chrome: WindowChrome) {
    super("div");
    // Every app root wants these; override per app if a window truly differs.
    this.flexCol().boxBorder();
    chrome.root.child(this);
  }
  title(t: string): this {
    this.chrome.setTitle(t);
    return this;
  }
  onKey(handler: (e: KeyInfo) => boolean | void): this {
    this.chrome.onKey(handler);
    return this;
  }
}

// A plain container (`<div>`) — layout via the fluent methods (flexRow/flexCol/…).
export class Box extends Widget {
  constructor() {
    super("div");
  }
}

export class Label extends Widget {
  constructor() {
    super("div");
  }
  /** The secondary explainer line under a dialog's main message — reproduces
   *  css/yore-dialog.css's `.yore-dialog-note` exactly: 8px top margin, 0.85em
   *  type (relative to the dialog body's 17px), fg(.6), 340px max width.
   *  js/scripting/permissions.js's script-permission prompt ("remembered in
   *  Sharing settings") is the reference caller; other hand-rolled
   *  `.yore-dialog-note` emitters migrate here as their dialogs convert. */
  dialogNote(): this {
    return this.mT(8).size("0.85em").color(fg(0.6)).maxW(340);
  }
}

// ── Semantic primitives ────────────────────────────────────────────────
// Every HTML tag an app renders comes from the toolkit — callers use named
// widgets rather than passing tag names to Widget. These are deliberately thin: a typed
// name for the tag plus an optional constructor text, nothing else — styling
// stays fluent, and anything with real behavior (Button, Input, ContentFrame,
// Table below…) is its own component. Box is the "div" of this family.

/** Inline text/container — the `<span>`. */
export class Span extends Widget {
  constructor(text?: string) {
    super("span");
    if (text !== undefined) this.text(text);
  }
}
/** A paragraph of flowing text. */
export class Para extends Widget {
  constructor(text?: string) {
    super("p");
    if (text !== undefined) this.text(text);
  }
}
/** A heading — `level` picks h1…h6. */
export class Heading extends Widget {
  constructor(level: 1 | 2 | 3 | 4 | 5 | 6, text?: string) {
    super("h" + level);
    if (text !== undefined) this.text(text);
  }
}
/** Bold inline text — the `<b>`. */
export class Bold extends Widget {
  constructor(text?: string) {
    super("b");
    if (text !== undefined) this.text(text);
  }
}
/** Inline code — the `<code>`. */
export class InlineCode extends Widget {
  constructor(text?: string) {
    super("code");
    if (text !== undefined) this.text(text);
  }
  /** The "chip" face — tinted bg + tight pad + small radius (server's
   *  codeChip / weave's code hint chips, unification #420). */
  chip(): this {
    return this.bg(accent(0.1)).padY(0).padX(4).rounded(2);
  }
}
/** A preformatted block — the `<pre>`. */
export class CodeBlock extends Widget {
  constructor(text?: string) {
    super("pre");
    // The UA styles <pre> as `font-family: monospace`, which OVERRIDES the
    // inherited UI typeface (VT323) — so an un-styled CodeBlock rendered in
    // Courier while the rest of the app is VT323, and every caller re-learned
    // this and set the font by hand (archiver's comment). Reset to inherit so
    // a code block looks like the app by default; a caller that wants a
    // distinct face (flick's phosphor Courier) still overrides with `.font()`.
    this.font("inherit");
    if (text !== undefined) this.text(text);
  }
}
/** A self-contained content region — the `<article>` (omnia's reader). */
export class Article extends Widget {
  constructor() {
    super("article");
  }
}
/** A form container — the `<form>`. Submission policy stays with the caller;
 *  `onSubmit` owns the native cancellation needed to keep it in-app. */
export class Form extends Widget {
  constructor() {
    super("form");
  }
  onSubmit(fn: () => void): this {
    return this.own(
      listen(this.node, "submit", (event) => {
        event.preventDefault();
        fn();
      }),
    );
  }
}
/** A fieldset group, with its `<legend>` sibling below. */
export class Fieldset extends Widget {
  constructor() {
    super("fieldset");
    // Defeat the UA's `fieldset { min-inline-size: min-content }`, which no
    // caller wants: a fieldset otherwise refuses to shrink below its widest
    // child, so one wide descendant (a DataTable with fixed column widths,
    // a long unbroken string) pushes the fieldset past its container and the
    // SCROLL LANDS ON THE PANEL instead of on the child that owns it. Every
    // group-box caller wants the fieldset to take the container's width and
    // let an overflow-auto child scroll itself. `min-width` (physical) beats
    // the UA's logical `min-inline-size` in the cascade.
    this.minW(0);
  }
}
export class Legend extends Widget {
  constructor(text?: string) {
    super("legend");
    if (text !== undefined) this.text(text);
  }
}
/** A form-control caption — the `<label>`. (Label, the div, predates this;
 *  use FieldLabel when the element should BE a label for a control.) */
export class FieldLabel extends Widget {
  constructor(text?: string) {
    super("label");
    if (text !== undefined) this.text(text);
  }
  forControl(id: string): this {
    this.node.setAttribute("for", id);
    return this;
  }
}

// The `<table>` family — thin typed wrappers used directly by simple tables
// and internally by the sortable/resizable DataTable below. Styling stays
// fluent; `each(items, render, host)` takes a TableBody as its reactive host.
export class Table extends Widget {
  constructor() {
    super("table");
  }
  fixedLayout(): this {
    return this.set("table-layout", "fixed");
  }
}
export class TableHead extends Widget {
  constructor() {
    super("thead");
  }
}
export class TableBody extends Widget {
  constructor() {
    super("tbody");
  }
}
export class TableRow extends Widget {
  constructor() {
    super("tr");
  }
}
export class TableHeaderCell extends Widget {
  constructor(text?: string) {
    super("th");
    if (text !== undefined) this.text(text);
  }
}
export class TableCell extends Widget {
  constructor(text?: string) {
    super("td");
    if (text !== undefined) this.text(text);
  }
  columnSpan(columns: number): this {
    this.node.setAttribute("colspan", String(columns));
    return this;
  }
}

export class Grid extends Widget {
  constructor() {
    super("div");
  }
}

// An external hyperlink (new tab, noopener). Inherits the surrounding text
// color by default so a link inside running text (a statusbar line) doesn't
// jump out in accent — pass `accented: true` for the browser-y look.
export class Link extends Widget {
  constructor(href: string, text: string, opts: { accented?: boolean } = {}) {
    super("a");
    this.node.setAttribute("href", href);
    this.node.setAttribute("target", "_blank");
    this.node.setAttribute("rel", "noopener noreferrer");
    this.node.textContent = text;
    if (!opts.accented) this.color("inherit");
  }
}

// An image. `src(null)` detaches the resource (removeAttribute — the
// conventional way to let the browser evict the decoded bitmap) for lazy
// grids; contain + pixelated by default (chunky pixel art scales crisply).
export class Img extends Widget {
  constructor() {
    super("img");
    this.node.setAttribute("alt", "");
    this.node.setAttribute("loading", "lazy");
    this.fill().pixelated();
    this.set("object-fit", "contain");
  }
  src(url: string | null): this {
    if (url == null) this.node.removeAttribute("src");
    else this.node.setAttribute("src", url);
    return this;
  }
  bindSrc(src: ReadSignal<string | null>): this {
    return this.own(effect(() => this.src(src.get())));
  }
  alt(text: string): this {
    this.node.setAttribute("alt", text);
    return this;
  }
  /** Fires EVERY time the image decodes (`load`) — once per successful `src`,
   *  for the widget's whole lifetime, exactly like every other `on*` handler
   *  here. It is deliberately NOT `{ once: true }`: a caller that binds `src`
   *  reactively (`bindSrc(sig)`) must keep hearing about later loads,
   *  and a silently-one-shot event would be an undiscoverable footgun.
   *
   *  So a caller reclaiming a blob/object URL must make its reclaim
   *  idempotent — close over the ONE url it owns and guard, rather than
   *  assuming a single firing (chirp's media grid is the reference; its
   *  pre-toolkit code used `{ once: true }` on a raw listener). This method
   *  shipped with an internal `fired` latch that made it one-shot after all,
   *  contradicting the paragraph above; the latch is gone, and the caller's
   *  own guard — which it needs regardless — is the only one.
   *
   *  Added with that first consumer, replacing its hand-declared native
   *  `addEventListener` shape. */
  onLoad(fn: () => void): this {
    this.disposers.push(listen(this.node, "load", fn));
    return this;
  }
  /** Fires every time the image fails to load — the failure half of `onLoad`,
   *  same lifetime semantics, so a caller can release the same resource on
   *  either outcome (idempotently — see `onLoad`). */
  onError(fn: () => void): this {
    this.disposers.push(listen(this.node, "error", fn));
    return this;
  }
}

// An audio player — a thin typed wrapper over `<audio controls>` (Archiver's
// in-archive preview is the reference caller). Controls default on since the
// widget has no purpose without a visible transport.
export class AudioPlayer extends Widget {
  constructor() {
    super("audio");
    this.node.setAttribute("controls", "");
  }
  src(url: string | null): this {
    if (url == null) this.node.removeAttribute("src");
    else this.node.setAttribute("src", url);
    return this;
  }
}

// A video player — `<video controls>`, contain + pixelated by default like
// Img (Archiver's in-archive preview is the reference caller).
export class VideoPlayer extends Widget {
  constructor() {
    super("video");
    this.node.setAttribute("controls", "");
    this.fill().pixelated();
    this.set("object-fit", "contain");
  }
  src(url: string | null): this {
    if (url == null) this.node.removeAttribute("src");
    else this.node.setAttribute("src", url);
    return this;
  }
}

export class Button extends Widget {
  constructor(label?: string) {
    super("button");
    // Built-in look + pseudo-state refinements (no CSS — composed in JS): the
    // OS-STANDARD base.css button face (square, 3px/12px padding — what every
    // classic app's bare <button> painted) plus the dialog-chrome minimum
    // width (yore-dialog-btn's 72px — short labels like "OK"/"Close" shouldn't
    // shrink to stamps, and paired footer buttons shouldn't be ragged),
    // keyboard focus ring, and the standard hover/press wash (accent .1/.18 —
    // identical to base.css's :hover/:active). A button with its own geometry
    // or state colors overrides per property (calc's grid keys minW(0));
    // a chromeless glyph affordance uses GhostButton (minW reset there).
    this.font("inherit")
      .bg(bgButton())
      .color(fg(0.9))
      .border(accent(0.4))
      .rounded(0)
      .minW(72)
      .padX(12)
      .padY(3)
      .cursor("pointer")
      .hover((b) => b.bg(accent(0.1)))
      .active((b) => b.bg(accent(0.18)))
      .focusStyle((b) => b.outline(`2px solid ${accent()}`).outlineOffset(-2), { visible: true });
    if (label != null) this.text(label);
  }
  type(type: "button" | "submit" | "reset"): this {
    this.node.setAttribute("type", type);
    return this;
  }
  disabled(on = true): this {
    if (on) this.node.setAttribute("disabled", "");
    else this.node.removeAttribute("disabled");
    return this;
  }
  isDisabled(): boolean {
    return this.node.hasAttribute("disabled");
  }
  bindDisabled(src: ReadSignal<boolean>): this {
    return this.own(
      effect(() => {
        if (src.get()) this.node.setAttribute("disabled", "");
        else this.node.removeAttribute("disabled");
      }),
    );
  }
  /** The tinted secondary face (the settings panels' in-form buttons):
   *  accent-tinted fill + border, 13px body sizing, content-sized (no
   *  command-button minimum), stronger hover/press wash. */
  tint(): this {
    return this.size(13)
      .lineHeight("normal")
      .bg(accent(0.08))
      .border(accent(0.35))
      .minW(0)
      .padY(4)
      .hover((b) => b.bg(accent(0.18)))
      .active((b) => b.bg(accent(0.18)));
  }
  /** The tinted icon+label action button (server/weave's icon-row recipe):
   *  the tint() secondary face plus a leading Icon and, if `label` is given,
   *  a trailing Span. Icon-only when `label` is omitted (weave's bare-icon
   *  tint buttons). Layout is baked in (flexRow + gap) so callers stop
   *  hand-rolling `.tint().flexRow().gap(6).child(new Icon(...))…`. */
  icon(name: string, label?: string): this {
    this.tint().flexRow().gap(6).child(new Icon(name));
    if (label != null) this.child(new Span(label));
    return this;
  }
  /** The system-dialog action-row button face (js/dialog.js's alert / confirm
   *  / prompt / custom action buttons) — reproduces css/yore-dialog.css's
   *  `.yore-dialog-btn` EXACTLY: VT323/15 with 0.05em tracking, --bg-button on a
   *  1px fg(.55) hairline, fg(.9) text, 3px/16px pad, 72px min-width, square
   *  corners, the accent hover/press wash (bg .12, border .7, text accent(1)),
   *  and — deliberately on `:focus`, NOT `:focus-visible` — the 1px dashed
   *  accent(.55) ring at 2px offset (a dialog programmatically focuses its
   *  default button on open, and the classic ring showed for that). `line-height`
   *  is intentionally left to base.css's `button { line-height: 18px }` (matching
   *  the classic, which never set it on `.yore-dialog-btn`). Pass `{ primary: true }`
   *  for the accent-filled default-action variant (`.yore-dialog-btn.primary`):
   *  accent(.18) fill, accent(.7) border, accent(.95) text, accent(.28) hover/
   *  press fill. Pass `{ mobile: true }` for the touch-first action-row face
   *  (the `html.mobile .yore-dialog-btn` rule this reproduces predates the
   *  shadow-DOM window-body migration and can no longer reach a dialog's
   *  shadow-rendered button row via a plain descendant selector — js/dialog.js
   *  is the first caller to actually apply it, by passing the flag it already
   *  computes via `isMobile()`): grows to fill the stretched button row
   *  (`flex: 1 1 auto`, `min-width: 0`), 16px type, 12px/18px padding, and a
   *  48px minimum tap-target height. */
  dialog(opts: { primary?: boolean; mobile?: boolean } = {}): this {
    this.font("inherit")
      .size(15)
      .letterSpacing(0.05)
      .bg(bgButton())
      .color(fg(0.9))
      .border(fg(0.55))
      .rounded(0)
      .minW(72)
      .padY(3)
      .padX(16)
      .cursor("pointer")
      .hover((b) => b.bg(accent(0.12)).border(accent(0.7)).color(accent(1)))
      .active((b) => b.bg(accent(0.12)).border(accent(0.7)).color(accent(1)))
      .focusStyle((b) => b.outline(`1px dashed ${accent(0.55)}`).outlineOffset(2));
    if (opts.primary) {
      this.bg(accent(0.18))
        .border(accent(0.7))
        .color(accent(0.95))
        .hover((b) => b.bg(accent(0.28)).border(accent(0.7)).color(accent(0.95)))
        .active((b) => b.bg(accent(0.28)).border(accent(0.7)).color(accent(0.95)));
    }
    if (opts.mobile) {
      this.flex("1 1 auto").minW(0).size(16).padY(12).padX(18).minH(48);
    }
    return this;
  }
  /** Programmatic focus (js/dialog.ts falls back to the default action button
   *  when a dialog's body has no field of its own to focus). */
  focus(): this {
    this.node.focus();
    return this;
  }
}

// A chromeless button — transparent face and border, no hover wash. The shape
// for inline icon affordances (a row's toggle/delete/due chip): pair with
// `.reveal()` or a color change for feedback. Padding is the caller's business;
// these are usually tightly-fitted glyph buttons.
export class GhostButton extends Button {
  constructor(label?: string) {
    super(label);
    this.bg("transparent")
      .border("transparent")
      .minW(0) // tightly-fitted glyph buttons — no dialog minimum
      .hover((b) => b.bg("transparent"))
      .active((b) => b.bg("transparent"));
  }
}

/** A vertical icon-over-label toolbar action — the labeled counterpart of
 *  IconButton (archiver's Open/Extract/View/Up strip, machines' manager
 *  toolbar; unification #420 promotion). Ghost face: chromeless at rest,
 *  hairline-bordered wash on hover, accent wash while pressed. The tooltip
 *  defaults to the label — call .tooltip() after construction to override. */
export class LabeledToolButton extends GhostButton {
  constructor(icon: string, label: string) {
    super();
    this.flexCol()
      .items("center")
      .justify("center")
      .gap(3)
      .minW(56)
      .padX(8)
      .padY(5)
      .rounded(4)
      .color(fg(0.9))
      .cursor("pointer")
      // line-height:1 used to leak in from base-sheet.js's `yore-toolbar >
      // button` descendant selector (a plain <button> direct child of the
      // old <yore-toolbar> tag) — now that Toolbar renders a <div>, that
      // selector no longer matches, so pin the same value explicitly to
      // keep the icon-over-label column the same height (archiver's
      // Open/Extract/View/Up strip, machines' manager toolbar).
      .lineHeight(1)
      .hover((b) => b.border(fg(0.2)).bg(fg(0.06)))
      .active((b) => b.bg(accent(0.18)).border(accent(0.4)))
      .tooltip(label)
      .ariaLabel(label)
      .child(new Icon(icon).w(22).h(22))
      .child(new Label().text(label).size(12));
  }
}

// A segmented control (filter tabs): one strip of flat buttons, exactly one
// selected, driven by a Signal — the OS-standard look (centered, hairline
// bottom border, selected segment washed in accent). Clicking a segment sets
// the signal; the selected style tracks it reactively.
export interface SegmentedOpts<T> {
  /** "tabs" (default): the borderless underline-tab strip. "pill": a joined
   *  bordered pill group — rounded outer corners, 1px gaps, solid-accent
   *  selected segment (omnia's Titles/Full-text scope toggle). */
  variant?: "tabs" | "pill";
  /** Fires after the signal updates when the USER picks a segment (not on
   *  programmatic .set) — omnia re-renders its list here. */
  onChange?: (value: T) => void;
}
export class Segmented<T> extends Box {
  constructor(
    options: ReadonlyArray<{ value: T; label: string }>,
    current: Signal<T>,
    opts: SegmentedOpts<T> = {},
  ) {
    super();
    const pick = (value: T) => {
      if (current.get() === value) return;
      current.set(value);
      opts.onChange?.(value);
    };
    if (opts.variant === "pill") {
      this.flexRow()
        .items("stretch")
        .gap(1)
        .children(
          options.map(({ value, label }, i) => {
            const first = i === 0;
            const last = i === options.length - 1;
            const b = new GhostButton(label)
              .grow()
              .padY(2)
              .padX(0)
              .size(13)
              .lineHeight(1.2)
              .border(fg(0.2))
              .bg("transparent")
              .color(fg(0.7))
              .cursor("pointer")
              .rounded(first ? "3px 0 0 3px" : last ? "0 3px 3px 0" : 0)
              .hover((s) => s.bg(fg(0.1)))
              .selectedSolid(computed(() => current.get() === value))
              // Border-color tracks selection separately from the shorthand
              // so the non-first segments' removed left border survives the
              // selected state.
              .bindStyle(
                "border-color",
                computed(() => (current.get() === value ? accent(0.85) : fg(0.2))),
              )
              .onClick(() => pick(value));
            if (!first) b.borderLeft("transparent", 0);
            return b;
          }),
        );
      return;
    }
    this.flexRow()
      .justify("center")
      .borderBottom(accent(0.25))
      .children(
        options.map(({ value, label }) =>
          new Button(label)
            .bg("transparent")
            .border("transparent")
            .rounded(0)
            .minW(0) // segments are tabs, not command buttons
            .padX(14)
            .padY(5)
            .selected(
              computed(() => current.get() === value),
              (b) => b.bg(accent(0.45)),
            )
            .onClick(() => pick(value)),
        ),
      );
  }
}

export interface ViewToggleOption<T> {
  readonly value: T;
  readonly icon: string;
  readonly label: string;
}
/** The classic `.yore-view-toggle` segmented pair — a bordered/tinted outer
 *  frame of 28px-wide icon-only flat buttons with a divider between them,
 *  accent(.22) wash on the active segment. Used for list/icons view
 *  switches (Filer's toolbar, the file picker's topbar). Promoted off
 *  Filer's hand-rolled modeBtn/modeToggle recipe when the file picker
 *  became a second consumer (shell-migration epic #420, picker-family
 *  PR-A4) — the former `css/yore-view-toggle.css` is retired in the same
 *  change; this widget reproduces its rules exactly (border/bg on the
 *  frame, `border: 0` per button, `border-left` divider between segments,
 *  `:hover`/selected washes).
 *
 *  `items("stretch")` is load-bearing: Filer's Toolbar (and the picker's
 *  topbar) stretch their row to the path-bar height, and the active-segment
 *  wash + inter-segment divider must fill that frame — `flexRow()`'s default
 *  `align-items: center` left 18px-tall buttons floating in a 32px frame. */
export class ViewToggle<T> extends Box {
  constructor(
    options: ReadonlyArray<ViewToggleOption<T>>,
    current: Signal<T>,
    opts: { onChange?: (v: T) => void } = {},
  ) {
    super();
    this.flexRow().items("stretch").flexNone().border(accent(0.35)).bg(accent(0.06));
    options.forEach((opt, i) => {
      const btn = new GhostButton()
        .inlineFlex()
        .justify("center")
        .minW(0)
        .w(28)
        .p(0)
        .rounded(0)
        // Classic `.yore-view-toggle-btn` used `border: 0` (not a transparent
        // 1px) so the selected wash meets the outer frame edge-to-edge and
        // the divider is a single shared rule, not an inset box.
        .noBorder()
        .lineHeight(1)
        .color(fg())
        .hover((b) => b.bg(accent(0.12)))
        .tooltip(opt.label)
        .ariaLabel(opt.label)
        .selected(
          computed(() => current.get() === opt.value),
          (b) => b.bg(accent(0.22)).color(accent()),
        )
        .child(new Icon(opt.icon).w(16).h(16))
        .onClick(() => {
          if (current.get() === opt.value) return;
          current.set(opt.value);
          opts.onChange?.(opt.value);
        });
      if (i > 0) btn.borderLeft(accent(0.35));
      this.child(btn);
    });
  }
}

// A left-rail category nav — renders the OS rail look directly (sections
// with headers, items with optional count badges), no wrapped custom
// element (the classic `<yore-sidebar>`/`-section`/`-item` chrome this once
// wrapped is retired). Adapts to a Signal: clicking an item sets the
// signal; setting the signal programmatically re-derives every item's
// `.is-selected` state from the SAME `.selected()` binding driving the
// click path.
export interface SidebarItemSpec {
  readonly id: string;
  /** Plain text, or a Widget for custom label content (e.g. an ellipsized
   *  Span) — a Widget label is placed as a child, so pair it with `trailing`
   *  when the row needs a flex pair. */
  readonly label: string | Widget;
  readonly count?: number;
  /** Rendered after the label inside the item (e.g. a Badge). */
  readonly trailing?: Widget;
  /** Non-selectable placeholder row (beacon's "No feeds yet"). */
  readonly disabled?: boolean;
  /** Per-item override applied to the constructed `yore-sidebar-item` host
   *  before its content (e.g. surf's name-over-host flex-column rows) —
   *  an escape hatch for the rare item whose OWN layout differs from the
   *  shared row shape, not per-app restyling (use a light-tree CSS override
   *  for that, same as every other self-contained component). */
  readonly style?: (item: Widget) => void;
  /** Right-click on the item (a context menu, etc.). */
  readonly onContext?: (e: ClickInfo) => void;
}
export interface SidebarGroup {
  readonly header?: string;
  readonly items: ReadonlyArray<SidebarItemSpec>;
  /** Extra content appended after the items, NOT wrapped as a
   *  yore-sidebar-item (surf's "No servers found." placeholder message —
   *  a different shape than a disabled item row). */
  readonly extra?: Widget;
}
// A section header caption — the classic component's `[header]::before`
// content-generated strip, rendered here as a real label (styling
// identical: uppercase, 11px, 0.06em tracking, dim, "8px 12px 2px" pad).
function sidebarSectionHeader(header: string): Widget {
  return new Box()
    .text(header)
    .size(11)
    .upper()
    .letterSpacing(0.06)
    .color(fg(0.55))
    .padT(8)
    .padX(12)
    .padB(2);
}
class SidebarItem extends Box {
  constructor(enabled: boolean) {
    super();
    this.node.setAttribute("role", "button");
    if (enabled) this.node.setAttribute("tabindex", "0");
  }
}
function sidebarItem(
  item: SidebarItemSpec,
  current: Signal<string> | Signal<string | null>,
  onPick: (id: string) => void,
): Widget {
  const it = new SidebarItem(!item.disabled)
    .flexRow()
    .justify("between")
    .gap(8)
    .padY(3)
    .padX(12)
    .cursor("pointer")
    .color(fg(0.85))
    .size(13)
    .outline("none");
  if (item.style) item.style(it);
  if (item.disabled) {
    it.opacity(0.4).noPointer();
  } else {
    it.hover((s) => s.bg(accent(0.08)))
      .focusStyle((s) => s.outline(`1px dotted ${accent(0.85)}`).outlineOffset(-3), {
        visible: true,
      })
      .selected(
        computed(() => current.get() === item.id),
        (s) => s.bg(accent(0.22)).color(fg(1)).weight(600),
      )
      .onClick(() => onPick(item.id))
      .onActivateKey(() => it.click());
  }
  // Plain text content like the classic markup — a wrapping div changes
  // the item's line layout (caught by server's byte-diff). The count
  // variant needs the flex pair, so only that case wraps.
  if (typeof item.label !== "string") {
    it.child(item.label);
  } else if (item.count == null) {
    it.text(item.label);
  } else {
    it.child(new Label().text(item.label));
    it.child(new Label().text(String(item.count)).opacity(0.55).tabularNums().size(11));
  }
  if (item.trailing) it.child(item.trailing);
  if (item.onContext) it.onRightClick(item.onContext);
  return it;
}
export class Sidebar extends Widget {
  // Accepts a nullable-value signal too (beacon clears its selection).
  // `onChange` fires on EVERY click (even re-clicking the already-active
  // item) — unlike the `current` signal, which is equality-memoized and
  // won't re-notify on a same-value set. Callers whose click handling must
  // always run (beacon/omnia/surf's async pick logic, which resets state
  // on every click including a re-click) drive off `onChange`, not effects
  // on `current`.
  constructor(
    groups: ReadonlyArray<SidebarGroup>,
    current: Signal<string> | Signal<string | null>,
    opts: { onChange?: (value: string) => void } = {},
  ) {
    super("div");
    this.flexCol()
      .scrollY()
      // A sidebar is a narrow nav rail by definition — use the smaller 10px
      // scrollbar (js/base-sheet.js's SCROLLBAR_CSS) so it doesn't spend rail
      // width on the default 16px bar. Every Sidebar consumer (glyphs/beacon/
      // surf/omnia/mail/server) inherits it.
      .thinScrollbar()
      .padY(6)
      .bg(accent(0.03))
      .noSelect()
      .flex("0 0 auto")
      .minW(0);
    this.node.setAttribute("role", "navigation");
    const onPick = (id: string): void => {
      current.set(id);
      opts.onChange?.(id);
    };
    for (const group of groups) {
      const section = new Box().flexCol();
      // != null, not truthy: an EMPTY header ("") still renders the section's
      // heading strip — its padding is part of the layout (server's rail
      // shifts without it).
      if (group.header != null) section.child(sidebarSectionHeader(group.header));
      for (const item of group.items) {
        section.child(sidebarItem(item, current, onPick));
      }
      if (group.extra) section.child(group.extra);
      this.child(section);
    }
  }
}

// A single-column selectable row list — the bare OS "list box" recipe (Cards'
// address list is the reference: `<ul><li>` rows, 3px/10px padding, 16px VT323,
// hover wash, `.is-active` bg+fg). Unlike Sidebar (which wraps the yore-sidebar
// rail chrome — section headers, left-nav styling), SelectList is undecorated:
// no rail treatment, sized by its container. Reach for it when an app needs a
// plain reactive listbox (a card index, a message list) rather than a category
// nav. Rows come from a REACTIVE items signal (via `each()`), so add/remove/
// reorder (e.g. Cards' alphabetical re-sort on rename) just re-renders the
// list — callers don't hand-roll their own diffing. An empty `items` array
// renders one dim, non-interactive empty-state row (`opts.empty`).
export interface SelectListItem<T = string> {
  readonly id: T;
  readonly label: string;
  /** Rendered before the label — e.g. a presence dot (Cards' online indicator). */
  readonly leading?: Widget;
}
export interface SelectListOpts<T> {
  onChange?: (id: T) => void;
  /** Empty-state placeholder text. Default "(no items)". */
  empty?: string;
}
export class SelectList<T = string> extends Widget {
  constructor(
    items: ReadSignal<SelectListItem<T>[]>,
    current: ReadSignal<T | null>,
    opts: SelectListOpts<T> = {},
  ) {
    super("ul");
    this.set("margin", "0");
    this.set("list-style", "none");
    this.p(0);
    this.size(16);
    type Row = SelectListItem<T> & { readonly empty?: true };
    const rows = computed<Row[]>(() => {
      const list = items.get();
      if (list.length) return list;
      return [{ id: null as unknown as T, label: opts.empty ?? "(no items)", empty: true }];
    });
    each<Row>(
      rows,
      (item) => {
        if (item.empty) {
          return new Box()
            .italic()
            .color(fg(0.5))
            .padX(10)
            .padY(3)
            .align("center")
            .text(item.label);
        }
        const row = new Box()
          .flexRow()
          .gap(6)
          .padX(10)
          .padY(3)
          .cursor("pointer")
          .color(fg(0.85))
          .ellipsis()
          .hover((s) => s.bg(accent(0.1)))
          .selected(
            computed(() => current.get() === item.id),
            (s) => s.bg(accent(0.28)).color(fg(1)),
          )
          .onClick(() => opts.onChange?.(item.id));
        if (item.leading) row.child(item.leading);
        row.child(new Span(item.label).ellipsis());
        return row;
      },
      this,
    );
  }
}

// Hierarchical view — renders the OS tree look directly (no wrapped custom
// element; the classic `<yore-tree>` chrome this once wrapped is retired).
// Data-driven, imperative like the classic element: `.nodes()`/`.expanded()`/
// `.value()` mutate internal state and fully re-render (matching the classic
// component's own re-render-on-mutation contract — no reactive signals
// inside Tree itself, so callers keep driving it the same way: wrap the
// calls in an `effect()` at the call site, as every consumer already does).
export interface TreeNode {
  id: string;
  label: string;
  icon?: string;
  count?: number;
  children?: TreeNode[];
}
/** Every branch id (nodes with children) in a TreeNode forest, depth-first —
 *  the "expand all" recipe (server's Files panel). */
export function treeBranchIds(nodes: TreeNode[]): string[] {
  const out: string[] = [];
  for (const n of nodes) {
    if (n.children) {
      out.push(n.id);
      out.push(...treeBranchIds(n.children));
    }
  }
  return out;
}

type TreeDropTarget = string | null | undefined; // undefined = invalid drop

class TreeRow extends Box {
  constructor(expanded: boolean | null, draggable: boolean) {
    super();
    this.node.setAttribute("role", "treeitem");
    if (expanded != null) this.node.setAttribute("aria-expanded", expanded ? "true" : "false");
    if (draggable) this.node.setAttribute("draggable", "true");
  }
  dropTarget(on: boolean): this {
    this.node.classList.toggle("is-drop-target", on);
    return this;
  }
}

export class Tree extends Widget {
  private _nodes: TreeNode[] = [];
  private _expanded = new Set<string>();
  private _value: string | null = null;
  private _dndEnabled = false;
  private _dragId: string | null = null;
  private _rowEls = new Map<string, TreeRow>();
  private _selectCbs: Array<(id: string, kind: "branch" | "leaf") => void> = [];
  private _toggleCbs: Array<(id: string, expanded: boolean) => void> = [];
  private _contextCbs: Array<(d: { kind: string; id: string; x: number; y: number }) => void> = [];
  private _moveCbs: Array<(sourceId: string, targetId: string | null) => void> = [];

  constructor() {
    super("div");
    this.set("display", "block")
      .set("overflow", "auto")
      // Trees are folder/nav rails (filer/weave/internals) — narrow by
      // nature, so use the smaller 10px scrollbar (js/base-sheet.js's
      // SCROLLBAR_CSS).
      .thinScrollbar()
      .font("'VT323', monospace")
      .size(14)
      .noSelect();
    this.node.setAttribute("role", "tree");
    this.node.setAttribute("tabindex", "0");
    this.own(
      listenDelegated(this.node, "click", (t, e) => {
        const id = t.dataOf('[role="treeitem"][data-id]', "id");
        if (id == null) return;
        const node = this._find(id);
        if (!node) return;
        const isBranch = Array.isArray(node.children);
        e.stopPropagation();
        this.value(node.id);
        for (const fn of this._selectCbs) fn(node.id, isBranch ? "branch" : "leaf");
        // Auto-expand a collapsed branch when its label is clicked — the
        // user's intent is "show me what's in here", same as Finder.
        if (isBranch && !this._expanded.has(node.id)) this._toggle(node);
      }),
    );
    this.own(
      listenDelegated(this.node, "contextmenu", (t, e) => {
        const id = t.dataOf('[role="treeitem"][data-id]', "id");
        const node = id ? this._find(id) : null;
        e.preventDefault();
        const detail = {
          id: node ? node.id : "",
          node,
          kind: node ? (Array.isArray(node.children) ? "branch" : "leaf") : "root",
          x: e.x,
          y: e.y,
        };
        for (const fn of this._contextCbs) fn(detail);
      }),
    );
    // Row drag start/end are delegated to the container (the events bubble) —
    // the dragged row is resolved from the composed path, no per-row listeners.
    this.own(
      listenDragDelegated(this.node, "dragstart", (t, e) => {
        if (!this._dndEnabled) return;
        const id = t.dataOf('[role="treeitem"][data-id]', "id");
        if (id == null) return;
        this._dragId = id;
        e.data.setEffectAllowed("move");
        e.data.setData("text/plain", id);
      }),
    );
    this.own(
      listenDragDelegated(this.node, "dragend", () => {
        this._dragId = null;
        this._clearDrop();
      }),
    );
    this.own(
      listenDragDelegated(this.node, "dragover", (t, e) => {
        if (!this._dndEnabled || this._dragId == null) return;
        const target = this._dropTarget(t.dataOf('[role="treeitem"][data-id]', "id"));
        if (target === undefined) return; // invalid → no drop here
        e.preventDefault();
        e.data.setDropEffect("move");
        this._highlightDrop(target);
      }),
    );
    this.own(
      listenDragDelegated(this.node, "dragleave", (_t, e) => {
        if (!e.relatedInside()) this._clearDrop();
      }),
    );
    this.own(
      listenDragDelegated(this.node, "drop", (t, e) => {
        if (!this._dndEnabled || this._dragId == null) return;
        const target = this._dropTarget(t.dataOf('[role="treeitem"][data-id]', "id"));
        this._clearDrop();
        const source = this._dragId;
        this._dragId = null;
        if (target === undefined) return;
        e.preventDefault();
        for (const fn of this._moveCbs) fn(source, target);
      }),
    );
    this._render();
  }

  private _find(id: string, nodes: TreeNode[] = this._nodes): TreeNode | null {
    for (const n of nodes) {
      if (n.id === id) return n;
      if (Array.isArray(n.children)) {
        const hit = this._find(id, n.children);
        if (hit) return hit;
      }
    }
    return null;
  }

  nodes(nodes: TreeNode[]): this {
    this._nodes = nodes;
    this._render();
    return this;
  }
  expanded(ids: Iterable<string>): this {
    this._expanded = new Set(ids);
    this._render();
    return this;
  }
  /** Select a node (null clears the selection). */
  value(id: string | null): this {
    const next = id == null ? null : String(id);
    if (this._value === next) return this;
    this._value = next;
    this._render();
    return this;
  }
  /** Enable drag-drop moves (pair with onMove). */
  dnd(): this {
    this._dndEnabled = true;
    this._render();
    return this;
  }
  /** Programmatically expand one branch by id — reveal a just-created leaf's
   *  ancestors without clobbering the user's other expand/collapse state
   *  (Internals' Registry "New Key" flow). */
  expand(id: string): this {
    if (this._expanded.has(id)) return this;
    this._expanded.add(id);
    this._render();
    return this;
  }
  private collapse(id: string): void {
    if (!this._expanded.has(id)) return;
    this._expanded.delete(id);
    this._render();
  }
  onSelect(fn: (id: string, kind: "branch" | "leaf") => void): this {
    this._selectCbs.push(fn);
    return this;
  }
  onToggle(fn: (id: string, expanded: boolean) => void): this {
    this._toggleCbs.push(fn);
    return this;
  }
  /** Right-click on a row (or the empty space below — kind "empty"). */
  onContext(fn: (d: { kind: string; id: string; x: number; y: number }) => void): this {
    this._contextCbs.push(fn);
    return this;
  }
  /** A dnd drop: source node onto a target branch (null = the root). */
  onMove(fn: (sourceId: string, targetId: string | null) => void): this {
    this._moveCbs.push(fn);
    return this;
  }
  /** Keyboard on the focused tree (Delete/F2/Enter shortcuts acting on the
   *  current selection) — receives the key and a preventDefault. */
  onKeys(fn: (key: string, preventDefault: () => void) => void): this {
    return this.own(
      listen(this.node, "keydown", (e) => {
        const ke = e as Event & { key: string };
        fn(ke.key, () => e.preventDefault());
      }),
    );
  }

  private _toggle(node: TreeNode): void {
    const willExpand = !this._expanded.has(node.id);
    if (willExpand) this._expanded.add(node.id);
    else this._expanded.delete(node.id);
    this._render();
    for (const fn of this._toggleCbs) fn(node.id, willExpand);
  }

  // The folder a drop would land in, given the row under the cursor (or
  // null): a branch id, null for the root background, or undefined when
  // invalid (onto a leaf, or onto the dragged node itself / its subtree).
  private _dropTarget(id: string | null): TreeDropTarget {
    if (!id) return null; // background → root
    const node = this._find(id);
    if (!node || !Array.isArray(node.children)) return undefined; // leaf
    if (this._dragId != null && (id === this._dragId || id.startsWith(this._dragId + "/"))) {
      return undefined; // self/descendant
    }
    return id;
  }
  private _highlightDrop(target: TreeDropTarget): void {
    this._clearDrop();
    if (target == null) {
      this.node.classList.toggle("is-drop-root", true);
      return;
    }
    this._rowEls.get(target)?.dropTarget(true);
  }
  private _clearDrop(): void {
    this.node.classList.toggle("is-drop-root", false);
    for (const row of this._rowEls.values()) row.dropTarget(false);
  }

  private _render(): void {
    this.clearChildren();
    this._rowEls.clear();
    this._renderNodes(this._nodes, 0);
  }
  private _renderNodes(nodes: TreeNode[], depth: number): void {
    for (const node of nodes) {
      const isBranch = Array.isArray(node.children);
      const row = this._buildRow(node, depth, isBranch);
      this.appendWidget(row);
      this._rowEls.set(node.id, row);
      if (isBranch && this._expanded.has(node.id)) {
        this._renderNodes(node.children as TreeNode[], depth + 1);
      }
    }
  }
  private _buildRow(node: TreeNode, depth: number, isBranch: boolean): TreeRow {
    const row = new TreeRow(isBranch ? this._expanded.has(node.id) : null, this._dndEnabled)
      .flexRow()
      .gap(4)
      .padY(1)
      .padL(4 + depth * 12)
      .padR(4)
      .cursor("pointer")
      .id(node.id)
      .hover((s) => s.bg(accent(0.08)))
      .selected(
        computed(() => node.id === this._value),
        (s) => s.bg(accent(0.22)),
      );
    if (isBranch) {
      const isOpen = this._expanded.has(node.id);
      const twist = new Icon(isOpen ? "chevron-down" : "chevron-right")
        .w(14)
        .h(14)
        .flex("0 0 14px")
        .opacity(0.7)
        .hover((s) => s.opacity(1))
        .onClick((event) => {
          event.consume();
          this._toggle(node);
        });
      row.child(twist);
    } else {
      row.child(new Span().w(14).h(14).flex("0 0 14px"));
    }

    if (node.icon) {
      row.child(new Icon(node.icon.replace(/^px-/, "")).w(16).h(16).flex("0 0 16px"));
    }

    row.child(
      new Span()
        .text(node.label || "")
        .flex("1 1 auto")
        .minW(0)
        .ellipsis()
        .weight(isBranch ? 600 : 400),
    );

    if (node.count != null) {
      row.child(
        new Span()
          .text(`(${node.count})`)
          .opacity(0.55)
          .size(12)
          .mL(2)
          .tabularNums()
          .flex("0 0 auto"),
      );
    }

    return row;
  }
}

// A sortable, resizable data grid. TanStack remains the private headless state
// engine (sort, column widths/order, persistence); the retained view is made
// entirely from the Table/TableRow/TableCell/Box/Icon widgets above. DataTable
// is the only public surface — callers do not know or care which state engine
// drives it, and no table-specific stylesheet is adopted into app roots.
//
// Declarative: `.columns([...])` + `.data(rows)` (or `.bindData(signal)` to
// track a reactive list). Row interaction reports VALUES, not DOM
// (`onRowClick`/`onRowDblClick` get the row + index + a plain click-info
// record, never a `<tr>`), matching the toolkit's "no held references"
// contract. `.rowClass(fn)` is the `.is-selected` seam — drive it from a
// selection Set/computed. A column's `cell` may return a Widget, string, or
// number, so rendered cells use ordinary retained-widget ownership.
export interface DataTableColumn<T> {
  readonly id: string;
  readonly header: string;
  readonly accessor: (row: T) => string | number;
  /** Custom cell content. The engine's default when omitted is the accessor
   *  value, stringified. */
  readonly cell?: (row: T) => string | number | Widget;
  readonly sortable?: boolean;
  readonly resizable?: boolean;
  readonly width?: number;
  readonly minWidth?: number;
  readonly align?: "left" | "right" | "center";
}
export interface DataTableRowClickInfo {
  readonly shift: boolean;
  readonly ctrlOrMeta: boolean;
}

class DataTableRow extends TableRow {
  classes(value: string | null): this {
    if (!value) return this;
    for (const name of value.split(/\s+/)) if (name) this.node.classList.add(name);
    return this;
  }
  onDataClick(fn: (info: DataTableRowClickInfo) => void): this {
    return this.own(
      listen(this.node, "click", (event) => {
        const mouse = event as MouseEvent;
        fn({ shift: mouse.shiftKey, ctrlOrMeta: mouse.ctrlKey || mouse.metaKey });
      }),
    );
  }
}

export class DataTable<T = unknown> extends Widget {
  private readonly model: TableGridModel<T>;
  private columnsValue: ReadonlyArray<DataTableColumn<T>> = [];
  private rowClassFn: ((row: T, i: number) => string | null) | null = null;
  private renderedTable: Table | null = null;
  private onRowClickFn: ((row: T, index: number, info: DataTableRowClickInfo) => void) | null =
    null;
  private onRowDblClickFn: ((row: T, index: number) => void) | null = null;

  constructor() {
    super("div");
    this.grow().minW(0).minH(0).scroll().relative();
    this.model = new TableGridModel<T>(() => this.renderTable());
    this.own(() => this.renderedTable?.dispose());
  }
  /** Column definitions (the engine's declarative `setColumns`). */
  columns(cols: ReadonlyArray<DataTableColumn<T>>): this {
    this.columnsValue = cols;
    this.model.setColumns(cols);
    return this;
  }
  /** Row data (imperative — call again to replace). */
  data(rows: readonly T[]): this {
    this.model.setData(rows);
    return this;
  }
  /** Track a reactive row list — re-sets `data` whenever the signal changes. */
  bindData(src: ReadSignal<T[]>): this {
    return this.own(
      effect(() => {
        this.model.setData(src.get());
      }),
    );
  }
  /** localStorage column-state key (sort/widths/order) — the engine's
   *  `setPersist`. */
  persist(key: string): this {
    this.model.setPersist(key);
    return this;
  }
  /** Per-row extra class — the `.is-selected` seam. Called with the row's
   *  original value + its rendered index. */
  rowClass(fn: (row: T, i: number) => string | null): this {
    this.rowClassFn = fn;
    this.renderTable();
    return this;
  }
  onRowClick(fn: (row: T, index: number, info: DataTableRowClickInfo) => void): this {
    this.onRowClickFn = fn;
    return this;
  }
  onRowDblClick(fn: (row: T, index: number) => void): this {
    this.onRowDblClickFn = fn;
    return this;
  }
  /** Force a re-render without changing data (e.g. after mutating rowClass
   *  inputs out-of-band). */
  refresh(): this {
    this.renderTable();
    return this;
  }
  /** Currently visible rows in their sorted on-screen order. Values only;
   *  table rows remain private to the widget. */
  visibleRows(): T[] {
    return this.model.visibleRows();
  }

  private headerCell(header: TableGridModelHeader, width: Signal<number>): TableHeaderCell {
    const cell = new TableHeaderCell(header.label)
      .sticky()
      .z(1)
      .w(width.get())
      .weight(600)
      .align("left")
      .padY(2)
      .padX(10)
      .bg(`color-mix(in srgb, ${accent()} 12%, ${bgWindow()})`)
      .color(fg(0.95))
      .borderBottom(accent(0.4))
      .noSelect()
      .ellipsis()
      .boxBorder()
      .bindStyle(
        "width",
        computed(() => `${width.get()}px`),
      )
      .reorderItem(header.id);

    const spec = this.columnsValue.find((column) => column.id === header.id);
    if (spec?.align) cell.align(spec.align);
    if (header.sortable) {
      cell
        .cursor("pointer")
        .hover((style) => style.bg(`color-mix(in srgb, ${accent()} 22%, ${bgWindow()})`))
        .onClick(() => this.model.toggleSorting(header.id));
      if (header.sorted) {
        cell.child(
          new Icon(header.sorted === "asc" ? "chevron-up-2" : "chevron-down-2")
            .display("inline")
            .mL(4)
            .w(12)
            .h(12)
            .vAlign("middle")
            .opacity(0.85),
        );
      }
    }

    if (header.resizable) {
      let startWidth = header.width;
      const handle = new Box()
        .absolute()
        .top(0)
        .right(0)
        .w(6)
        .h("100%")
        .cursor("col-resize")
        .noSelect()
        .touchAction("none")
        .bg("transparent")
        .hover((style) => style.bg(accent(0.5)))
        .noDrag()
        .onPointerPress((event) => {
          event.preventDefault();
          event.consume();
        })
        .onClick((event) => event.consume())
        .draggable({
          axis: "x",
          onStart: () => {
            startWidth = width.get();
          },
          onMove: ({ dx }) => {
            width.set(this.model.resizeColumn(header.id, startWidth + dx, false));
          },
          onEnd: ({ dx }) => {
            const next = this.model.resizeColumn(header.id, startWidth + dx, false);
            width.set(next);
            this.model.resizeColumn(header.id, next, true);
          },
        });
      cell.child(handle);
    }
    return cell;
  }

  private renderTable(): void {
    this.renderedTable?.dispose();
    this.renderedTable = null;
    this.clearChildren();

    const headers = this.model.headers();
    if (headers.length === 0) return;
    const widths = new Map(headers.map((header) => [header.id, signal(header.width)]));
    const headRow = new TableRow().reorderable({
      axis: "x",
      onReorder: (source, target, after) => this.model.reorderColumn(source, target, after),
    });
    for (const header of headers) {
      const width = widths.get(header.id);
      if (width) headRow.child(this.headerCell(header, width));
    }

    const head = new TableHead().child(headRow);
    const body = new TableBody();
    const specs = new Map(this.columnsValue.map((column) => [column.id, column]));
    const rows = this.model.rows();
    for (let index = 0; index < rows.length; index++) {
      const rowValue = rows[index];
      const className = this.rowClassFn?.(rowValue.original, index) ?? null;
      const selected = className?.split(/\s+/).includes("is-selected") ?? false;
      const row = new DataTableRow()
        .classes(className)
        .borderBottom(accent(0.12))
        .when(index % 2 === 0, (value) => value.bg(accent(0.04)))
        .hover((style) => style.bg(accent(0.1)).cursor("pointer"))
        .selected(signal(selected), (style) => style.bg(accent(0.22)))
        .onDataClick((info) => this.onRowClickFn?.(rowValue.original, index, info))
        .onDoubleClick(() => this.onRowDblClickFn?.(rowValue.original, index));

      for (const cellValue of rowValue.cells) {
        const spec = specs.get(cellValue.columnId);
        const width = widths.get(cellValue.columnId);
        if (!spec || !width) continue;
        const cell = new TableCell()
          .w(width.get())
          .padY(4)
          .padX(10)
          .vAlign("middle")
          .ellipsis()
          .boxBorder()
          .bindStyle(
            "width",
            computed(() => `${width.get()}px`),
          );
        if (spec.align) cell.align(spec.align);
        const content = spec.cell?.(cellValue.row) ?? spec.accessor(cellValue.row);
        if (content instanceof Widget) cell.child(content);
        else cell.text(String(content ?? ""));
        row.child(cell);
      }
      body.child(row);
    }

    const table = new Table()
      .wFull()
      .borderCollapse()
      .fixedLayout()
      .font("'VT323', monospace")
      .size(15)
      .color(fg(0.9))
      .children([head, body]);
    this.renderedTable = table;
    this.appendWidget(table);
  }
}

/** Per-tile interaction hooks, forwarded to icon-tile.js's `wireTileBehaviors`
 *  (click-selects, dblclick-opens, right-click-selects-then-menus, mobile
 *  single-tap-opens). */
export interface IconGridTileOptions {
  readonly id: string;
  readonly selected?: boolean;
  readonly selectable?: boolean;
  readonly onOpen?: () => void;
  readonly onContext?: (point: { readonly x: number; readonly y: number }) => void;
}

export interface IconGridKeyInput {
  readonly key: string;
  readonly metaKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly altKey?: boolean;
  readonly shiftKey?: boolean;
}

// The icon-tile GRID CONTAINER, as a toolkit widget — shell-migration epic
// #420, picker-family PR-A1. This is the spine `js/folder-view.js`'s icon
// mode sits on (consumed by both the file picker and Filer), and any future
// toolkit app that wants an icon grid.
//
// It owns container-level deselect-on-empty-click and wraps
// js/icon-tile.js's rubber-band marquee selection (`wireMarquee`) —
// plus the shared `.yore-tile-rename` micro-sheet (`iconTileSheet()`, adopted verbatim — see
// `adoptIconTileMicroSheet` above). Tile content is an owned Widget; native
// hit testing and events remain private to IconGrid.
//
// The free-positioned desktop is NOT a consumer of this widget — its icons
// sit at arbitrary x/y (not a grid container), so it stays on icon-tile.js's
// exported `wire*` helpers directly, exactly as before (see icon-tile.js's
// own header + CLAUDE.md's Icons/Desktop sections). IconGrid is for a REAL
// grid: a container that lays tiles out in rows/columns and clips/scrolls.
export class IconGrid extends Widget {
  private readonly _tiles = new Map<HTMLElement, { id: string; selectable: boolean }>();
  private readonly _selectionCbs: Array<(ids: ReadonlySet<string>) => void> = [];
  private readonly _arrowNav: (input: IconGridKeyInput) => boolean;
  private _lastSelection = new Set<string>();

  constructor() {
    super("yore-icon-grid");
    this.grow().minH(0).relative();
    this.colsAutoFill(80).gap(8).p(10).alignContent("start").justify("start").scrollY();
    // The faint 10px grid-line background wash — CSS-only (a two-layer
    // linear-gradient), no fluent equivalent, so `.set()` (protected on
    // Widget, reachable from a subclass) carries it verbatim.
    this.set(
      "background-image",
      "linear-gradient(to right, rgb(var(--c-accent) / 0.02) 1px, transparent 1px), " +
        "linear-gradient(to bottom, rgb(var(--c-accent) / 0.02) 1px, transparent 1px)",
    );
    this.set("background-size", "10px 10px");
    const ro = new ResizeObserver(() => {
      if (adoptIconTileMicroSheet(this.node)) ro.disconnect();
    });
    ro.observe(this.node);
    this.disposers.push(() => ro.disconnect());
    this.own(
      wireMarquee({
        trigger: this.node,
        appendTo: this.node,
        getTiles: () => this._tileElements(),
        shouldStart: (e: Event) => this._tileInPath(e.composedPath()) === null,
        containment: this.node,
        scrollContainer: this.node,
      }),
    );
    this._arrowNav = arrowKeyTileNav({
      getTiles: () => this._tileElements(),
    });
    this.own(
      listen(this.node, "click", (event) => {
        if (!this._tileInPath(event.composedPath())) {
          for (const tile of this._tiles.keys()) tile.classList.remove("is-selected");
        }
        this._emitSelection();
      }),
    );
    this.own(listen(this.node, "pointerup", () => this._emitSelection()));
  }

  /** Append and own one tile Widget under a stable value identity. */
  tile(content: Widget, opts: IconGridTileOptions): this {
    this.child(content);
    const node = this.node.lastElementChild as HTMLElement;
    node.classList.toggle("is-selected", opts.selected === true);
    this._tiles.set(node, { id: opts.id, selectable: opts.selectable !== false });
    wireTileBehaviors(node, this.node, {
      onOpen: opts.onOpen,
      onContextMenu: (event) => {
        this._emitSelection();
        opts.onContext?.({ x: event.clientX, y: event.clientY });
      },
    });
    this._lastSelection = this._selection();
    return this;
  }

  private _tileElements(): HTMLElement[] {
    return [...this._tiles.keys()];
  }

  private _tileInPath(path: readonly EventTarget[]): HTMLElement | null {
    for (const tile of this._tiles.keys()) {
      if (path.includes(tile)) return tile;
    }
    return null;
  }

  private _selection(): Set<string> {
    const selected = new Set<string>();
    for (const [tile, item] of this._tiles) {
      if (item.selectable && tile.classList.contains("is-selected")) selected.add(item.id);
    }
    return selected;
  }

  private _emitSelection(): void {
    const selected = this._selection();
    const unchanged =
      selected.size === this._lastSelection.size &&
      [...selected].every((id) => this._lastSelection.has(id));
    if (unchanged) return;
    this._lastSelection = selected;
    for (const fn of this._selectionCbs) fn(new Set(selected));
  }

  /** Report selected ids after click, context, marquee, or keyboard navigation. */
  onSelectionChange(fn: (ids: ReadonlySet<string>) => void): this {
    this._selectionCbs.push(fn);
    return this;
  }

  /** Route a finite key value into IconGrid's private spatial navigation. */
  handleKey(input: IconGridKeyInput): boolean {
    const consumed = this._arrowNav(input);
    if (consumed) this._emitSelection();
    return consumed;
  }

  /** Context activation on the grid background, excluding owned tiles. */
  onEmptyContextMenu(fn: (point: { readonly x: number; readonly y: number }) => void): this {
    return this.own(
      listen(this.node, "contextmenu", (event) => {
        if (this._tileInPath(event.composedPath())) return;
        event.preventDefault();
        event.stopPropagation();
        const pointer = event as MouseEvent;
        fn({ x: pointer.clientX, y: pointer.clientY });
      }),
    );
  }

  /** Remove all tile children and their value identities. Marquee and
   *  keyboard navigation query the owned tile map, so repopulation needs no
   *  rewiring. */
  clear(): this {
    this.node.replaceChildren();
    this._tiles.clear();
    this._lastSelection.clear();
    return this;
  }
}

// A two-pane split with a draggable hairline divider — the OS splitter recipe
// (1px fg-.18 line, accent wash on hover/drag, a ±4px invisible grab strip)
// that surf and weave previously hand-rolled per app. Two sizing modes:
//   px:    pane A keeps a fixed pixel basis; a drag writes flex "0 0 <px>px" +
//          width, clamped to [min, max]. Persisted under the SAME
//          "yore-splitter.<persistKey>" localStorage key js/splitter.js uses,
//          so widths saved by the classic apps carry over.
//   ratio: pane A takes a fraction of the SplitView's own width (flex basis
//          %), pane B the remainder; the fraction is clamped to [min, max]
//          and persisted under the RAW persistKey. Pane A's resting flex
//          (1 1 0) lives in the component sheet so clearing the inline value
//          (hideB) falls back to it — the layering weave's classic sheet used.
// Axis: "x" (default) lays panes side-by-side with a vertical col-resize
// divider; "y" stacks them with a horizontal row-resize divider (scribe's
// editor/REPL split — the one caller so far that isn't a left/right rail).
// Collapsible sides: bindShowA/bindShowB hide the pane + divider together.
// The divider is a 1px visual rule inside a 9px hit target whose negative
// margins keep layout spacing unchanged. Rest/hover/active colors are normal
// fluent background refinements; no caller-visible selector is involved.

export interface SplitViewOpts {
  mode?: "px" | "ratio";
  axis?: "x" | "y";
  persistKey?: string;
  min?: number;
  max?: number;
  defaultRatio?: number;
  /** px mode only: the initial fixed-pane width (px) before any persisted
   *  drag exists — the analogue of `defaultRatio` for ratio mode. Without
   *  it, an unpersisted px split has no basis and falls back to the pane's
   *  own `flex: 1 1 0` (an even split), which is wrong for a genuinely
   *  fixed-width rail (a caller porting a classic `flex("0 0 200px")`
   *  sidebar — machines' VM list). */
  defaultPx?: number;
  /** Divider thickness in px (default 1). */
  dividerPx?: number;
  /** Divider resting border color (default `accent(0.3)` — matches the other
   *  chrome separators, e.g. Toolbar's borderBottom). */
  dividerColor?: string;
  /** Divider hover/drag border color (default `accent(0.6)`). */
  dividerHoverColor?: string;
  /** px mode only: which pane carries the fixed px basis (default "a" — the
   *  near/left/top pane, a left rail). Pass "b" for a fixed RIGHT/bottom
   *  panel (a toggleable sidebar like scribe's Dictionary pane) whose
   *  neighbor should fill the remainder instead. */
  fixedPane?: "a" | "b";
}
class SplitDivider extends Box {
  dragging(on: boolean): this {
    this.node.classList.toggle("is-dragging", on);
    return this;
  }
}
export class SplitView extends Box {
  private readonly paneA: Widget;
  private readonly paneB: Widget;
  private readonly divider: SplitDivider;
  private readonly mode: "px" | "ratio";
  private readonly axis: "x" | "y";
  private readonly sizeOpts: SplitViewOpts;

  constructor(a: Widget, b: Widget, opts: SplitViewOpts = {}) {
    super();
    this.paneA = a;
    this.paneB = b;
    this.mode = opts.mode ?? "px";
    this.axis = opts.axis ?? "x";
    this.sizeOpts = opts;
    if (this.axis === "x") this.flexRow().items("stretch");
    else this.flexCol().items("stretch");
    const divColor = opts.dividerColor ?? accent(0.3);
    const divHover = opts.dividerHoverColor ?? accent(0.6);
    const divPx = opts.dividerPx ?? 1;
    const line = (color: string) =>
      this.axis === "x"
        ? `linear-gradient(to right, transparent 0 4px, ${color} 4px ${4 + divPx}px, transparent ${4 + divPx}px)`
        : `linear-gradient(to bottom, transparent 0 4px, ${color} 4px ${4 + divPx}px, transparent ${4 + divPx}px)`;
    this.divider = new SplitDivider()
      .flexNone()
      .relative()
      .z(1)
      .bg(line(divColor))
      .hover((d) => d.bg(line(divHover)))
      .active((d) => d.bg(line(divHover)));
    if (this.axis === "x") {
      this.divider
        .w(divPx + 8)
        .mL(-4)
        .mR(-4)
        .cursor("col-resize");
    } else {
      this.divider
        .h(divPx + 8)
        .mY(-4)
        .cursor("row-resize");
    }
    if (this.mode === "ratio") {
      // "1 1 0" (equal-ish, growable) lives in the class as the pre-ratio
      // resting look; apply the real stored/default ratio ("0 0 X%", fixed)
      // immediately too, so an always-visible ratio split (no bindShowB —
      // scribe's editor/REPL split) gets the correct basis from first paint,
      // not just callers that pair ratio mode with a collapsible pane B
      // (whose bindShowB effect applies it a tick later, redundantly but
      // harmlessly, since it runs synchronously right after construction).
      a.flex("1 1 0");
      this.applyRatio(this.storedRatio());
    } else {
      this.applyPx(this.storedPx());
    }
    this.child(a).child(this.divider).child(b);
    this.wireDrag();
  }

  private storedPx(): number | null {
    const { persistKey, min, max, defaultPx } = this.sizeOpts;
    const clamp = (px: number) => Math.min(max ?? Infinity, Math.max(min ?? 0, px));
    if (persistKey) {
      try {
        const raw = localStorage.getItem("yore-splitter." + persistKey);
        const px = raw != null ? parseFloat(raw) : NaN;
        if (Number.isFinite(px)) return clamp(px);
      } catch {
        /* fall through to defaultPx */
      }
    }
    return defaultPx != null ? clamp(defaultPx) : null;
  }
  /** The persisted pane-A fraction (ratio mode), clamped; defaultRatio/0.5
   *  when unset. Callers re-apply it when un-collapsing pane B. */
  storedRatio(): number {
    const { persistKey, defaultRatio } = this.sizeOpts;
    try {
      const raw = persistKey ? localStorage.getItem(persistKey) : null;
      const r = raw != null ? parseFloat(raw) : NaN;
      return Number.isFinite(r) ? this.clampRatio(r) : (defaultRatio ?? 0.5);
    } catch {
      return defaultRatio ?? 0.5;
    }
  }
  private clampRatio(r: number): number {
    const { min, max } = this.sizeOpts;
    return Math.min(max ?? 1, Math.max(min ?? 0, r));
  }
  // Size application goes THROUGH the widget layer (flex()/w()/unset()),
  // never el.style directly: pane A's own fluent styles live in its _base
  // map, and any later set()/bindVisible flush re-applies that whole map —
  // a raw el.style write would be silently clobbered by the next flush.
  // (Found the hard way: a px SplitView whose pane A used bindShowA lost
  // its PERSISTED width on reload — the visibility effect's first flush
  // restored the pane's declared default over the restored width.)
  private fixedPane(): Widget {
    return this.sizeOpts.fixedPane === "b" ? this.paneB : this.paneA;
  }
  private applyPx(px: number | null): void {
    if (px == null) return;
    const pane = this.fixedPane();
    pane.flex(`0 0 ${px}px`);
    if (this.axis === "x") pane.w(px);
    else pane.h(px);
  }
  /** Set pane A's fraction of the row (over the sheet default). */
  applyRatio(r: number): void {
    this.paneA.flex(`0 0 ${(this.clampRatio(r) * 100).toFixed(2)}%`);
  }
  /** Drop the split — pane A falls back to the sheet's flex 1 1 0. */
  clearRatio(): void {
    this.paneA.unset("flex");
  }

  /** Collapse pane A (a toggleable rail): hides it and the divider. */
  bindShowA(src: ReadSignal<boolean>): this {
    this.paneA.bindVisible(src);
    this.divider.bindVisible(src);
    return this;
  }
  /** Collapse pane B (a toggleable preview). In ratio mode, showing re-applies
   *  the stored fraction and hiding clears it so pane A retakes the row.
   *  Visibility goes through paneB.bindVisible so an inline base display
   *  (e.g. flexCol's `flex`) is restored on show, not dropped to the tag
   *  default. */
  bindShowB(src: ReadSignal<boolean>): this {
    this.paneB.bindVisible(src);
    this.divider.bindVisible(src);
    if (this.mode === "ratio") {
      this.disposers.push(
        effect(() => {
          if (src.get()) this.applyRatio(this.storedRatio());
          else this.clearRatio();
        }),
      );
    }
    return this;
  }

  private paneASize(): number {
    const r = this.paneA.rect();
    return this.axis === "x" ? r.width : r.height;
  }
  private fixedPaneSize(): number {
    const r = this.fixedPane().rect();
    return this.axis === "x" ? r.width : r.height;
  }
  private ownSize(): number {
    const r = this.rect();
    return this.axis === "x" ? r.width : r.height;
  }

  private persist(): void {
    const { persistKey } = this.sizeOpts;
    if (!persistKey) return;
    try {
      if (this.mode === "px") {
        localStorage.setItem("yore-splitter." + persistKey, String(this.fixedPaneSize()));
      } else {
        localStorage.setItem(persistKey, this.currentRatio().toFixed(4));
      }
    } catch {
      /* preference just won't persist */
    }
  }
  private currentRatio(): number {
    const total = this.ownSize();
    if (total <= 0) return this.storedRatio();
    return this.clampRatio(this.paneASize() / total);
  }

  private wireDrag(): void {
    // When the FIXED pane is B (a right/bottom panel), dragging the divider
    // toward the far edge should GROW it — the opposite sign from A, whose
    // near edge tracks the pointer directly.
    const sign = this.sizeOpts.fixedPane === "b" ? -1 : 1;
    let startSize = 0;
    this.divider.draggable({
      axis: this.axis,
      onStart: () => {
        startSize = this.mode === "px" ? this.fixedPaneSize() : this.paneASize();
        this.divider.dragging(true);
      },
      onMove: (info) => {
        const delta = this.axis === "x" ? info.dx : info.dy;
        const px = startSize + sign * delta;
        if (this.mode === "px") {
          const { min, max } = this.sizeOpts;
          this.applyPx(Math.min(max ?? Infinity, Math.max(min ?? 0, px)));
        } else {
          const total = this.ownSize();
          if (total > 0) this.applyRatio(px / total);
        }
      },
      onEnd: () => {
        this.divider.dragging(false);
        this.persist();
      },
    });
  }
}

export interface ListDetailOpts extends SplitViewOpts {
  /** Optional widget above the list pane (e.g. a SearchField/Toolbar). */
  listHeader?: Widget;
  /** Optional widget above the detail pane (e.g. a title/actions row). */
  detailHeader?: Widget;
  /** Tint the detail pane's background (default `accent(0.04)`) — pass `"none"`
   *  for a bare pane when the detail widget paints its own bg (e.g. a
   *  DataTable). */
  detailBg?: string | "none";
}

/** Master/detail frame: a resizable `SplitView` (pane A = a caller-supplied
 *  list/table/tree, pane B = a caller-supplied detail region) with the
 *  OS-standard framing — a divider, minW/minH(0) so both panes scroll instead
 *  of blowing out the window, and an accent-tinted detail pane so the split
 *  reads as list-vs-detail at a glance. Defaults to a proportional `ratio`
 *  split with the list pane at 35% (applied from first paint) — pass a
 *  `persistKey` to remember a drag, or `mode: "px"` + a stored width for a
 *  fixed-width master list. Replaces hand-rolled master/detail panes
 *  (internals' `detailSplit` CSS-grid Box, machines' fixed `flex("0 0 200px")`
 *  sidebar) — any app pairing a list with a detail view should use this. */
export class ListDetail extends SplitView {
  constructor(list: Widget, detail: Widget, opts: ListDetailOpts = {}) {
    const { listHeader, detailHeader, detailBg, ...splitOpts } = opts;

    const listPane = new Box().flexCol().minW(0).minH(0).grow();
    if (listHeader) listPane.child(listHeader);
    listPane.child(list.grow().minH(0));

    const detailPane = new Box().flexCol().minW(0).minH(0).grow();
    if (detailBg !== "none") detailPane.bg(detailBg ?? accent(0.04));
    if (detailHeader) detailPane.child(detailHeader);
    detailPane.child(detail.grow().minH(0));

    super(listPane, detailPane, { mode: "ratio", defaultRatio: 0.35, ...splitOpts });
  }
}

// The chromeless statusbar toggle button (surf's sidebar eye, weave's pages/
// preview toggles): a bare icon that tints accent while pressed, with
// aria-pressed and swap-on-state tooltips. Clicking flips the signal.
export class StatusToggle extends Widget {
  constructor(
    pressed: Signal<boolean>,
    opts: { icon: string | ((on: boolean) => string); tipOn: string; tipOff: string },
  ) {
    super("button");
    this.node.setAttribute("type", "button");
    this.inlineFlex()
      .justify("center")
      .flexNone()
      .padY(1)
      .padX(3)
      .noBorder()
      .bg("transparent")
      .color("inherit")
      .cursor("pointer")
      .hover((s) => s.color(fg(0.85)))
      .selected(
        computed(() => pressed.get()),
        (s) => s.color(accent(1)),
      )
      .bindPressed(pressed)
      .onClick(() => pressed.set(!pressed.get()));
    const { icon } = opts;
    if (typeof icon === "string") this.child(new Icon(icon).w(15).h(15));
    else this.child(bindWidget(() => new Icon(icon(pressed.get())).w(15).h(15)).inlineFlex());
    this.own(effect(() => this.tooltip(pressed.get() ? opts.tipOn : opts.tipOff)));
  }
}

// A flexible gap that pushes toolbar neighbors apart (the classic
// .weave-spacer / margin-left:auto idiom).
export class Spacer extends Widget {
  constructor() {
    super("span");
    this.flex("1 1 auto");
  }
}

// The OS-standard window footer — the EXACT <yore-statusbar> recipe from
// js/app-styles.js's embedded window-body sheet (26px min-height, 4px 10px
// padding, hairline accent-.3 top border, accent-.06 tint, dim fg-.5 14px
// text, never wraps). Put counts/actions inside; add
// `.selectable()` on a Label child if its text should be copyable.
// Keep this in sync with js/app-styles.js's `WINDOW_BODY_CSS` — an earlier
// version drifted (tasks' bespoke values) and no longer matched real
// yore-statusbar elements sitting in neighboring windows.
export class StatusBar extends Box {
  constructor() {
    super();
    this.flexRow()
      .minH(26)
      .padY(4)
      .padX(10)
      .borderTop(accent(0.3))
      .bg(accent(0.06))
      .size(14)
      .color(fg(0.5))
      .nowrap()
      .boxBorder();
  }
}

// Centered dim italic placeholder — the OS "empty state" look, rendered
// directly (no wrapped custom element — the classic `<yore-empty>` this once
// mirrored is retired; see `osStyle()` below for the exact-match variant).
// Overlay style: absolutely fills a `position:relative` parent (a list wrap)
// and ignores the pointer, so rows beneath stay clickable. Drive with
// bindText/bindVisible.
export class EmptyState extends Label {
  /** `new EmptyState("No X yet")` is the easy path for the inline dim-italic
   *  note apps kept hand-rolling instead of finding this widget
   *  (`.color(fg(0.55)).italic()…` at server/weave/surf/scribe) — it's sugar
   *  for `new EmptyState().osStyle(opts).text(text)`, defaulting to the INLINE
   *  variant (`overlay` omitted — no absolute positioning, so a plain `hidden`
   *  attribute keeps working). Pass `{ overlay: true }` for the absolute-fill
   *  placeholder. Omit `text` to fall back to the raw overlay constructor for
   *  callers that compose `.osStyle()`/`.text()`/`.bindText()` themselves. */
  constructor(text?: string, opts?: { overlay?: boolean }) {
    super();
    this.absolute()
      .inset(0)
      .flexCol()
      .items("center")
      .justify("center")
      .p(20)
      .align("center")
      .color(fg(0.5))
      .italic()
      .noPointer();
    if (text !== undefined) this.osStyle(opts).text(text);
  }
  /** Match the classic `<yore-empty>` component's look exactly (the retired
   *  css/yore-empty.css recipe) — for a widget replacing a raw `<yore-empty>`
   *  where surrounding layout needs byte-identical pixels (beacon/omnia,
   *  ported off the raw element). `overlay` mirrors its `[data-overlay]`
   *  variant (absolute-fill,
   *  centered, no padding); the default matches its inline/block variant
   *  (18px/14px padding, no absolute positioning — so a plain `hidden`
   *  toggle on the element keeps working, unlike the flex-based default
   *  above, which sets an inline `display` a bare `hidden` attribute can't
   *  beat). */
  osStyle(opts: { overlay?: boolean } = {}): this {
    this.italic().color(fg(0.55)).size(13).align("center").noPointer();
    if (opts.overlay) {
      this.absolute().inset(0).flexCol().items("center").justify("center").p(0);
    } else {
      // Undo the constructor's absolute+flex overlay defaults. Crucially,
      // UNSET `display` (not even reset to "block") — a bare `hidden`
      // attribute can't beat ANY inline `display` value, only the browser's
      // own UA default (a <div> is block already), so this variant must
      // carry no inline `display` at all.
      this.unset("position")
        .unset("inset")
        .unset("display")
        .unset("flex-direction")
        .unset("align-items")
        .unset("justify-content")
        .padY(18)
        .padX(14);
    }
    return this;
  }
}

// A px-icon glyph (`<span class="px-icon px-NAME">`). icons.css is auto-adopted
// into every yore-window shadow root, so the glyph resolves without the app
// importing it.
export class Icon extends Widget {
  // The current `px-<name>` glyph class, tracked so `name()` can swap it
  // without reading the live class list back out of the DOM.
  #glyphClass: string;
  constructor(name: string) {
    super("span");
    this.#glyphClass = `px-${name}`;
    this.node.classList.add("px-icon");
    this.node.classList.add(this.#glyphClass);
  }
  name(n: string): this {
    this.node.classList.remove(this.#glyphClass);
    this.#glyphClass = `px-${n}`;
    this.node.classList.add(this.#glyphClass);
    return this;
  }
  bindName(src: ReadSignal<string>): this {
    return this.own(effect(() => this.name(src.get())));
  }
}

// Throbber's spin keyframes + hover-driven animation — the toolkit's first
// `keyframes()` consumer. This is a CSS-STATE-driven loop (bound to a real
// `:hover` pseudo-class and an `.is-loading` toggle class), not a JS-started
// one-shot/loop, so it's expressed as a compiled `styleRule()` class that
// references the registered animation name directly (the "class-based loop
// equivalent" `.play()` isn't a fit for: `.play()` is for a JS call site
// that decides WHEN to start/stop; here CSS itself decides, from hover/
// loading state, exactly like every other pseudo-state refinement on
// Widget). Reduced motion is covered by style-rule.ts's shared `[class*=
// "yore-"]` override — no separate handling needed here.
// Layer routing note (style-rule.ts's LAYER_MARKERS): any nested key
// containing ":hover" is routed to the "hover" @layer, one priority above
// "base" — so `&.is-loading .px-icon` (no ":hover" substring) lands in
// "base" while `&:hover .px-icon` / `&:hover:not(.is-loading) .px-icon`
// both land in "hover". That's exactly the priority the original hand-
// written CSS needed: loading-while-hovered must show the SLOW spin, which
// falls out here because `:hover:not(.is-loading)` simply never matches
// while loading (mutual exclusion via `:not()`, not layer/specificity
// tie-breaking) — the hover-layer rules are ordered internally exactly
// like plain CSS source order, so the 0.9s override still applies AFTER
// the 1.6s hover rule when hovering-but-not-loading.
//
// Computed LAZILY on first Throbber construction (not at module top level —
// mirrors Progress.chunky's `ensureChunkySheet`), so importing toolkit.ts
// doesn't unconditionally touch CSSStyleSheet for apps that never use a
// Throbber; `styleRule`/`keyframes` are content-deduped internally, so a
// second Throbber instance's call is a cheap map lookup, not a re-insert.
let throbberClass: string | null = null;
function ensureThrobberClass(): string {
  if (throbberClass) return throbberClass;
  const spin = keyframes("yore-throbber-spin", {
    from: { transform: "rotateX(-12deg) rotateY(0deg)" },
    to: { transform: "rotateX(-12deg) rotateY(360deg)" },
  });
  throbberClass = styleRule({
    perspective: "80px",
    "& .px-icon": { "transform-style": "preserve-3d" },
    "&.is-loading .px-icon": { animation: `${spin.name} 1.6s linear infinite` },
    "&:hover .px-icon": { animation: `${spin.name} 1.6s linear infinite` },
    "&:hover:not(.is-loading) .px-icon": { "animation-duration": "0.9s" },
    "&:hover": { cursor: "var(--cursor-pointer)" },
  });
  return throbberClass;
}

// A centered icon badge that does a 3D peek-spin on hover, and spins
// continuously while `bindLoading` is active (Surf's URL-bar globe). Layout/
// paint chrome around it (padding, background, borders) is the caller's —
// Throbber owns only the CSS-only spin mechanism + the icon child.
export class Throbber extends Box {
  constructor(icon: string) {
    super();
    this.node.classList.add(ensureThrobberClass());
    this.inlineFlex().justify("center");
    this.child(new Icon(icon).w(18).h(18));
  }
  bindLoading(src: ReadSignal<boolean>): this {
    return this.bindClass("is-loading", src);
  }
}

// A host-painted icon glyph (paintGlyph specs — richer than the px-class-only
// Icon): the app passes the spec opaquely; the registered provider draws it.
// Metrics are mandatory for typed callers: the base sheet's 28/24 file-icon
// defaults are not appropriate for compact controls, and silently inheriting
// them caused oversized glyphs across several toolkit ports.
export interface GlyphMetrics {
  box: number;
  icon: number;
  overlay?: number;
  overlayOffset?: number;
  badge?: number;
  accent?: number;
}
export interface GlyphOptions extends GlyphMetrics {
  isAlias?: boolean;
  isShared?: boolean;
}
export class Glyph extends Widget {
  constructor(spec: unknown, opts: GlyphOptions);
  constructor(spec: unknown, opts?: GlyphOptions) {
    super("span");
    this.node.classList.add("yore-glyph");
    if (opts?.isAlias) this.node.classList.add("yore-alias-glyph");
    else if (opts?.isShared) this.node.classList.add("yore-shared-glyph");
    if (opts) this.glyphMetrics(opts);
    glyphProvider?.(this.node, spec);
  }
  glyphMetrics(opts: GlyphMetrics): this {
    this.set("--yore-glyph-size", `${opts.box}px`);
    this.set("--yore-glyph-icon", `${opts.icon}px`);
    if (opts.overlay != null) this.set("--yore-glyph-overlay", `${opts.overlay}px`);
    if (opts.overlayOffset != null) {
      this.set("--yore-glyph-overlay-offset", `${opts.overlayOffset}px`);
    }
    if (opts.badge != null) this.set("--yore-glyph-badge", `${opts.badge}px`);
    if (opts.accent != null) this.set("--yore-glyph-accent", `${opts.accent}`);
    return this;
  }
}

// A checkbox (<input type=checkbox> — styled by the adopted base sheet).
// With a label, it renders the OS-standard clickable
// <label><input><span>…</span></label> row (clicking the text toggles the
// box); without one it's the bare input. Inside a clickable row, add
// `.onClick((event) => event.consume())` so toggling doesn't double as a row
// click.
export class Checkbox extends Widget {
  // The `<input>` handle. In the bare case it IS the widget root; with a label
  // it's a child of the `<label>` root (change events bubble up to it, so the
  // `onChange` listener still fires from the root).
  private input: HTMLInputElement;
  constructor(label?: string) {
    super(label == null ? "input" : "label");
    if (label == null) {
      this.input = inputElement(this.node);
    } else {
      this.flexRow().gap(6);
      this.input = document.createElement("input");
      this.node.append(this.input);
      this.child(new Span(label));
    }
    this.input.type = "checkbox";
    this.cursor("pointer");
  }
  checked(on: boolean): this {
    this.input.checked = on;
    return this;
  }
  isChecked(): boolean {
    return this.input.checked;
  }
  bindChecked(src: ReadSignal<boolean>): this {
    return this.own(
      effect(() => {
        this.input.checked = src.get();
      }),
    );
  }
  onChange(fn: (checked: boolean) => void): this {
    return this.own(listen(this.node, "change", () => fn(this.input.checked)));
  }
  disabled(on = true): this {
    this.input.disabled = on;
    if (on) this.cursor("default");
    return this;
  }
}

// A radio button (<input type=radio> — styled by the adopted base sheet).
// The display-only usage (an XP dialog's "always checked" option row) pairs
// `.disabled(true)` with `.checked(...)`.
export class Radio extends Widget {
  constructor() {
    super("input");
    this.node.setAttribute("type", "radio");
  }
  checked(on: boolean): this {
    inputElement(this.node).checked = on;
    return this;
  }
  disabled(on = true): this {
    inputElement(this.node).disabled = on;
    return this;
  }
}

// A composed progress bar. The track and fill are ordinary widgets so both
// determinate and indeterminate presentation stay in the fluent style system;
// no native progress pseudo-elements or owner stylesheet are needed.
const CHUNK_PX = 13; // solid block period: 11px block + 2px gap
let progressMarch: Keyframes | null = null;
function progressMarchKeyframes(): Keyframes {
  return (progressMarch ??= keyframes("yore-progress-march", {
    to: { backgroundPosition: "-14px 0" },
  }));
}

class ProgressFill extends Box {
  constructor() {
    super();
    this.h("100%").flexNone().transition("width", 200, "linear");
  }

  determinate(value: number, chunky: boolean): void {
    this.set("animation", "none")
      .w(`${value}%`)
      .bg(
        chunky
          ? `repeating-linear-gradient(90deg, ${accent(0.85)} 0 11px, transparent 11px 13px)`
          : accent(0.55),
      );
  }

  indeterminate(): void {
    this.wFull()
      .bg(
        `linear-gradient(-45deg, ${accent(0.3)} 25%, transparent 25% 50%, ` +
          `${accent(0.3)} 50% 75%, transparent 75%) 0 0 / 14px 14px`,
      )
      .play(progressMarchKeyframes(), { ms: 600, loop: true });
  }
}

export class Progress extends Widget {
  private readonly bar = new ProgressFill();
  private progressValue: number | null = null;
  private isChunky = false;

  constructor() {
    super("div");
    this.flexRow()
      .wFull()
      .h(8)
      .bg(accent(0.08))
      .border(accent(0.35))
      .rounded(0)
      .clip()
      .vAlign("middle")
      .child(this.bar);
    this.node.setAttribute("role", "progressbar");
    this.node.setAttribute("aria-valuemin", "0");
    this.node.setAttribute("aria-valuemax", "100");
    this.renderProgress();
  }
  /** Set the value (0..max); null → indeterminate (the marching hatch). */
  value(v: number | null): this {
    this.progressValue = v == null ? null : Number.isFinite(v) ? Math.max(0, Math.min(100, v)) : 0;
    this.renderProgress();
    return this;
  }
  /** True while no determinate value is set. */
  isIndeterminate(): boolean {
    return this.progressValue == null;
  }
  currentValue(): number {
    return this.progressValue ?? 0;
  }
  /** NSIS segmented block fill (18px tall, fg-.4 border, accent blocks). */
  chunky(): this {
    this.isChunky = true;
    this.h(18).border(fg(0.4));
    this.renderProgress();
    return this;
  }
  /** Set the fill as a fraction 0..1, snapped DOWN to whole chunky blocks so
   *  the bar grows one block at a time (no half-drawn trailing block). */
  fraction(frac: number): this {
    const inner = this.node.clientWidth;
    let value = Math.min(1, frac) * 100;
    if (frac < 1 && inner > 0) {
      const blocks = Math.floor((Math.min(1, frac) * inner) / CHUNK_PX);
      value = Math.min(100, ((blocks * CHUNK_PX) / inner) * 100);
    }
    return this.value(value);
  }

  private renderProgress(): void {
    if (this.progressValue == null) {
      this.bg(accent(0.08));
      this.node.setAttribute("aria-valuetext", "Loading");
      this.node.removeAttribute("aria-valuenow");
      this.bar.indeterminate();
      return;
    }
    this.bg(this.isChunky ? bgInput() : accent(0.08));
    this.node.setAttribute("aria-valuenow", String(this.progressValue));
    this.node.removeAttribute("aria-valuetext");
    this.bar.determinate(this.progressValue, this.isChunky);
  }
}

// OS toolbar chrome — the EXACT <yore-toolbar> recipe from js/app-styles.js's
// embedded window-body sheet (flex row, 30px min-height, 4px 6px padding,
// hairline accent-.3 bottom border, accent-.04 tint, overflow clipped),
// reproduced as fluent inline styles so the strip no longer depends on the
// <yore-toolbar> custom element or its adopted-sheet tag selector. Keep this
// in sync with js/app-styles.js's `WINDOW_BODY_CSS` — the <yore-toolbar> tag
// itself stays registered for legacy/driver consumers (toy-shell, chopper,
// wasm4, page's print-hide rule) that still construct it directly; this
// widget just stops being one of them.
export class Toolbar extends Widget {
  constructor() {
    super("div");
    this.flexRow()
      .minH(30)
      .gap(4)
      .p(4)
      .borderBottom(accent(0.3))
      .bg(accent(0.04))
      .boxBorder()
      .minW(0)
      .clip();
  }
}
// A real <button> carrying the standard toolbar face directly. Using a real
// button also gives Enter/Space activation and focusability for free.
export class ToolButton extends Widget {
  constructor(label?: string) {
    super("button");
    this.node.setAttribute("type", "button");
    this.inlineFlex()
      .items("center")
      .justify("center")
      .gap(6)
      .padY(3)
      .padX(10)
      .font("'VT323', monospace")
      .size(14)
      .letterSpacing(0.04)
      .lineHeight(1)
      .border(accent(0.4))
      .bg(bgButton())
      .color(fg(0.9))
      .cursor("pointer")
      .flexNone()
      .minW(0)
      .hover((b) => b.bg(accent(0.12)))
      .active((b) => b.bg(accent(0.2)));
    this.node.classList.add(
      styleRule({
        "&[data-active='true']": {
          background: accent(0.22),
          borderColor: accent(0.7),
        },
        "&:disabled, &[disabled]": {
          opacity: "0.4",
          cursor: "var(--cursor-default)",
          pointerEvents: "none",
        },
      }),
    );
    if (label != null) this.text(label);
  }
  /** Icon-mode tool button: compact transparent square face plus glyph. */
  icon(name: string): this {
    return this.w(24)
      .h(22)
      .p(0)
      .border("transparent")
      .bg("transparent")
      .hover((b) => b.bg(accent(0.12)).border(accent(0.55)).color(accent()))
      .child(new Icon(name).w(14).h(14));
  }
  disabled(on = true): this {
    this.node.toggleAttribute("disabled", on);
    return this;
  }
  bindDisabled(src: ReadSignal<boolean>): this {
    return this.own(effect(() => this.node.toggleAttribute("disabled", src.get())));
  }
  bindActive(src: ReadSignal<boolean>): this {
    return this.own(
      effect(() => this.node.setAttribute("data-active", src.get() ? "true" : "false")),
    );
  }
}

// The back/forward(/home) toolbar cluster — the browser-style history nav
// hand-rolled identically in surf, omnia, and help before this widget
// existed (issue #438): a `navBtn` closure making a ToolButton + Icon child,
// each bound to a `canBack`/`canForward` signal via `bindDisabled`, dropped
// straight into the app's Toolbar. NavGroup is that
// recipe as one widget — construct it and `.child()` it into a Toolbar like
// any other ToolButton. `enabled` accepts either a signal or a plain getter
// closure (surf/help wrap `canBack.get()` in an inline arrow; a raw signal
// is the more direct form for a new caller) so neither existing shape needs
// rewriting to adopt it. Sets `aria-label` from the tooltip text (none of
// the three originals did this consistently — surf alone had it) since it's
// a pure accessibility add with zero visual effect.
export interface NavGroupAction {
  onClick: () => void;
  tooltip: string;
  /** Button is enabled when this reads true (a `canBack`/`canForward`
   *  signal, or a plain closure reading one — both forms seen in the field). */
  enabled?: ReadSignal<boolean> | (() => boolean);
  /** Defaults: back → "arrow-left", forward → "arrow-right", home → "home". */
  icon?: string;
}
export interface NavGroupOptions {
  back: NavGroupAction;
  forward: NavGroupAction;
  /** Omit for a two-button (no Home) cluster — surf's shape. */
  home?: NavGroupAction;
  /** "bordered" (default) = a bordered ToolButton with an Icon child —
   *  omnia's and help's face. "icon" = the borderless `.icon()` face
   *  (`.yore-toolbar-btn--icon`) — surf's all-icon-mode toolbar (its
   *  reload/go buttons use the same face, so the cluster matches). */
  variant?: "bordered" | "icon";
  /** Gap between the cluster's own buttons. Default 4 matches Toolbar's own
   *  default gap (surf/omnia's original spacing when the buttons were direct
   *  Toolbar children); help's Toolbar overrides `.gap(2)` for its whole row
   *  (nav buttons + locator label), so it passes `gap: 2` here too. */
  gap?: number;
}
export class NavGroup extends Box {
  readonly backBtn: ToolButton;
  readonly forwardBtn: ToolButton;
  readonly homeBtn: ToolButton | null = null;
  constructor(opts: NavGroupOptions) {
    super();
    this.flexRow()
      .items("center")
      .gap(opts.gap ?? 4);
    const variant = opts.variant ?? "bordered";
    this.backBtn = this._navBtn(opts.back, "arrow-left", variant);
    this.forwardBtn = this._navBtn(opts.forward, "arrow-right", variant);
    this.child(this.backBtn).child(this.forwardBtn);
    if (opts.home) {
      this.homeBtn = this._navBtn(opts.home, "home", variant);
      this.child(this.homeBtn);
    }
  }
  private _navBtn(
    action: NavGroupAction,
    defaultIcon: string,
    variant: "bordered" | "icon",
  ): ToolButton {
    const icon = action.icon ?? defaultIcon;
    const btn = new ToolButton()
      .tooltip(action.tooltip)
      .ariaLabel(action.tooltip)
      .onClick(action.onClick);
    if (variant === "icon") btn.icon(icon);
    else btn.child(new Icon(icon));
    const enabled = action.enabled;
    if (enabled) {
      const get = typeof enabled === "function" ? enabled : () => enabled.get();
      btn.bindDisabled(computed(() => !get()));
    }
    return btn;
  }
}

// A classic menubar item — a real <button> that owns its own popup: on
// click it resolves `.menu(fn)` (a sync or async array of menu.js-shaped
// item specs) and opens the toolkit's own `openMenu` (sdk/gui/menu.ts)
// anchored to itself, so the caller never touches openMenu directly. Drop
// these into a `Toolbar` for a Win32-style File/Edit/Help menubar (retro,
// the sole consumer). Previously wrapped the OS <yore-menu-button> custom
// element, which opened through js/menu.js; retro's item specs (label,
// action, separator, disabled, `indicator: "check"`, current) are a strict
// subset of menu.ts's `MenuItem` shape — `current` alone already renders
// the checkmark look there, so the js/menu.js-only `indicator`/`radioGroup`/
// `keepOpen` fields are simply unused, not silently dropped behavior. The
// caret glyph (`::after` content on the old yore-menu-button tag) is now a
// real child span, since the widget no longer renders that tag.
export class MenuButton extends ToolButton {
  private _menuFn: (() => unknown[] | Promise<unknown[]>) | null = null;
  private _open = signal<boolean>(false);
  private _handle: { close(): void } | null = null;

  constructor(label?: string) {
    super(label);
    this.child(new Span("▾").inlineFlex().mL(4).size(11).lineHeight("1").opacity(0.7));
    this.own(
      effect(() => this.node.setAttribute("aria-expanded", this._open.get() ? "true" : "false")),
    );
    this.onClick(() => void this._toggle());
    this.own(() => this._handle?.close());
  }

  /** Imperative item source — a function returning the menu.js-shaped item
   *  specs (sync or async), re-evaluated on every open so the menu reflects
   *  live state (recent files, running/paused flags). Named `menu()` (not
   *  `items`) since `Widget.items` is the align-items helper. */
  menu(fn: () => unknown[] | Promise<unknown[]>): this {
    this._menuFn = fn;
    return this;
  }

  private async _toggle(): Promise<void> {
    if (this._open.get()) {
      this._handle?.close();
      return;
    }
    if (this.node.hasAttribute("disabled") || !this._menuFn) return;
    const items = await this._menuFn();
    if (!items || items.length === 0) return;
    const r = measureElement(this.node);
    const anchor = { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    this._open.set(true);
    // Dynamic import breaks the toolkit↔menu static cycle — same pattern
    // as Select's dropdown (menu.ts statically imports toolkit widgets via
    // surface.ts; this open path is the only reverse edge, and it's
    // lazy/user-triggered).
    const { openMenu } = await import("./menu.ts");
    if (!this._open.get()) return; // toggled shut again before this resolved
    this._handle = openMenu({
      anchor,
      items: items as MenuItem[],
      onClose: () => {
        this._open.set(false);
        this._handle = null;
      },
    });
  }
}

// A standalone icon-only toolbar affordance that does NOT depend on <yore-toolbar>
// chrome (unlike ToolButton, which wraps <yore-tool-button> and needs the adopted
// toolbar sheet) — the borderless/ghost icon square with a hover wash, for app
// toolbars that build their own row (viewer's page-nav/zoom/find strip,
// archiver's extract/add strip). A GhostButton composition: inline-flex centered
// square, 16px icon child, tooltip + aria-label wired from `label` when given.
export class IconButton extends GhostButton {
  private readonly iconWidget: Icon;
  constructor(icon: string, label?: string) {
    super();
    this.iconWidget = new Icon(icon).w(16).h(16);
    this.inlineFlex()
      .justify("center")
      .minW(28)
      .padX(4)
      .padY(3)
      .border("transparent")
      .rounded(3)
      .color(fg(0.9))
      .cursor("pointer")
      .hover((b) => b.bg(fg(0.08)))
      .active((b) => b.bg(accent(0.18)))
      .child(this.iconWidget);
    if (label != null) this.tooltip(label).ariaLabel(label);
  }
  /** Resize the inner glyph (default 16×16) — a compact affordance row
   *  (Burst's property-panel tool buttons, 14px) wants a smaller icon than
   *  the standard toolbar size without hand-rolling a second component. */
  iconSize(px: number): this {
    this.iconWidget.w(px).h(px);
    return this;
  }
}

// A 1px vertical rule for grouping IconButton/ToolButton clusters inside a
// hand-rolled toolbar row (the `divider()` helper hand-rolled per app —
// viewer/archiver's toolbars share this shape now).
export class ToolbarSeparator extends Box {
  constructor() {
    super();
    this.flexNone().w(1).h(20).bg(fg(0.2));
  }
}

// A slider (<input type=range> — track/thumb styled by the adopted base
// sheet). Numeric contract: min/max/step at construction, value()/getValue()
// or bindValue() for the position, onInput() fires live while dragging.
export class Slider extends Widget {
  constructor(opts: { min: number; max: number; step?: number } = { min: 0, max: 100 }) {
    super("input");
    this.node.setAttribute("type", "range");
    this.node.setAttribute("min", String(opts.min));
    this.node.setAttribute("max", String(opts.max));
    if (opts.step != null) this.node.setAttribute("step", String(opts.step));
  }
  value(v: number): this {
    inputElement(this.node).value = String(v);
    return this;
  }
  getValue(): number {
    return Number(inputElement(this.node).value);
  }
  bindValue(src: ReadSignal<number>): this {
    return this.own(
      effect(() => {
        inputElement(this.node).value = String(src.get());
      }),
    );
  }
  onInput(fn: (value: number) => void): this {
    return this.own(listen(this.node, "input", () => fn(Number(inputElement(this.node).value))));
  }
}

// A tab strip — renders the OS tab look directly (no wrapped custom
// element; the classic `<yore-tabs>`/`<yore-tab>` chrome this once wrapped is
// retired). Adapts to a Signal: clicking a tab sets the signal; setting the
// signal programmatically re-derives the active tab's `.is-selected` state
// from the SAME `.selected()` binding driving the click path — there's no
// separate imperative sync to fall out of step. The strip never wraps
// (overflow-x scrolls) — same as the classic strip.
//
// `TabStripBase` styles `this` (its OWN root element) as the flex tablist
// container, so a subclass's root IS the strip — no extra wrapper div,
// matching the classic `<yore-tabs>` host. `TabItem` is its own Widget
// subclass for the same reason: the inline `padding`/`border-color`/
// `font-weight` combinations here have no dedicated fluent method, so they
// need the protected `.set()` escape hatch, which (by design) only a
// Widget subclass's own constructor can reach.
abstract class TabStripBase extends Widget {
  protected constructor(subtle: boolean) {
    super("div");
    this.set("display", "flex")
      .set("flex-wrap", "nowrap")
      .gap(2)
      .set("padding", subtle ? "3px 6px 0" : "4px 6px 0")
      .bg(subtle ? "transparent" : accent(0.08))
      .set("border-bottom", `1px solid ${accent(subtle ? 0.3 : 0.4)}`)
      .set("overflow-x", "auto")
      .set("overflow-y", "hidden")
      .set("scrollbar-width", "thin");
    this.node.setAttribute("role", "tablist");
  }
}
class TabItem extends Widget {
  constructor(
    value: string,
    label: string,
    current: Signal<string>,
    subtle: boolean,
    trailing?: Widget,
    onActivate?: (value: string) => void,
  ) {
    super("div");
    this.font("'VT323', monospace")
      .size(subtle ? 13 : 14)
      .set("padding", subtle ? "2px 10px 3px" : "4px 14px 5px")
      .border(accent(subtle ? 0.25 : 0.3))
      .set("border-bottom", "none")
      .bg(accent(subtle ? 0.03 : 0.04))
      .color(fg(subtle ? 0.6 : 0.65))
      .cursor("pointer")
      .set("margin-bottom", "-1px")
      .set("white-space", "nowrap")
      .flex("0 0 auto")
      // inline-flex, not inline-block: a block-level trailing widget (the
      // YoreNet tab LEDs' Dot) would otherwise wrap to a second line under
      // the label; the label text becomes an anonymous flex item.
      .set("display", "inline-flex")
      .set("align-items", "center")
      .gap(6)
      .noSelect()
      .set("outline", "none")
      .text(label)
      .hover((s) => s.color(fg(0.9)))
      .focusStyle((s) => s.outline(`1px dotted ${accent(0.85)}`).outlineOffset(-3), {
        visible: true,
      })
      .selected(
        computed(() => current.get() === value),
        (s) =>
          s
            .bg(accent(subtle ? 0.12 : 0.16))
            .color(fg(0.95))
            .border(accent(subtle ? 0.5 : 0.65))
            .borderBottom(accent(subtle ? 0.12 : 0.16))
            .weight(600),
      )
      .onClick(() => {
        current.set(value);
        onActivate?.(value);
      });
    this.node.setAttribute("role", "tab");
    this.node.setAttribute("tabindex", "0");
    this.node.setAttribute("data-value", value);
    this.own(
      effect(() =>
        this.node.setAttribute("aria-selected", current.get() === value ? "true" : "false"),
      ),
    );
    this.own(
      listen(this.node, "keydown", (e) => {
        const ke = e as KeyboardEvent;
        if ((ke.key === "Enter" || ke.key === " ") && !ke.repeat) {
          ke.preventDefault();
          this.click();
        }
      }),
    );
    if (trailing) this.child(trailing);
  }
}
export class Tabs extends TabStripBase {
  constructor(
    options: ReadonlyArray<SelectOption>,
    current: Signal<string>,
    opts: { subtle?: boolean } = {},
  ) {
    const subtle = opts.subtle ?? false;
    super(subtle);
    for (const { value, label } of options) {
      this.child(new TabItem(value, label, current, subtle));
    }
  }
}

// A tab strip that also owns pane visibility — the tabs+bound-panes pattern
// weave (devtabs) and help (Contents/Index) hand-rolled, each tab optionally
// carrying a `trailing` widget (weave's Console error-count badge).
// `.pane(value, w)` wires `w.bindVisible(computed(() => current.get() ===
// value))` — the widget itself is NOT attached here (panes commonly live in
// a sibling container with their own flex layout, as in weave's devtabs-
// above/panes-beside split), so callers place panes wherever the layout needs.
export interface TabbedPaneTab {
  value: string;
  label: string;
  /** Rendered after the label inside the tab (e.g. an error-count badge). */
  trailing?: Widget;
}
export class TabbedPane extends TabStripBase {
  private readonly current: Signal<string>;
  private readonly changeCallbacks: Array<(value: string) => void> = [];
  constructor(
    tabs: ReadonlyArray<TabbedPaneTab>,
    current: Signal<string>,
    opts: { variant?: "subtle" } = {},
  ) {
    const subtle = opts.variant === "subtle";
    super(subtle);
    this.current = current;
    for (const t of tabs) {
      this.child(
        new TabItem(t.value, t.label, current, subtle, t.trailing, (value) => {
          for (const callback of this.changeCallbacks) callback(value);
        }),
      );
    }
  }
  /** Bind a pane's visibility to this strip's value — register once per
   *  tab value. Returns `this` (not the pane) so registrations chain. */
  pane(value: string, widget: Widget): this {
    widget.bindVisible(computed(() => this.current.get() === value));
    return this;
  }
  onChange(fn: (value: string) => void): this {
    this.changeCallbacks.push(fn);
    return this;
  }
}

// A sandboxed iframe — owns the src/srcdoc/sandbox juggling every app that
// embeds untrusted or generated HTML (weave's live preview, help's article
// pane, surf's page frame) hand-rolled as a pair of tiny dom-host.js setters.
// `.src`/`.srcdoc` each clear the OTHER attribute first (an iframe can't hold
// both — setting one while the other is stale is a classic footgun). Document
// wiring that needs real DOM access (link/form interception reading
// `contentDocument`, as in surf/weave's `wireFrame` and help's
// `wireFrameLinks`) stays app-specific and OUT of this widget — hand the
// element to that DOM-owning helper through the counted temporary native-node
// getter. This widget only owns the three iframe-level knobs
// that are pure attribute/property sets, no contentDocument reach-in.
export class ContentFrame extends Widget {
  constructor() {
    super("iframe");
  }
  /** Set the `sandbox` attribute (e.g. "allow-same-origin allow-forms"). */
  sandbox(value: string): this {
    this.node.setAttribute("sandbox", value);
    return this;
  }
  referrerPolicy(policy: "no-referrer"): this {
    this.node.setAttribute("referrerpolicy", policy);
    return this;
  }
  /** Navigate to a real URL — clears any `srcdoc`. */
  src(url: string): this {
    this.node.removeAttribute("srcdoc");
    this.node.setAttribute("src", url);
    return this;
  }
  /** Load inline HTML (no real URL) — clears any `src`. */
  srcdoc(html: string): this {
    this.node.removeAttribute("src");
    this.node.setAttribute("srcdoc", html);
    return this;
  }
  onLoad(fn: () => void): this {
    return this.own(listen(this.node, "load", fn));
  }
}

// A widget that renders externally-produced (non-UI) HTML DOCUMENT content —
// rendered article bodies, corpus entries, generated previews — inside a
// SECOND, NESTED shadow root of its own. Unlike ContentFrame's real
// `<iframe>` (a genuine document boundary: separate browsing context, its own
// script/navigation, for content that might run scripts or needs real
// navigation/history), HtmlView renders in-process: no separate browsing
// context, no navigation — just a second shadow boundary around plain markup
// you already trust enough to parse in-process (your own app's rendered
// corpus/preview HTML). Reach for ContentFrame instead when the content is
// untrusted, needs real navigation, or must run its own scripts.
//
// The nested shadow root seals the surrounding app's own shadow-scoped CSS
// (and base.css/icons.css/window-body — all three base sheets, see
// js/app-styles.js) OUT, and the content's own selector
// rules IN — a content stylesheet full of bare `h1`/`p`/`.my-class` selectors
// can't leak onto the rest of the app, and the app's own rules can't leak
// onto rendered content. Theme tokens and the inherited UI font still cross
// a NESTED boundary same as a single one (custom properties on `:root`
// inherit through any number of shadow roots), so content styled with the
// `accent()`/`fg()` token helpers still flips with light/dark mode. `:host(…)`
// rules in the content stylesheet address THIS widget's own host element
// (e.g. `.mobileLayout()` + `:host([mobile]) …` mirrors the app-shadow
// `mobile` convention one level in).
//
// `.css(sheetText)` adopts a content stylesheet into the nested root (call
// once, at construction; the nested root exists immediately, so there is no
// "wait for the widget to land somewhere" step). `.loadHtml(html)` replaces
// the nested root's entire content.
// `.onIntent(fn)` is a delegated click listener scoped to the nested root: it
// walks up from the click target to the nearest ancestor (within this
// content) carrying a `data-*` attribute and reports `{ name, value }` — e.g.
// a rendered `<a data-xref="Rome">` click reports `{ name: "xref", value:
// "Rome" }`. Handlers get VALUES, never elements — content an app didn't
// build itself (or DID build, as raw HTML) never hands back a live reference.
//
// For DOM work the click/HTML model can't express — image hydration off a
// disc, a floating popover, dblclick word lookup — the counted temporary
// native-node getter hands a DOM-side owner this widget's host element;
// `el.shadowRoot` IS the nested content root to query/mutate/append into
// (omnia's reader-host.js is the reference: it renders figures/popovers
// straight into the HtmlView's own content root, so both the DOM and the CSS
// that styles it live inside the same isolated boundary).
export class HtmlView extends Widget {
  private content: ShadowRoot;
  constructor() {
    super("div");
    this.content = this.node.attachShadow({ mode: "open" });
  }
  mobileLayout(): this {
    this.node.setAttribute("mobile", "");
    return this;
  }
  /** Adopt a content stylesheet into the nested shadow root. */
  css(sheetText: string): this {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(sheetText);
    this.content.adoptedStyleSheets = [...this.content.adoptedStyleSheets, sheet];
    return this;
  }
  /** Replace the nested root's content with rendered HTML. */
  loadHtml(html: string): this {
    this.content.innerHTML = html;
    return this;
  }
  /** Delegated click → `{ name, value }` for the nearest ancestor (within
   *  this content root) carrying a `data-*` attribute — e.g. `data-xref="Rome"`
   *  reports `{ name: "xref", value: "Rome" }`. Consumes the click
   *  (preventDefault) once a match is found, same as a real link handler. */
  onIntent(fn: (intent: { name: string; value: string }) => void): this {
    const handler = (ev: Event): void => {
      let el = ev.target as Element | null;
      while (el && el !== this.content.host) {
        for (const attr of el.attributes) {
          if (attr.name.startsWith("data-")) {
            ev.preventDefault();
            fn({ name: attr.name.slice(5), value: attr.value });
            return;
          }
        }
        el = el.parentElement;
      }
    };
    this.content.addEventListener("click", handler);
    this.disposers.push(() => this.content.removeEventListener("click", handler));
    return this;
  }
  /** Delegated anchor-click → the raw `href` string of the nearest `<a>`
   *  ancestor within this content root. ALWAYS consumes the click
   *  (preventDefault) — this content renders in-process, so a stray `<a>`
   *  navigating for real would tear down the whole desktop page. The handler
   *  gets the href VALUE and routes it itself (internal scheme → app
   *  navigation, http(s) → the browser app); same values-not-elements
   *  contract as `onIntent`. For markup whose links are plain rendered
   *  `<a href>`s (markdown output) rather than `data-*`-tagged elements. */
  onLink(fn: (href: string) => void): this {
    const handler = (ev: Event): void => {
      let el = ev.target as Element | null;
      while (el && el !== this.content.host) {
        if (el.tagName === "A") {
          ev.preventDefault();
          const href = el.getAttribute("href");
          if (href) fn(href);
          return;
        }
        el = el.parentElement;
      }
    };
    this.content.addEventListener("click", handler);
    this.disposers.push(() => this.content.removeEventListener("click", handler));
    return this;
  }
}

// A real browser-engine surface — Gecko (or any injected engine) presenting
// into a <canvas>. Distinct from HtmlView (in-process nested-shadow HTML with
// no scripts) and ContentFrame (sandboxed iframe). The toolkit must not import
// js/, so the engine is INJECTED:
//
//   import { createGeckoEngine } from "../../gecko/index.ts";
//   new WebView(createGeckoEngine)
//     .onStatus(fn).onLocation(fn).onTitle(fn)
//     .load({ url: "yore://alice/" })
//
// Owns: host box, engine canvas, boot/status overlay, ResizeObserver→resize(),
// reveal gated on the engine clearing the overlay (firstPaint happens inside
// the factory). park()/unpark() hide or show the surface without disposing
// the engine; dispose() tears it down (also on widget dispose).
export type WebViewEngineFactory = (
  canvas: HTMLCanvasElement,
  handlers: {
    onStatus?: (msg: string) => void;
    onOverlay?: (msg: string | null) => void;
    onLocation?: (info: unknown, kind: string) => void;
    onTitle?: (title: string) => void;
    onNewWindow?: (url: string) => void;
    parent?: unknown;
  },
) => {
  load(opts: { url: string; pubkey?: string | null; zone?: string }): Promise<void>;
  reload(): Promise<void>;
  back?: () => Promise<void>;
  forward?: () => Promise<void>;
  resize(width: number, height: number): Promise<void>;
  dispose(): void;
};

export class WebView extends Widget {
  #create: WebViewEngineFactory;
  #canvas: HTMLCanvasElement;
  #overlay: HTMLElement;
  #engine: ReturnType<WebViewEngineFactory> | null = null;
  #onStatus: ((msg: string) => void) | null = null;
  #onLocation: ((info: unknown, kind: string) => void) | null = null;
  #onTitle: ((title: string) => void) | null = null;
  #onNewWindow: ((url: string) => void) | null = null;
  #parent: unknown = null;
  #parked = false;

  constructor(createEngine: WebViewEngineFactory) {
    super("div");
    this.#create = createEngine;
    // Fill whatever box the host lays out (Surf uses absolute inset 0).
    // Do NOT rely on flex-grow alone — without a flex parent the host
    // collapses to the canvas intrinsic size and the page bg stops short.
    this.set("position", "relative")
      .set("overflow", "hidden")
      .set("min-width", "0")
      .set("min-height", "0")
      .set("width", "100%")
      .set("height", "100%")
      .set("flex", "1 1 auto");
    this.node.dataset.yoreWebview = "1";

    const canvasEl = document.createElement("canvas");
    canvasEl.style.display = "block";
    canvasEl.style.width = "100%";
    canvasEl.style.height = "100%";
    canvasEl.style.position = "absolute";
    canvasEl.style.inset = "0";
    // Hidden until the engine clears the overlay (firstPaint).
    canvasEl.style.visibility = "hidden";
    this.node.appendChild(canvasEl);
    this.#canvas = canvasEl;

    const overlayEl = document.createElement("div");
    overlayEl.style.position = "absolute";
    overlayEl.style.inset = "0";
    overlayEl.style.display = "grid";
    overlayEl.style.placeItems = "center";
    overlayEl.style.padding = "16px";
    overlayEl.style.textAlign = "center";
    overlayEl.style.font = "14px/1.4 VT323,monospace";
    overlayEl.style.color = "rgb(var(--c-fg)/0.7)";
    overlayEl.style.background = "rgb(var(--c-bg-window)/1)";
    overlayEl.style.pointerEvents = "none";
    overlayEl.style.whiteSpace = "pre-wrap";
    overlayEl.textContent = "Starting…";
    this.node.appendChild(overlayEl);
    this.#overlay = overlayEl;

    let roRaf = 0;
    const ro = new ResizeObserver(() => {
      if (roRaf) cancelAnimationFrame(roRaf);
      roRaf = requestAnimationFrame(() => {
        roRaf = 0;
        this.#syncEngineSize();
      });
    });
    ro.observe(this.node);
    this.disposers.push(() => {
      if (roRaf) cancelAnimationFrame(roRaf);
      ro.disconnect();
    });
    this.disposers.push(() => {
      this.#engine?.dispose();
      this.#engine = null;
    });
  }

  /**
   * Push the host's content-box size into Gecko, then undo GPU mode's fixed-px
   * canvas/glwrap styles so the surface keeps filling this host as the Surf
   * window / sidebar layout changes. Docshell reflow still uses the numeric
   * W×H from resize(); CSS 100% keeps the pixels covering the box.
   */
  #syncEngineSize(): void {
    if (!this.#engine || this.#parked) return;
    const w = Math.max(1, Math.round(this.node.clientWidth));
    const h = Math.max(1, Math.round(this.node.clientHeight));
    if (w < 2 || h < 2) return;
    void this.#engine.resize(w, h).then(() => this.#fillHostCss());
  }

  #fillHostCss(): void {
    const wrap = this.#canvas.parentElement as HTMLElement | null;
    if (wrap?.dataset?.libxulGlwrap === "1") {
      wrap.style.position = "absolute";
      wrap.style.inset = "0";
      wrap.style.width = "100%";
      wrap.style.height = "100%";
      wrap.style.display = "block";
      wrap.style.lineHeight = "0";
    }
    this.#canvas.style.position = "absolute";
    this.#canvas.style.inset = "0";
    this.#canvas.style.width = "100%";
    this.#canvas.style.height = "100%";
    this.#canvas.style.display = "block";
  }

  #ensureEngine(): ReturnType<WebViewEngineFactory> {
    if (this.#engine) return this.#engine;
    // Push the laid-out CSS size into the canvas backing store *before* the
    // factory boots Gecko — EnsureBrowser latches width/height at create time.
    const w = Math.max(1, this.node.clientWidth || this.#canvas.clientWidth);
    const h = Math.max(1, this.node.clientHeight || this.#canvas.clientHeight);
    this.#canvas.width = w;
    this.#canvas.height = h;
    this.#engine = this.#create(this.#canvas, {
      onStatus: (msg) => this.#onStatus?.(msg),
      onOverlay: (msg) => {
        if (msg == null) {
          this.#overlay.style.display = "none";
          this.#canvas.style.visibility = "visible";
          this.#syncEngineSize();
        } else {
          this.#overlay.style.display = "grid";
          this.#overlay.textContent = msg;
          // Keep the prior frame visible during reload; only hide on first boot.
          if (this.#canvas.style.visibility !== "visible") {
            this.#canvas.style.visibility = "hidden";
          }
        }
      },
      onLocation: (info, kind) => this.#onLocation?.(info, kind),
      onTitle: (title) => this.#onTitle?.(title),
      onNewWindow: (url) => this.#onNewWindow?.(url),
      parent: this.#parent,
    });
    return this.#engine;
  }

  onStatus(fn: (msg: string) => void): this {
    this.#onStatus = fn;
    return this;
  }
  onLocation(fn: (info: unknown, kind: string) => void): this {
    this.#onLocation = fn;
    return this;
  }
  onTitle(fn: (title: string) => void): this {
    this.#onTitle = fn;
    return this;
  }
  onNewWindow(fn: (url: string) => void): this {
    this.#onNewWindow = fn;
    return this;
  }
  sheetParent(parent: unknown): this {
    this.#parent = parent;
    return this;
  }

  load(opts: { url: string; pubkey?: string | null; zone?: string }): Promise<void> {
    return this.#ensureEngine().load(opts);
  }
  reload(): Promise<void> {
    return this.#engine?.reload() ?? Promise.resolve();
  }
  back(): Promise<void> {
    return this.#engine?.back?.() ?? Promise.resolve();
  }
  forward(): Promise<void> {
    return this.#engine?.forward?.() ?? Promise.resolve();
  }

  /** Hide the surface without disposing the engine (Surf parks between uses). */
  park(): this {
    this.#parked = true;
    this.set("display", "none");
    return this;
  }
  unpark(): this {
    this.#parked = false;
    this.set("display", "");
    this.#syncEngineSize();
    return this;
  }

  /** Tear down the engine early (also runs on widget dispose). */
  disposeEngine(): this {
    this.#engine?.dispose();
    this.#engine = null;
    this.#canvas.style.visibility = "hidden";
    this.#overlay.style.display = "grid";
    this.#overlay.textContent = "Starting…";
    return this;
  }
}

// A small rounded pill for a count/status readout next to a label (a
// sidebar unread count, a devtools error tally). Bakes in only the shared
// pill shape (rounded, small text, a light accent tint) — extracted from
// weave's console-error badge and beacon's sidebar unread pill, which agree
// on the shape but differ on every color/spacing/text detail, so those stay
// per-caller overrides (same "override what differs" contract as Button).
export class Badge extends Label {
  constructor() {
    super();
    this.rounded(8).padX(5).padY(0).size(11).bg(accent(0.25)).color(fg());
  }
}

// An inline info/error banner — a bordered-left, tinted box for a persistent
// hint or error line (server's KV/files/log panel banners, weave's preview-
// store hint and console error rows). Bakes in only the tone-to-color mapping
// every real caller agreed on (accent(.5) border / accent(.06) tint for info;
// the error-red tint for error — both real error borders differ in alpha, so
// that one stays a per-caller override same as Badge's colors).
export class Notice extends Box {
  constructor(tone: "info" | "error" = "info") {
    super();
    if (tone === "error") {
      this.borderLeft(danger(), 3).bg(danger(0.08));
    } else {
      this.borderLeft(accent(0.5), 3).bg(accent(0.06));
    }
  }
}

// A label+control row: a fixed-width, right-aligned label followed by one or
// more control widgets in a flex row (`flexRow()`'s default center-alignment
// applies unless `opts.align` overrides it — a row whose control is taller
// than the label, e.g. a slider stack, wants `"start"`). Extracted from
// settings-network's `alignedRows` (Grid-based: a `FormRow` per array entry
// reproduces it — `flexRow()`'s centering + a flex-none fixed-width label
// matches the Grid's `"Wpx 1fr"` + `items("center")` visually) and settings-
// speech's `labelCol` rows (already flex-based, 2-3 children per row).
export class FormRow extends Box {
  /** The label cell — exposed for per-caller overrides (color/size/nowrap)
   *  that differ between real callers, same "override what differs"
   *  contract as Badge/Notice above. */
  readonly labelWidget: Label;
  constructor(
    labelText: string,
    control: Widget | Widget[],
    opts: {
      labelWidth?: number | "auto";
      gap?: number;
      align?: "center" | "start";
      /** `"between"` pushes the control to the row's far edge instead of
       *  sitting `gap` px after a fixed-width label (Burst's property rows —
       *  a natural-width label + a right-pushed control, no shared column). */
      justify?: "between";
      /** Burst's property rows left-align a dim natural-width label instead
       *  of the settings-panel right-aligned fixed column. */
      labelAlign?: "left" | "right";
    } = {},
  ) {
    super();
    this.flexRow();
    if (opts.align) this.items(opts.align);
    if (opts.justify) this.justify(opts.justify);
    this.gap(opts.gap ?? 8);
    this.labelWidget = new Label()
      .flexNone()
      .align(opts.labelAlign ?? "right")
      .text(labelText);
    if (opts.labelWidth === "auto") this.labelWidget.w("auto");
    else this.labelWidget.w(opts.labelWidth ?? 64);
    this.child(this.labelWidget);
    for (const w of Array.isArray(control) ? control : [control]) this.child(w);
  }
}

// A single selectable row inside a list/tree/table-alike (beacon's feed rows,
// tasks' task rows, the settings-screensaver/settings-packages/installer
// component rows, help's Contents/Index rows, viewer's file rows, omnia's
// result rows — the one recipe every one of them hand-rolled). Bakes in the
// archetype look (help's Index row is the canonical instance): flexRow +
// centered items, an 8px gap, 6px/10px padding, pointer cursor, the standard
// hover wash (accent(0.1)); `selected` layers the stronger accent(0.2) wash on
// top. `leading`/`trailing` are optional icon/accessory slots either side of
// whatever `.child(...)` body the caller adds — `child()` is overridden so body
// content always lands BETWEEN leading and trailing regardless of call order.
// Density/padding stay per-property overridable; works as an each()/virtualList
// render row like any other Box.
export class ListRow extends Box {
  private _trailing?: Widget;

  constructor(
    opts: {
      leading?: Widget;
      trailing?: Widget;
      selected?: ReadSignal<boolean>;
      onClick?: (e: ClickInfo) => void;
      borderBottom?: boolean;
    } = {},
  ) {
    super();
    this.flexRow()
      .items("center")
      .gap(8)
      .padY(6)
      .padX(10)
      .cursor("pointer")
      .hover((s) => s.bg(accent(0.1)));
    if (opts.borderBottom) this.borderBottom(accent(0.15));
    if (opts.leading) super.child(opts.leading);
    if (opts.selected) this.selected(opts.selected, (s) => s.bg(accent(0.2)));
    if (opts.onClick) this.onClick(opts.onClick);
    if (opts.trailing) {
      this._trailing = opts.trailing;
      super.child(opts.trailing);
    }
  }

  override child(w: Widget): this {
    if (this._trailing) {
      this.insertChildBefore(w, this._trailing);
      this.disposers.push(() => w.dispose());
      return this;
    }
    return super.child(w);
  }
}

// A small round status indicator — an online/unread/serving LED (cards' online
// dot, beacon's unread/online dots, server's status LED). Bakes in only the
// shared shape (flex-none square, fully rounded); color is always a per-caller
// override — static `.bg(success())`/`.bg(danger())` or reactive `.bindColor()`
// — since callers disagree on every state's tint. `.ring()` adds the inset
// "hollow LED" look; `.glow()` adds the outer blurred halo "lit LED" look.
export class Dot extends Box {
  constructor(size = 8) {
    super();
    this.flexNone().w(size).h(size).rounded("50%");
  }
  /** Reactively drive the dot's fill color (e.g.
   *  `.bindColor(computed(() => online.get() ? success() : fg(0.25)))`).
   *  For a static color use the inherited `.bg(c)`. */
  bindColor(src: ReadSignal<string>): this {
    return this.bindStyle("background", src);
  }
  /** A thin inset ring around the dot (cards' hollow "tracked but offline"
   *  look) — `inset 0 0 0 1px <color>`. */
  ring(c: string): this {
    return this.shadow(`inset 0 0 0 1px ${c}`);
  }
  /** Reactive counterpart of `.ring()` — drive the inset ring color from a
   *  signal (cards' dot rings success(0.5) online / fg(0.15) offline). Pass
   *  the resolved color; the `inset 0 0 0 1px` geometry is owned here. */
  bindRing(src: ReadSignal<string>): this {
    return this.bindStyle(
      "box-shadow",
      computed(() => `inset 0 0 0 1px ${src.get()}`),
    );
  }
  /** An outer blurred halo for a "lit LED" glow (server's status panel) — a
   *  soft blur plus a tight solid ring. Pass fully-resolved colors since the
   *  two layers usually want different alphas. */
  glow(blurColor: string, ringColor = blurColor): this {
    return this.shadow(`0 0 6px ${blurColor}, 0 0 0 2px ${ringColor}`);
  }
}

// Titled bordered panel — the toolkit's `.yore-panel` (css/base.css): uppercase
// dim title band + content below, in an accent-tinted bordered box. Used for
// stat cards, sidebar sections, monitor panels (internals' perf meters, VFS
// storage usage; machines' summary panels). `titleWidget` is exposed for
// per-caller overrides (same "override what differs" contract as Badge/Notice/
// FormRow); pass no title to omit the band entirely.
export class Panel extends Box {
  /** The title label — undefined when constructed without a `title`. */
  readonly titleWidget?: Label;
  constructor(title?: string) {
    super();
    this.flexCol().gap(6).border(accent(0.3)).bg(accent(0.04)).padX(10).padY(8);
    if (title !== undefined) {
      this.titleWidget = new Label()
        .size(12)
        .upper()
        .letterSpacing(0.06)
        .color(fg(0.6))
        .text(title);
      this.child(this.titleWidget);
    }
  }
  /** `.yore-panel[data-flush]` — drop the border + bg + padding, keeping just
   *  the title-on-content look (no chrome). */
  borderless(): this {
    this.borderNone().bg("transparent").padX(0).padY(0);
    return this;
  }
  /** Accent-tinted header band across the full width (machines' summary panel
   *  head — icon + title on a solid accent wash, bottom-divided from the body).
   *  Pass the row's own children (e.g. an Icon + Span); the constructor
   *  `title` is ignored when this is used. */
  headerBand(children: Widget | Widget[], color = accent(0.16)): this {
    const band = new Box()
      .flexRow()
      .gap(6)
      .m(0)
      .padX(8)
      .padY(4)
      .size("0.95em")
      .weight(700)
      .bg(color)
      .borderBottom(fg(0.12));
    for (const w of Array.isArray(children) ? children : [children]) band.child(w);
    this.prependChild(band);
    this.disposers.push(() => band.dispose());
    return this;
  }
}

// A section caption band — the small uppercase dim letter-spaced header that
// labels a group/list/panel section (scribe's dictionary panel head + sidebar
// group labels; the shape mail folders / calendar categories / settings rails
// will want). Defaults to the common 12px / 0.06em / fg(0.55) values; callers
// override size/color/padding for a tighter sidebar-group variant, and add
// `.divider()` for the bottom hairline a panel header carries. This is the
// caption ONLY — a Box/Label sits above `.upper()` styling that other
// semantically-different uses (row tags, status pills, table column headers,
// the non-theme monitor caption) deliberately do NOT share.
export class SectionHeader extends Label {
  constructor(text?: string) {
    super();
    this.size(12).upper().letterSpacing(0.06).color(fg(0.55));
    if (text !== undefined) this.text(text);
  }
  /** The bottom hairline that separates a panel/section header from its
   *  body (vs a bare inline group label, which has none). */
  divider(c = fg(0.12)): this {
    return this.borderBottom(c);
  }
}

// A label-above-value stat cell: a small dim upper-case label with a larger
// value beneath, on a faint tinted face. Extracted from internals' perf panel
// stat rows and server's status-panel info rows (`infoRow`), which both
// hand-rolled the identical two-line shape. `value` accepts a plain string/
// number or a signal for a live-updating stat.
export class StatTile extends Box {
  /** The value line — exposed so a caller can bump size/color for a headline
   *  stat (per-caller override, same contract as Badge/Notice). */
  readonly valueWidget: Label;
  constructor(label: string, value: string | number | ReadSignal<string>) {
    super();
    this.flexCol().gap(2).padY(6).padX(8).bg(fg(0.04));
    const labelWidget = new Label().color(fg(0.6)).size(11).upper().letterSpacing(0.06).text(label);
    this.valueWidget = new Label().tabularNums().size(16);
    if (typeof value === "string" || typeof value === "number") {
      this.valueWidget.text(String(value));
    } else {
      this.valueWidget.bindText(value);
    }
    this.child(labelWidget).child(this.valueWidget);
  }
}

// A multi-line text field. Ships only the near-universal box defaults (full
// width, border-box); face/behavior styling is the caller's (the adopted base
// sheet already gives it the OS control look).
export class TextArea extends Widget {
  // The platform text-input capability over this <textarea> (#627 Phase 5
  // stage 1) — value/keys/input go through it; layout-only concerns
  // (attributes, the auto-grow height math) stay on the `HTMLElement` node.
  #text: TextField;
  constructor() {
    super("textarea");
    this.wFull().boxBorder();
    this.#text = attachTextField(this.node);
    this.disposers.push(() => this.#text.dispose());
  }
  private get field(): HTMLTextAreaElement {
    return textAreaElement(this.node);
  }
  rows(n: number): this {
    this.field.rows = n;
    return this;
  }
  placeholder(s: string): this {
    this.field.placeholder = s;
    return this;
  }
  spellcheck(on: boolean): this {
    this.field.spellcheck = on;
    return this;
  }
  maxLen(n: number): this {
    this.field.maxLength = n;
    return this;
  }
  value(s: string): this {
    this.#text.setValue(s);
    return this;
  }
  getValue(): string {
    return this.#text.value();
  }
  /** Current selection/caret offsets in the textarea value. */
  getSelection(): { from: number; to: number } | null {
    const selection = this.#text.selection();
    return selection ? { from: selection.from, to: selection.to } : null;
  }
  setSelectionRange(start: number, end: number): this {
    this.#text.select({ from: start, to: end });
    return this;
  }
  /** Clear the field and collapse any auto-grow height back to one row. */
  clear(): this {
    this.#text.setValue("");
    this.field.style.height = "auto";
    this.field.style.overflowY = "hidden";
    return this;
  }
  onInput(fn: (value: string) => void): this {
    return this.own(this.#text.onInput(() => fn(this.#text.value())));
  }
  onFocus(fn: () => void): this {
    return this.own(listen(this.node, "focus", fn));
  }
  onBlur(fn: (value: string) => void): this {
    return this.own(this.#text.onBlur(() => fn(this.#text.value())));
  }
  focus(): this {
    this.#text.focus();
    return this;
  }
  /** The browser's drag-to-resize handle direction (CSS `resize`) — a
   *  request-body editor that should only grow vertically wants "vertical",
   *  not the default both-axes handle. */
  resizable(mode: "both" | "horizontal" | "vertical" | "none"): this {
    return this.set("resize", mode);
  }
  disabled(on = true): this {
    this.#text.setDisabled(on);
    return this;
  }
  bindDisabled(src: ReadSignal<boolean>): this {
    return this.own(
      effect(() => {
        this.#text.setDisabled(src.get());
      }),
    );
  }
  /** Read-only keeps focus styling (not the greyed disabled look) — a chat
   *  input that should reject edits while a reply streams but stay "live". */
  bindReadOnly(src: ReadSignal<boolean>): this {
    return this.own(
      effect(() => {
        this.#text.setReadOnly(src.get());
      }),
    );
  }
  /** Keydown as a DOM-free info object (key + shift + preventDefault) — for a
   *  chat input's Enter-to-send / Shift+Enter-newline / Escape-cancel. */
  onKeyDown(fn: (info: { key: string; shift: boolean; preventDefault: () => void }) => void): this {
    return this.own(
      this.#text.onKeys((k) => {
        if (k.kind !== "down") return;
        fn({ key: k.key, shift: k.shift, preventDefault: () => k.preventDefault() });
      }),
    );
  }
  /** Grow the textarea with its content up to `maxRows` lines, then scroll —
   *  the classic auto-growing single-line-to-multiline chat input. */
  autoGrow(maxRows = 5): this {
    const grow = () => {
      const el = this.field;
      el.style.height = "auto";
      const line = parseFloat(getComputedStyle(el).lineHeight) || 18;
      const maxPx = line * maxRows + 8;
      const scrollH = el.scrollHeight;
      el.style.height = Math.min(scrollH, maxPx) + "px";
      el.style.overflowY = scrollH > maxPx ? "auto" : "hidden";
    };
    this.own(this.#text.onInput(grow));
    return this;
  }
}

// A CodeMirror 6 source editor — wraps js/code-editor.js's createCodeEditor
// (markdown/html/wren grammars, our token-driven theme, undo history) as a
// toolkit widget. js/code-editor.js stays a plain DOM-touching .js module
// (outside the no-DOM gate, like the custom-element registrations gui-app.ts
// owns); this widget is now its ONE caller, loaded lazily via dynamic import()
// so CodeMirror never enters the shared toolkit bundle. CodeMirror's EditorView
// measures itself at construction, so it must mount only once this element is
// connected AND sized in the window's shadow root — weave/scribe hand-rolled
// that ordering per app; this widget owns the deferral via the same "wait for
// first live layout" ResizeObserver trick Canvas uses.
export interface CodeEditorSelection {
  line: number;
  col: number;
}

export class CodeEditor extends Widget {
  #handle: ReturnType<typeof createCodeEditor> | null = null;
  #doc = "";
  #language: string | null = null;
  #ro = false;
  #onChange: ((value: string) => void) | null = null;
  #onUserEdit: (() => void) | null = null;
  #onSelectionChange: ((sel: CodeEditorSelection) => void) | null = null;
  #mounted = false;

  constructor() {
    super("div");
    this.set("height", "100%").set("min-height", "0").set("min-width", "0");
    const ro = new ResizeObserver(() => {
      if (this.#mounted || !this.node.isConnected) return;
      if (!this.node.clientWidth || !this.node.clientHeight) return;
      ro.disconnect();
      void this.#mount();
    });
    ro.observe(this.node);
    this.disposers.push(() => ro.disconnect());
    this.disposers.push(() => this.#handle?.destroy());
  }

  async #mount(): Promise<void> {
    if (this.#mounted) return;
    this.#mounted = true;
    const { createCodeEditor } = await import("../../js/code-editor.ts");
    this.#handle = createCodeEditor({
      parent: this.node,
      doc: this.#doc,
      language: this.#language,
      readOnly: this.#ro,
      onChange: (v: string) => this.#onChange?.(v),
      onUserEdit: () => this.#onUserEdit?.(),
      onSelectionChange: () => this.#emitSelection(),
    });
  }

  #emitSelection(): void {
    if (!this.#onSelectionChange || !this.#handle) return;
    const state = this.#handle.view.state;
    const sel = state.selection.main;
    const line = state.doc.lineAt(sel.head);
    this.#onSelectionChange({ line: line.number, col: sel.head - line.from + 1 });
  }

  /** Set the INITIAL document text. Only takes effect before the editor has
   *  mounted; once mounted, call `.setValue()` instead. */
  doc(text: string): this {
    this.#doc = text;
    return this;
  }

  /** 'markdown' | 'html' | 'wren' | null (plain) — live-updatable after mount. */
  language(lang: string | null): this {
    this.#language = lang;
    this.#handle?.setLanguage(lang);
    return this;
  }

  readOnly(ro: boolean): this {
    this.#ro = ro;
    this.#handle?.setReadOnly(ro);
    return this;
  }

  /** Fires on EVERY doc change that wasn't a `.setValue()` call (incl. remote
   *  collab edits). */
  onChange(fn: (value: string) => void): this {
    this.#onChange = fn;
    return this;
  }

  /** Fires only on a LOCAL user input/delete transaction — the subset of
   *  onChange safe to drive a "dirty" flag from. */
  onUserEdit(fn: () => void): this {
    this.#onUserEdit = fn;
    return this;
  }

  /** Fires with the current caret's 1-based line/col on every selection
   *  change — a status-bar caret readout (Scribe). */
  onSelectionChange(fn: (sel: CodeEditorSelection) => void): this {
    this.#onSelectionChange = fn;
    return this;
  }

  /** Current document text — the pending initial doc before mount, the live
   *  CodeMirror doc after. */
  getValue(): string {
    return this.#handle ? this.#handle.getValue() : this.#doc;
  }

  /** The caret's current 1-based line/col (a status-bar readout that needs the
   *  position on a doc change, not just on selection change). `{line:1,col:1}`
   *  before the editor has mounted. */
  getSelection(): CodeEditorSelection {
    const view = this.#handle?.view;
    if (!view) return { line: 1, col: 1 };
    const sel = view.state.selection.main;
    const line = view.state.doc.lineAt(sel.head);
    return { line: line.number, col: sel.head - line.from + 1 };
  }

  /** Replace the document (doesn't count as a user edit). */
  setValue(text: string): this {
    this.#doc = text;
    this.#handle?.setValue(text);
    return this;
  }

  focus(): this {
    this.#handle?.focus();
    return this;
  }

  canUndo(): boolean {
    return this.#handle?.canUndo() ?? false;
  }
  canRedo(): boolean {
    return this.#handle?.canRedo() ?? false;
  }
  undo(): this {
    this.#handle?.undo();
    return this;
  }
  redo(): this {
    this.#handle?.redo();
    return this;
  }

  /** Append `text` on its own line at the end of the document (inserting a
   *  leading newline first unless the doc already ends with one), place the
   *  caret at `cursorOffset` inside the inserted text (or its end when
   *  omitted), and focus — the "insert a Dictionary snippet at the cursor"
   *  recipe (Scribe). No-op before the editor has mounted. */
  insertAtEnd(text: string, cursorOffset: number | null = null): this {
    const view = this.#handle?.view;
    if (!view) return this;
    const docEnd = view.state.doc.length;
    const lastChar = docEnd === 0 ? "\n" : view.state.doc.sliceString(docEnd - 1, docEnd);
    const prefix = lastChar === "\n" ? "" : "\n";
    const insert = prefix + text + "\n";
    const cursorAt =
      cursorOffset != null
        ? docEnd + prefix.length + cursorOffset
        : docEnd + prefix.length + text.length;
    view.dispatch({
      changes: { from: docEnd, insert },
      selection: { anchor: cursorAt, head: cursorAt },
    });
    view.focus();
    return this;
  }

  /** Install (array) or clear (null) a collab extension — the editor↔Yjs
   *  binding a document app's share.js builds (yCollab + undo keymap). The
   *  extension is opaque here; code-editor.js reconfigures its collab
   *  compartment with it. No-op before the editor has mounted. */
  setCollab(ext: unknown[] | null): this {
    this.#handle?.setCollab(ext);
    return this;
  }

  /** Insert `text` at the caret (replacing any selection) — the scriptable
   *  "insert at cursor" edit. Counts as a doc change (fires onChange). No-op
   *  before mount. */
  insertAtCursor(text: string): this {
    const view = this.#handle?.view;
    if (!view) return this;
    view.dispatch(view.state.replaceSelection(text));
    return this;
  }

  /** Append `text` as a new line at the END of the document (a leading
   *  newline unless the doc is empty; no trailing newline) and place the
   *  caret after it — the scriptable "add a line" edit. No-op before mount. */
  appendLine(text: string): this {
    const view = this.#handle?.view;
    if (!view) return this;
    const end = view.state.doc.length;
    const insert = (end > 0 ? "\n" : "") + text;
    view.dispatch({ changes: { from: end, insert }, selection: { anchor: end + insert.length } });
    return this;
  }

  /** Replace the ENTIRE document with `text` as an editing transaction (fires
   *  onChange — unlike setValue, which is a silent file-load reset). The
   *  scriptable "set the document to …" edit. No-op before mount. */
  replaceAll(text: string): this {
    const view = this.#handle?.view;
    if (!view) return this;
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
    return this;
  }
}

// The collaborative-session status chip — wraps the self-contained
// The collab-session status chip (a people/handshake glyph + a short state
// label, right-aligned in a StatusBar) — a standout tinted badge, not dim
// status text. Driven by show()/clear(); the owning app attaches the click
// (via the inherited .onClick) to toggle its share-info dialog. Shared by
// every document editor's collab UI (Text now; Page/Sheet/Paint next).
//
// This renders its OWN DOM (glyph + label) with inline styles — it no longer
// wraps the retired `<yore-share-status>` custom element (Phase 2a of the shell
// epic). The per-state emphasis (live teal by default, dim italic while
// connecting, amber alarm when the host drops) is driven by four CSS custom
// properties that show() sets per state; the hover wash reads `--chip-hover`
// so a single compiled `.hover()` rule stays state-aware (the disconnected
// state hovers amber, the rest teal) without a second rule per state.
export interface ShareStatusInfo {
  role?: "host" | "peer";
  state?: string;
  memberCount?: number;
  hostName?: string;
}
export class ShareStatus extends Widget {
  private label: Span;
  constructor() {
    super("div");
    this.set("display", "none") // hidden until show()
      .set("align-items", "center")
      .gap(5)
      .set("margin-left", "auto") // flush-right in the statusbar flex row
      .cursor("pointer")
      .set("color", "var(--chip-fg)")
      .set("background", "var(--chip-bg)")
      .set("border", "1px solid var(--chip-border)")
      .set("font-style", "var(--chip-style, normal)")
      .set("padding", "1px 6px")
      .hover((s) => s.bg("var(--chip-hover)"));
    this.child(new Icon("handshake").w(14).h(14).ariaHidden());
    this.label = new Span().size(12);
    this.child(this.label);
  }
  /** Show the chip for the given session status. */
  show(info: ShareStatusInfo): this {
    const { role = "host", state = "connected", memberCount = 1, hostName = "" } = info;
    // Only surface a count once someone else has actually joined.
    const here = memberCount > 1 ? ` · ${memberCount} here` : "";
    let text: string;
    if (role === "host") text = `YoreLink${here}`;
    else if (state === "connecting") text = "Connecting…";
    else if (state === "connected")
      text = (hostName ? `hosted by ${hostName} ✓` : "Connected") + here;
    else text = "Disconnected";
    this.label.text(text);
    // Per-state token palette (mirrors the retired css/yore-share-status.css).
    const el = this.node;
    const disconnected = role === "peer" && state === "disconnected";
    const connecting = role === "peer" && state === "connecting";
    if (disconnected) {
      el.style.setProperty("--chip-fg", warn());
      el.style.setProperty("--chip-bg", warn(0.15));
      el.style.setProperty("--chip-border", warn(0.45));
      el.style.setProperty("--chip-hover", warn(0.25));
      el.style.setProperty("--chip-style", "normal");
    } else if (connecting) {
      el.style.setProperty("--chip-fg", share(0.7));
      el.style.setProperty("--chip-bg", share(0.08));
      el.style.setProperty("--chip-border", share(0.25));
      el.style.setProperty("--chip-hover", share(0.25));
      el.style.setProperty("--chip-style", "italic");
    } else {
      el.style.setProperty("--chip-fg", share());
      el.style.setProperty("--chip-bg", share(0.15));
      el.style.setProperty("--chip-border", share(0.45));
      el.style.setProperty("--chip-hover", share(0.25));
      el.style.setProperty("--chip-style", "normal");
    }
    this.set("display", "inline-flex");
    return this;
  }
  /** Hide the chip (no active session). */
  clear(): this {
    this.set("display", "none");
    return this;
  }
}

// A dropdown that renders its own styled trigger (the retired yore-select
// face) and opens its options through the
// toolkit's `openPopover`/`openMenu` with `matchWidth` — the first consumer of
// the Surface/Popover primitive (sdk/gui/surface.ts) via the full menu engine
// in sdk/gui/menu.ts. Value is a string; `onChange` fires with the picked
// value. A `{ header: "Section" }` entry renders as a display-only group
// header row between options.
export interface SelectOption {
  value: string;
  label: string;
  /** px- class rendered right-aligned in the option's menu row (e.g. a
   *  star marking the factory default). */
  trailingIcon?: string;
}
export interface SelectHeader {
  header: string;
}
export type SelectEntry = SelectOption | SelectHeader;

// The dropdown chevron, resolved against this module (not the document base)
// so it works under the /pc/ subpath — same reason css-import absolutizes
// url()s.
const SELECT_CHEVRON_URL = new URL(
  "../../img/icons/pixelarticons/chevron-down-2.svg",
  import.meta.url,
).href;

function isSelectOption(e: SelectEntry): e is SelectOption {
  return !("header" in e);
}

export class Select extends Widget {
  private _entries = signal<ReadonlyArray<SelectEntry>>([]);
  private _value = signal<string>("");
  private _open = signal<boolean>(false);
  private _changeCbs: Array<(v: string) => void> = [];
  private _label: Span;
  private _handle: { close(): void } | null = null;

  constructor(options: ReadonlyArray<SelectEntry>) {
    super("div");
    // Preserve the retired yore-select closed face:
    // inline-block, VT323/14, 0.03em tracking, fg(.9) on --bg-input, accent
    // border, 4px 22px 4px 6px padding (the 22px reserves the chevron slot),
    // 18px line-height, hover wash, and the open/focus outline.
    this.set("display", "inline-block")
      .relative()
      .boxBorder()
      .noSelect()
      .cursor("pointer")
      .font("'VT323', monospace")
      .size(14)
      .letterSpacing(0.03)
      .color(fg(0.9))
      .bg(bgInput())
      .border(accent(0.4))
      .set("padding", "4px 22px 4px 6px")
      .lineHeight("18px")
      .hover((s) => s.bg(accent(0.05)))
      .selected(this._open, (s) => s.outline(`1px solid ${accent(0.6)}`).outlineOffset(-1))
      .focusStyle((s) => s.outline(`1px solid ${accent(0.6)}`).outlineOffset(-1));
    this.node.setAttribute("role", "button");
    this.node.setAttribute("tabindex", "0");
    this.own(
      effect(() => {
        if (this._open.get()) this.node.setAttribute("aria-expanded", "true");
        else this.node.removeAttribute("aria-expanded");
      }),
    );

    this._label = new Span("");
    this.child(this._label);
    // The chevron — base.css paints it as a `::after` mask; here it's a real
    // absolutely-positioned masked child (identical box: right 3, 14×14,
    // vertically centered, currentColor at 0.55 opacity).
    this.child(
      new Span()
        .absolute()
        .right(3)
        .top("50%")
        .mT(-7)
        .w(14)
        .h(14)
        .noPointer()
        .opacity(0.55)
        .mask(SELECT_CHEVRON_URL),
    );

    // Reactive label: reflect the current option's text (per-option font
    // preview isn't part of the toolkit SelectEntry, so no style mirroring).
    this.own(
      effect(() => {
        const cur = this._entries
          .get()
          .filter(isSelectOption)
          .find((o) => o.value === this._value.get());
        this._label.text(cur?.label ?? "");
      }),
    );

    this.setEntries(options);
    this.onClick(() => this.toggle());
    this.own(
      listen(this.node, "keydown", (e) => {
        const ke = e as KeyboardEvent;
        if (ke.key === "Enter" || ke.key === " ") {
          ke.preventDefault();
          this.toggle();
        }
      }),
    );
    this.own(() => this._handle?.close());
  }

  private setEntries(entries: ReadonlyArray<SelectEntry>): void {
    this._entries.set(entries);
    const selectable = entries.filter(isSelectOption);
    // untrack: this is a pure internal check ("is the current value still one
    // of the options"), not a dependency the CALLER's computation should pick
    // up. A bare `.get()` here would otherwise subscribe whatever computation
    // happens to be running when a Select is constructed (e.g. a `bindWidget`/
    // `each()` render pass) to this Select's own private `_value` signal —
    // and since that computation is exactly what CREATES the Select (and, via
    // `.value()`, may set `_value` again in the same tick), the two ends up
    // retriggering each other forever (issue #554 PR-B1: a `Select` built
    // inside Burst's panels.ts `bindWidget` blew the stack on first render).
    if (
      selectable.length &&
      !selectable.some((o) => o.value === untrack(() => this._value.get()))
    ) {
      this._value.set(selectable[0].value);
    }
  }

  private toggle(): void {
    if (this._open.get()) {
      this._handle?.close();
      return;
    }
    if (this.node.hasAttribute("disabled")) return;
    const entries = this._entries.get();
    if (!entries.some(isSelectOption)) return;
    const r = measureElement(this.node);
    const anchor = { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    this._open.set(true);
    // Dynamic import breaks the toolkit↔menu static cycle (menu.ts
    // statically imports toolkit widgets via surface.ts; the dropdown open
    // path is the only reverse edge, and it's lazy/user-triggered). Resolves
    // from cache.
    void import("./menu.ts").then(({ openMenu }) => {
      if (!this._open.get()) return; // toggled shut again before it resolved
      this._handle = openMenu({
        anchor,
        matchWidth: true,
        items: entries.map((e) =>
          isSelectOption(e)
            ? {
                label: e.label,
                trailingIcon: e.trailingIcon ? new Icon(e.trailingIcon.slice(3)) : undefined,
                current: e.value === this._value.get(),
                action: () => this.pick(e.value),
              }
            : { header: e.header },
        ),
        onClose: () => {
          this._open.set(false);
          this._handle = null;
        },
      });
    });
  }

  private pick(v: string): void {
    if (v === this._value.get()) return;
    this._value.set(v);
    for (const cb of this._changeCbs) cb(v);
  }

  /** Replace the option list imperatively (e.g. after an async load). */
  options(entries: ReadonlyArray<SelectEntry>): this {
    this.setEntries(entries);
    return this;
  }
  /** Track a reactive option list — re-sets the options whenever the signal
   *  changes (Viewer's zoom dropdown: the preset list gains an ad hoc
   *  "custom %" entry whenever the scale isn't one of the presets). */
  bindOptions(src: ReadSignal<ReadonlyArray<SelectEntry>>): this {
    return this.own(
      effect(() => {
        this.setEntries(src.get());
      }),
    );
  }
  value(v: string): this {
    this._value.set(v);
    return this;
  }
  bindValue(src: ReadSignal<string>): this {
    return this.own(
      effect(() => {
        this._value.set(src.get());
      }),
    );
  }
  /** Synchronous read of the current value (js/dialog.js's textFieldDialog
   *  reads the picked option at OK time, rather than tracking `onChange`
   *  itself — a plain signal read outside a reactive scope is a fine, cheap
   *  snapshot). */
  getValue(): string {
    return this._value.get();
  }
  onChange(fn: (value: string) => void): this {
    this._changeCbs.push(fn);
    return this;
  }
}

export class Input extends Widget {
  // The platform text-input capability over this <input> (#627 Phase 5
  // stage 1) — value/selection/keys go through it; attributes stay on `HTMLElement`.
  #text: TextField;
  /** `bare: true` skips the default single-field chrome — for composite
   *  fields (an IP octet group) where the CONTAINER is the visual text box
   *  and each inner input is a chromeless cell. */
  constructor(opts: { bare?: boolean } = {}) {
    super("input");
    this.field.type = "text";
    this.#text = attachTextField(this.node);
    this.disposers.push(() => this.#text.dispose());
    if (opts.bare) return;
    this.grow()
      .minW(0)
      .h(26)
      .boxBorder()
      .padX(8)
      .bg("var(--bg-input)")
      .color(fg())
      .border(accent(0.4))
      .size(16)
      .focusStyle((i) => i.outline("none").border(accent(0.8)));
  }
  /** Flat-until-focused text field used by address bars and compact editors. */
  flat(): this {
    return this.font("'VT323', monospace")
      .size(14)
      .letterSpacing(0.02)
      .color(fg(0.85))
      .bg("transparent")
      .border("transparent")
      .padY(2)
      .padX(6)
      .outline("none")
      .minW(0)
      .hover((i) => i.bg(accent(0.06)).border(accent(0.25)))
      .focusStyle((i) => i.bg(bgWindow()).border(accent(0.55)).color(fg()));
  }
  private get field(): HTMLInputElement {
    return inputElement(this.node);
  }
  /** The `<input type>` — "text" by default. The native pickers are a
   *  documented toolkit gap (CLAUDE.md § "Known gaps"), so a caller that
   *  genuinely wants one ("color" for Page's foreColor swatch, "search" for
   *  a find field) selects it here rather than reaching for the element.
   *  Value/selection/keys keep going through the `TextField` capability. */
  type(t: string): this {
    this.field.type = t;
    return this;
  }
  placeholder(s: string): this {
    this.field.placeholder = s;
    return this;
  }
  value(s: string): this {
    this.#text.setValue(s);
    return this;
  }
  /** Track a reactive value — re-sets the field whenever the signal changes
   *  (Viewer's page-number field: dom-host.js drives it off the current
   *  page). Skips the write when already equal so typing doesn't fight
   *  itself if the caller also echoes input back through the same signal. */
  bindValue(src: ReadSignal<string>): this {
    return this.own(
      effect(() => {
        const v = src.get();
        if (this.#text.value() !== v) this.#text.setValue(v);
      }),
    );
  }
  getValue(): string {
    return this.#text.value();
  }
  /** Read-only keeps the text-box chrome (and selection/copy) — not the
   *  greyed `disabled` look. TCP/IP's identity-derived IPv6 fields use this. */
  readOnly(on = true): this {
    this.#text.setReadOnly(on);
    return this;
  }
  clear(): this {
    this.#text.setValue("");
    return this;
  }
  maxLen(n: number): this {
    this.field.maxLength = n;
    return this;
  }
  spellcheck(on: boolean): this {
    this.field.spellcheck = on;
    return this;
  }
  autocomplete(mode: "on" | "off"): this {
    this.field.autocomplete = mode;
    return this;
  }
  autocapitalize(mode: "off" | "sentences"): this {
    this.field.autocapitalize = mode;
    return this;
  }
  inputMode(mode: "numeric"): this {
    this.field.inputMode = mode;
    return this;
  }
  numericBounds(opts: { min?: number; max?: number; step?: number }): this {
    if (opts.min == null) this.field.removeAttribute("min");
    else this.field.min = String(opts.min);
    if (opts.max == null) this.field.removeAttribute("max");
    else this.field.max = String(opts.max);
    if (opts.step == null) this.field.removeAttribute("step");
    else this.field.step = String(opts.step);
    return this;
  }
  disabled(on = true): this {
    this.#text.setDisabled(on);
    return this;
  }
  bindDisabled(src: ReadSignal<boolean>): this {
    return this.own(effect(() => this.#text.setDisabled(src.get())));
  }
  onInput(fn: (value: string) => void): this {
    return this.own(this.#text.onInput(() => fn(this.#text.value())));
  }
  /** Commit a native editing gesture (`change`), distinct from live input. */
  onCommit(fn: (value: string) => void): this {
    return this.own(listen(this.node, "change", () => fn(this.#text.value())));
  }
  onFocus(fn: () => void): this {
    return this.own(listen(this.node, "focus", fn));
  }
  onEnter(fn: (value: string) => void): this {
    return this.own(
      this.#text.onKeys((k) => {
        if (k.kind === "down" && k.key === "Enter") {
          k.preventDefault();
          fn(this.#text.value());
        }
      }),
    );
  }
  onEscape(fn: () => void): this {
    return this.own(
      this.#text.onKeys((k) => {
        if (k.kind === "down" && k.key === "Escape") {
          k.preventDefault();
          fn();
        }
      }),
    );
  }
  onBlur(fn: (value: string) => void): this {
    return this.own(this.#text.onBlur(() => fn(this.#text.value())));
  }
  /** The platform key stream (`KeySample`: kind, key/code, modifiers,
   *  `preventDefault`/`consume`) — for a field whose behavior needs a MODIFIER
   *  chord the semantic hooks can't express (Page's find bar: Enter steps to
   *  the next match, Shift+Enter to the previous). Prefer `onEnter`/`onEscape`/
   *  `onKey` when the key alone is enough. */
  onKeys(fn: (k: KeySample) => void): this {
    return this.own(this.#text.onKeys(fn));
  }
  /** Raw key hook for editing behaviors the semantic hooks don't cover
   *  (auto-advance on "."). Receives the key string and a preventDefault. */
  onKey(fn: (key: string, preventDefault: () => void) => void): this {
    return this.own(
      this.#text.onKeys((k) => {
        if (k.kind !== "down") return;
        fn(k.key, () => k.preventDefault());
      }),
    );
  }
  focus(): this {
    this.#text.focus();
    return this;
  }
  /** Focus and select the whole value (the "rename this" affordance). */
  selectAll(): this {
    this.#text.focus();
    this.#text.selectAll();
    return this;
  }
  /** Set the selection/caret range (caret-to-end is `setSelectionRange(n, n)`) —
   *  the granular counterpart to `selectAll`, for a caller that focuses on its
   *  own schedule (path-bar's rAF, after the bar attaches). */
  setSelectionRange(start: number, end: number): this {
    this.#text.select({ from: start, to: end });
    return this;
  }
  /** Focus + caret-to-end on the next microtask (after the element mounts). */
  autofocus(): this {
    queueMicrotask(() => {
      this.#text.focus();
      const n = this.#text.value().length;
      this.#text.select({ from: n, to: n });
    });
    return this;
  }
}

// A find/filter bar — the "search glyph + text field + optional trailing
// count + clear affordance" recipe every in-window find bar agrees on
// (Filer's recursive-name find, Mail/Atlas-style live filters). Bakes in
// only the shared shape (a chromeless inset row, borderless input, a
// GhostButton clear icon that appears once there's text to clear) — the
// scoping text ("in <folder>"), the match count, and the search LOGIC
// (walk/filter/debounce) all stay app-specific, wired through `store.ts`.
//
// Value is a two-way Signal: typing updates it (debounce, if any, is the
// caller's — wire an effect off the signal), and `.value(s)`/imperative
// clear via the built-in button both flow back through it. `onEnter`/
// `onEscape` mirror Input's — Escape is normally wired to close the bar.
export class SearchField extends Box {
  private input: Input;
  constructor(value: Signal<string>, opts: { placeholder?: string } = {}) {
    super();
    this.flexRow().gap(6).padX(8).padY(4).items("center");
    this.child(new Icon("search").w(14).h(14).opacity(0.6));
    this.input = new Input({ bare: true })
      .grow()
      .minW(0)
      .h(20)
      .boxBorder()
      .bg("transparent")
      .border("transparent")
      .color(fg())
      .size(14)
      .focusStyle((i) => i.outline("none"))
      .placeholder(opts.placeholder ?? "Find")
      .ariaLabel(opts.placeholder ?? "Find")
      .onInput((v) => value.set(v));
    this.own(
      effect(() => {
        const v = value.get();
        if (this.input.getValue() !== v) this.input.value(v);
      }),
    );
    this.child(this.input);
    const clear = new GhostButton()
      .p(0)
      .minW(0)
      .w(16)
      .h(16)
      .inlineFlex()
      .justify("center")
      .color(fg(0.6))
      .tooltip("Clear")
      .ariaLabel("Clear")
      .bindVisible(computed(() => value.get().length > 0))
      .child(new Icon("close").w(11).h(11))
      .onClick(() => {
        value.set("");
        this.input.focus();
      });
    this.child(clear);
  }
  spellcheck(on: boolean): this {
    this.input.spellcheck(on);
    return this;
  }
  /** Trailing content after the input/clear button — a match-count Label. */
  trailing(w: Widget): this {
    this.child(w);
    return this;
  }
  onEnter(fn: (value: string) => void): this {
    this.input.onEnter(fn);
    return this;
  }
  onEscape(fn: () => void): this {
    this.input.onEscape(fn);
    return this;
  }
  /** Fires on blur — e.g. dismissing a live suggestion dropdown shortly
   *  after focus leaves (Atlas's city search). */
  onBlur(fn: (value: string) => void): this {
    this.input.onBlur(fn);
    return this;
  }
  onKeys(fn: (key: KeySample) => void): this {
    this.input.onKeys(fn);
    return this;
  }
  /** Focus + select-all — the "reveal and let them type" affordance. */
  focus(): this {
    this.input.selectAll();
    return this;
  }
}

// A 2D drawing surface — GPUI's `canvas()` element (a paint closure, not a
// retained child tree). The imperative-handle problem is solved WITHOUT leaking
// the DOM into app code: the toolkit owns the <canvas> element and lazily
// `transferControlToOffscreen()`s it when drawing is first requested, so the
// same Widget can instead transfer its untouched surface to a worker before a
// local context is claimed. The context a local app draws with is a
// real OffscreenCanvasRenderingContext2D — a WebWorker-lib type, legal under
// the app no-DOM gate (tsconfig.nodom.json compiles against es2022+webworker).
//
// Sizing: the widget's CSS box is the source of truth (size it with the normal
// fluent methods — .w()/.h()/.grow()/.fill()). A ResizeObserver mirrors the CSS
// size into the offscreen bitmap at devicePixelRatio and pre-scales the
// transform, so paint callbacks draw in CSS pixels and stay crisp on HiDPI.
//
// Two callback styles, composable:
//   .paint(fn)   — reactive: runs now and re-runs whenever a signal it reads
//                  changes (and on resize). GPUI's canvas paint closure.
//   .onFrame(fn) — a rAF loop (dt seconds) for continuous animation; starts
//                  when the widget connects, stops on dispose.
// The ctx handed to callbacks is stable for the widget's lifetime, so an app
// that truly wants a held reference can capture it from the first paint.
export interface CanvasSize {
  readonly w: number;
  readonly h: number;
}
export interface CanvasPointer {
  readonly x: number;
  readonly y: number;
}
export class Canvas extends Widget {
  #off: OffscreenCanvas | null = null;
  #ctx: OffscreenCanvasRenderingContext2D | null = null;
  #transferredToWorker = false;
  #contextOptions: { readonly willReadFrequently?: boolean } | undefined;
  #size = signal<CanvasSize>({ w: 0, h: 0 });
  #fixed: CanvasSize | null = null;

  constructor(contextOptions?: { readonly willReadFrequently?: boolean }) {
    super("canvas");
    // Kill the inline-element baseline gap; ride the style layer so a later
    // state flush can't clobber it.
    this.set("display", "block");
    this.#contextOptions = contextOptions;
    const ro = new ResizeObserver(() => this.#measure());
    ro.observe(this.node);
    this.disposers.push(() => ro.disconnect());
  }

  #ensureContext(): OffscreenCanvasRenderingContext2D {
    if (this.#transferredToWorker) {
      throw new Error("Canvas: rendering control belongs to a worker");
    }
    if (this.#ctx) return this.#ctx;
    const off = (this.node as HTMLCanvasElement).transferControlToOffscreen();
    const ctx = off.getContext("2d", this.#contextOptions);
    if (!ctx) throw new Error("Canvas: 2d context unavailable");
    this.#off = off;
    this.#ctx = ctx;
    if (this.#fixed) {
      off.width = this.#fixed.w;
      off.height = this.#fixed.h;
      this.#size.set(this.#fixed);
    } else {
      this.#measure();
    }
    return ctx;
  }

  /** The offscreen 2D context owned by this canvas widget. */
  context(): OffscreenCanvasRenderingContext2D {
    return this.#ensureContext();
  }

  /** Compatibility spelling used by existing drawing owners. */
  ctx(): OffscreenCanvasRenderingContext2D {
    return this.#ensureContext();
  }

  /** Transfer this canvas to a worker before any local 2D context is claimed.
   *  The worker chooses and owns its rendering context. */
  transferToWorker(width: number, height: number): OffscreenCanvas {
    if (this.#ctx || this.#off || this.#transferredToWorker) {
      throw new Error("Canvas: rendering control was already claimed");
    }
    const off = (this.node as HTMLCanvasElement).transferControlToOffscreen();
    off.width = width;
    off.height = height;
    this.#off = off;
    this.#transferredToWorker = true;
    return off;
  }

  /** Device-pixel ratio used when a caller sizes a fixed backing store. */
  dpr(): number {
    return globalThis.devicePixelRatio || 1;
  }

  /** Fixed-resolution backing store: the bitmap stays exactly w×h device
   *  pixels regardless of CSS size or dpr, and paint callbacks draw in
   *  BACKING pixels (identity transform). Pair with `.pixelated()` + a larger
   *  CSS box for the deliberate low-res retro upscale (clock's analog face).
   *  Without this, the bitmap tracks the CSS box at devicePixelRatio. */
  backing(w: number, h: number): this {
    this.#fixed = { w, h };
    const ctx = this.#ensureContext();
    ctx.canvas.width = w;
    ctx.canvas.height = h;
    this.#size.set({ w, h });
    return this;
  }

  setBacking(w: number, h: number): this {
    return this.backing(w, h);
  }

  clientBox(): { width: number; height: number; dpr: number } {
    return {
      width: this.node.clientWidth,
      height: this.node.clientHeight,
      dpr: this.dpr(),
    };
  }

  clientRect(): Rect {
    return this.rect();
  }

  computedStyle(property: string): string {
    return getComputedStyle(this.node).getPropertyValue(property);
  }

  fitBackingToClientBox(): { width: number; height: number; dpr: number } {
    const box = this.clientBox();
    if (box.width && box.height) {
      this.#fixed = null;
      const ctx = this.#ensureContext();
      ctx.canvas.width = Math.round(box.width * box.dpr);
      ctx.canvas.height = Math.round(box.height * box.dpr);
      this.#size.set({ w: box.width, h: box.height });
    }
    return box;
  }

  #measure(): void {
    if (this.#fixed) return; // bitmap is pinned; the CSS box only scales it
    const dpr = globalThis.devicePixelRatio || 1;
    const w = this.node.clientWidth;
    const h = this.node.clientHeight;
    if (!w || !h) return;
    if (this.#ctx) {
      this.#ctx.canvas.width = Math.round(w * dpr);
      this.#ctx.canvas.height = Math.round(h * dpr);
    }
    this.#size.set({ w, h });
  }

  #applyTransform(): void {
    const dpr = this.#fixed ? 1 : globalThis.devicePixelRatio || 1;
    this.#ensureContext().setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  /** Reactive paint: runs once the widget has a size, and again whenever a
   *  signal read inside `fn` changes — or the widget resizes. Draw in CSS
   *  pixels (backing pixels under `.backing()`); the transform is pre-applied. */
  paint(fn: (ctx: OffscreenCanvasRenderingContext2D, size: CanvasSize) => void): this {
    const ctx = this.#ensureContext();
    return this.own(
      effect(() => {
        const size = this.#size.get();
        if (!size.w) return;
        this.#applyTransform();
        fn(ctx, size);
      }),
    );
  }

  /** Animation loop: `fn(dt, ctx, size)` per frame (dt in seconds) while the
   *  widget lives; cancelled on dispose. Skips frames until sized. */
  onFrame(
    fn: (dt: number, ctx: OffscreenCanvasRenderingContext2D, size: CanvasSize) => void,
  ): this {
    const ctx = this.#ensureContext();
    let raf = 0;
    let last = performance.now();
    const loop = (t: number) => {
      const dt = Math.min((t - last) / 1000, 0.1);
      last = t;
      const size = this.#size.get();
      if (size.w) {
        this.#applyTransform();
        fn(dt, ctx, size);
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    this.disposers.push(() => cancelAnimationFrame(raf));
    return this;
  }

  onPointerMove(fn: (point: CanvasPointer) => void): this {
    return this.own(
      listen(this.node, "pointermove", (event) => {
        const pointer = event as PointerEvent;
        fn({ x: pointer.offsetX, y: pointer.offsetY });
      }),
    );
  }

  onPointerLeave(fn: () => void): this {
    return this.own(listen(this.node, "pointerleave", fn));
  }

  focus(): this {
    this.node.focus();
    return this;
  }

  blur(): this {
    this.node.blur();
    return this;
  }
}

// A reactive list backed by Solid's mapArray — GPUI's keyed list, retained.
// Each item kept by REFERENCE across updates keeps its rendered Widget (and
// thus its live DOM: hover, focus, caret, scroll); only new items render, only
// removed items dispose. The model must return stable object references for the
// same logical item (re-sort/re-filter the same objects, don't recreate them) —
// which is the norm for a store-backed list. For huge lists use `virtualList`.
export function each<T, W extends Widget = Box>(
  items: ReadSignal<T[]>,
  render: (item: T) => Widget,
  host?: W,
): W {
  const box = host ?? (new Box() as Widget as W);
  box.own(
    root((dispose) => {
      // Retained per-item scope: onCleanup disposes that row's Widget when its
      // item leaves the list (or the whole list tears down).
      const rows = mapArray(
        () => items.get(),
        (item) => {
          const w = render(item);
          onCleanup(() => w.dispose());
          return w;
        },
      );
      // Re-assert child order on every change. appendChild MOVES an existing
      // node (cheap, state-preserving) and inserts new ones in list order;
      // removed rows already detached themselves via their onCleanup/dispose.
      effect(() => {
        box.reconcileChildren(rows());
      });
      return dispose;
    }),
  );
  return box;
}

// A render helper whose children are owned and disposed by the reactive scope
// around it, not by Widget.child(). Keeping this concrete owner private avoids
// exposing a second public child-composition API just for retained/virtual
// renderers.
class ReactiveContent extends Box {
  setRenderedChildren(children: Widget[]): void {
    this.node.replaceChildren();
    for (const child of children) this.appendWidget(child);
  }
}

class VirtualScroll extends Box {
  createVirtualizer(opts: {
    count: number;
    estimateSize: () => number;
    overscan: number;
    onChange: () => void;
  }): Virtualizer {
    return new Virtualizer({
      ...opts,
      getScrollElement: () => this.node,
      scrollToFn: elementScroll,
      observeElementRect,
      observeElementOffset,
    });
  }
}

// A virtualized reactive list — GPUI's `uniform_list`, on @tanstack/virtual-core.
// Only the visible index window is rendered (fixed row height), so a huge list
// stays a few dozen DOM nodes. Returns the scroll container; `items` drives the
// count, and scrolling re-derives the window. `scrollToIndex` jumps to a row.
export function virtualList<T>(
  items: ReadSignal<T[]>,
  opts: { estimateSize: number; overscan?: number },
  render: (item: T, index: number) => Widget,
): Box & { scrollToIndex(i: number): void } {
  const scroll = new VirtualScroll().scrollY().relative();
  const spacer = new ReactiveContent().relative().wFull();
  scroll.child(spacer);

  let data: T[] = [];
  let rows: Widget[] = [];
  let virt: Virtualizer | null = null;
  let cleanup: Dispose | null = null;
  const clearRows = () => {
    for (const w of rows) w.dispose();
    rows = [];
  };
  const paint = () => {
    if (!virt) return;
    spacer.h(virt.getTotalSize());
    clearRows();
    const nextRows: Widget[] = [];
    for (const vi of virt.getVirtualItems()) {
      const w = render(data[vi.index], vi.index);
      w.absolute().top(0).left(0).right(0).translate(0, vi.start);
      nextRows.push(w);
    }
    spacer.setRenderedChildren(nextRows);
    rows = nextRows;
  };
  const rebuild = () => {
    cleanup?.();
    clearRows();
    virt = scroll.createVirtualizer({
      count: data.length,
      estimateSize: () => opts.estimateSize,
      overscan: opts.overscan ?? 8,
      onChange: paint,
    });
    cleanup = virt._didMount();
    virt._willUpdate();
    paint();
  };
  scroll.own(
    effect(() => {
      data = items.get();
      rebuild();
    }),
  );
  scroll.own(() => {
    cleanup?.();
    clearRows();
  });
  return Object.assign(scroll, {
    scrollToIndex: (i: number) => virt?.scrollToIndex(i, { align: "start" }),
  });
}

// Lazy resource loading for big scrollable collections: ONE IntersectionObserver
// (per hydrator, not per tile) tells each observed widget when it enters/leaves
// the viewport (+margin), so tiles fetch their image/mask on demand and release
// it when scrolled away — the browser's image cache stays bounded to roughly
// "visible + buffer" instead of accumulating everything the user scrolled past.
// A widget is auto-unobserved when it disposes; the whole hydrator dies with
// `scrollRoot`.
export interface ViewportHydrator {
  observe(w: Widget, onShow: () => void, onHide: () => void): void;
}
export function viewportHydrator(scrollRoot: Widget, marginPx = 200): ViewportHydrator {
  return scrollRoot.createViewportHydrator(marginPx);
}

// A reactive single-child slot: re-runs `render` (and swaps the child) whenever
// a signal it reads changes — the localized analog of GPUI re-rendering one
// element. Use for a per-item conditional (editor↔label) so toggling it touches
// only that slot, not the whole list.
export function bindWidget(render: () => Widget): Box {
  const box = new ReactiveContent();
  let current: Widget | null = null;
  box.own(
    effect(() => {
      current?.dispose();
      current = render();
      box.setRenderedChildren([current]);
    }),
  );
  box.own(() => current?.dispose());
  return box;
}

// ── animation: the public seams (Widget.transition/enter/exit/play live on
// the class above; these three are the free-function half of the surface —
// keyframe REGISTRATION and genuinely imperative motion). No raw CSS string
// ever crosses into app code: `keyframes()` takes typed frame objects (the
// same `StyleMap` shape styleRule() itself uses), and `animate`/`rafTween`
// take plain data, never a DOM `Keyframe`/`KeyframeAnimationOptions` type —
// deliberately, so a toolkit app (compiled DOM-free under
// tsconfig.nodom.json's webworker-only lib) can call them without needing
// lib.dom's Web Animations types to resolve. The DOM types only appear
// inside this file's OWN implementation, which the no-DOM gate ignores
// (scripts/check-app-nodom.mjs only fails on diagnostics under js/apps/).

/** Register a typed `@keyframes` block once in the shared styleRule sheet —
 *  content-deduped (see `keyframesRegisteredName` in style-rule.ts). Returns
 *  a `Keyframes` handle whose `.name` is the ACTUAL registered animation
 *  name (content-hashed, not the raw `name` argument) — pass the handle to
 *  `Widget.play()`, or reference `.name` in a `styleRule()` `animation`
 *  value for a CSS-state-driven loop (Throbber's hover/loading spin). */
export function keyframes(name: string, frames: Record<string, RuleStyleMap>): Keyframes {
  return styleKeyframes(name, frames);
}
export type { Keyframes } from "./style-rule.ts";

/** A single Web-Animations keyframe, expressed as plain property → value
 *  data (no DOM `Keyframe` type — see the section comment above). */
export type AnimFrame = Record<string, string | number>;
export interface AnimateOpts {
  duration: number;
  easing?: string;
  iterations?: number;
  fill?: "none" | "forwards" | "backwards" | "both" | "auto";
}
/** Awaitable WAAPI wrapper — genuinely imperative motion the CSS-backed
 *  surface above can't express (an ad hoc multi-keyframe sequence driven by
 *  runtime data, not a named, reusable `@keyframes` block). Under
 *  prefers-reduced-motion, jumps straight to the LAST frame's styles and
 *  resolves immediately — no animation runs at all. */
export function animate(w: Widget, frames: AnimFrame[], o: AnimateOpts): Promise<void> {
  if (prefersReducedMotion()) {
    const last = frames[frames.length - 1];
    return last ? w.exit(last, 0) : Promise.resolve();
  }
  return w.animateFrames(frames, o);
}

/** A raw rAF-driven tween: calls `onFrame(t)` once per frame with `t` going
 *  0 → 1 over `ms` milliseconds, resolving after the final frame. For
 *  driving something no CSS/WAAPI primitive fits (a canvas-drawn easing, a
 *  scroll-position tween coupled to app state). Under prefers-reduced-motion,
 *  fires `onFrame(1)` once (the settled end state) and resolves immediately. */
export function rafTween(o: { ms: number; onFrame: (t: number) => void }): Promise<void> {
  if (prefersReducedMotion()) {
    o.onFrame(1);
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const start = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / o.ms);
      o.onFrame(t);
      if (t < 1) requestAnimationFrame(step);
      else resolve();
    };
    requestAnimationFrame(step);
  });
}
