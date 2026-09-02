// Legacy DOM-backed Widget implementation.
// Private compatibility layer for the remaining classic DOM consumers.
import { effect, type ReadSignal } from "../../reactive.ts";
import {
  styleRule,
  transitionValue,
  type StyleMap as RuleStyleMap,
  type StyleValue,
  type Keyframes,
} from "../../style-rule.ts";
import { snapWithElastic } from "../../drag-math.ts";
import { type ReorderableOpts } from "../../drag-reorder.ts";
import {
  keySampleFrom,
  onElementPointerStream,
  pointerSampleFrom,
  type DelegatedDragEvent,
  type DelegatedTarget,
  type DragData,
  type DragMechanics,
  type KeySample,
  type PointerSample,
  type PointerStreamOpts,
  type Rect,
} from "../../../platform/dom.ts";
import { DomWidgetRenderer } from "../../../platform/renderer/dom-renderer.ts";
import { WidgetNode } from "../../widget-kernel.ts";
import { prefersReducedMotion } from "../../motion-preference.ts";
import { accent, bgWindow } from "./style.ts";

type Dispose = () => void;

/** A single Web-Animations keyframe, expressed as plain property → value data. */
export type AnimFrame = Record<string, string | number>;
export interface AnimateOpts {
  duration: number;
  easing?: string;
  iterations?: number;
  fill?: "none" | "forwards" | "backwards" | "both" | "auto";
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
// Host-provided tooltip wiring. The toolkit can't import the host's tooltip
// module without coupling sdk/gui to the js/ tree, so the host registers one
// at boot (gui-app.ts) and `Widget.tooltip(text)` routes through it.
let tooltipProvider: ((el: HTMLElement, text: string) => void) | null = null;
export function setTooltipProvider(fn: (el: HTMLElement, text: string) => void): void {
  tooltipProvider = fn;
}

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
  private _enterGeneration = 0;
  private _enterResting = new Map<
    string,
    { readonly value: string; readonly priority: string; generation: number }
  >();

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
  child(w: Widget | WidgetNode): this {
    if (w instanceof WidgetNode) {
      this.mountWidgetRoot(w);
      return this;
    }
    this.node.append(w.node);
    this.disposers.push(() => w.dispose());
    return this;
  }
  children(ws: readonly (Widget | WidgetNode)[]): this {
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
  private inlineStyle() {
    return this.node.style;
  }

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
  /** A composed CSS transform when multiple operations must share one box. */
  transform(value: string): this {
    return this.set("transform", value);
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
   *  next frame restore each property's prior inline value so the
   *  just-installed `.transition()` runs the element to its base/resting
   *  style — the `.fade-in`/`.visible` open shape, generalized. `from`'s keys
   *  are plain CSS property names (kebab-case), matching every other Widget
   *  style setter's convention. Under
   *  prefers-reduced-motion this is a no-op: the element is simply never
   *  moved off its resting style, so there's nothing to jump FROM. */
  enter(from: Record<string, StyleValue>, ms = 200): this {
    if (prefersReducedMotion()) return this;
    const style = this.inlineStyle();
    const generation = ++this._enterGeneration;
    const resting = new Map(
      Object.keys(from).map((prop) => {
        const prior = this._enterResting.get(prop) ?? {
          value: style.getPropertyValue(prop),
          priority: style.getPropertyPriority(prop),
          generation,
        };
        prior.generation = generation;
        this._enterResting.set(prop, prior);
        return [prop, prior] as const;
      }),
    );
    this.transition(Object.keys(from).join(", "), ms);
    for (const [prop, val] of Object.entries(from)) style.setProperty(prop, String(val));
    void this.node.offsetHeight; // commit `from` before clearing it next frame
    requestAnimationFrame(() => {
      for (const [prop, prior] of resting) {
        if (this._enterResting.get(prop)?.generation !== generation) continue;
        if (prior.value) style.setProperty(prop, prior.value, prior.priority);
        else style.removeProperty(prop);
        this._enterResting.delete(prop);
      }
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
    v:
      | ""
      | "none"
      | "block"
      | "contents"
      | "flex"
      | "grid"
      | "inline"
      | "inline-block"
      | "inline-flex",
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
  mountWidgetRoot(root: WidgetNode): Dispose {
    const mounted = root.mount(new DomWidgetRenderer(), this.node);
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
  /** Reactively show/hide while preserving the widget's fluent display mode. */
  bindHidden(src: ReadSignal<boolean>): this {
    this.disposers.push(
      effect(() => {
        this.setHidden(src.get());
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
