// sdk/platform/dom.ts — shared browser mechanics and typed event projections.
//
// Widget owns its HTMLElement directly. This module contains the reusable DOM
// operations needed by imperative owners and projects browser events into the
// existing value-level samples used by DOM-free callers.

import { windowAt, windowHandle, type WindowHandle } from "./window.ts";
import type { ClientHintNavigator } from "./types/browser.ts";
import type {
  PointerSample,
  PointerStreamCtl,
  PointerStreamOpts,
} from "./renderer/pointer-stream-contract.ts";

export { setDevHook } from "./dev-hooks.ts";

export type Dispose = () => void;
export type {
  PointerSample,
  PointerStreamCtl,
  PointerStreamOpts,
} from "./renderer/pointer-stream-contract.ts";

// The window-manager's `.yore-window` selector (js/window-manager/window-el.ts's
// `WINDOW_SEL`) — inlined as a literal (not imported) so `sdk/platform/`
// doesn't take a dependency on `js/`. Same rationale + duplicate literal as
// `engine-host.ts`'s private copy; keep both in sync if the window frame's
// class ever changes.
const TK_WINDOW_SEL = ".yore-window";

/** Resolve the one pointer-routing fact wallpaper games need without exposing
 * a selector or composed DOM path to their value-level input contract. */
function overInteractiveChrome(event: Event): boolean {
  return event.composedPath().some((node) => {
    if (!(node instanceof Element)) return false;
    const tag = node.tagName.toLowerCase();
    return (
      node.classList.contains("yore-window") ||
      node.id === "yore-taskbar" ||
      tag === "yore-desktop-icon" ||
      tag === "a" ||
      tag === "button" ||
      tag === "input" ||
      tag === "textarea" ||
      tag === "select" ||
      tag === "label"
    );
  });
}

/** A layout rectangle, in CSS pixels relative to the viewport — the DOM-free
 *  shape of `getBoundingClientRect()`. The toolkit anchors menus/click-info to
 *  these bounds without ever naming `DOMRect`. */
export interface Rect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

/** One key transition (keydown or keyup) from `onElementKeys` or the module-level
 *  `onGlobalKeys` — plain data, never a raw `KeyboardEvent`. `key`/`code` are
 *  the DOM strings verbatim (`key` is the logical character, `code` the
 *  physical position — SDL/engine ports key off `code`), but the SAMPLE
 *  itself is ours: nothing above `sdk/platform/` may cast an `Event` back to
 *  `KeyboardEvent`. `consume()` is `preventDefault()` + `stopPropagation()` on
 *  the underlying event, exposed as a method rather than handing back the
 *  event itself — a caller marks a key "handled" without ever touching DOM. */
export interface KeySample {
  readonly kind: "down" | "up";
  readonly key: string;
  readonly code: string;
  /** The legacy numeric `KeyboardEvent.keyCode` — deprecated, but still the
   *  fallback lookup key for translators that predate `.code` (v86's ported
   *  `KeyboardAdapter` scancode map, `v86-keymap.ts`'s `KEYCODE_MAP`). 0 when
   *  the browser doesn't report one. */
  readonly keyCode: number;
  /** `KeyboardEvent.location` (0 standard / 1 left / 2 right / 3 numpad) —
   *  same rationale as `keyCode`. */
  readonly location: number;
  readonly repeat: boolean;
  readonly shift: boolean;
  readonly alt: boolean;
  readonly ctrl: boolean;
  readonly meta: boolean;
  /** Whether the key transition landed while a text input is focused (an
   *  `<input>`/`<textarea>`/`<select>`/contentEditable, resolved off the
   *  composed path so it pierces shadow roots). A DOM-free replacement for the
   *  `isTextInput(event)` guard that global-shortcut handlers (a wallpaper
   *  game's "R restarts") use to yield while the user is typing — the host
   *  computes it so the handler never reads `activeElement`/the event target,
   *  the same posture as the toolkit's `KeyInfo.inText`. */
  readonly inText: boolean;
  /** Whether the key transition landed DURING an IME composition
   *  (`KeyboardEvent.isComposing`) — same rationale as `inText`: the host
   *  computes it so a program never asks the DOM. Required for the honest
   *  handling of Enter and Escape in a text editor — a composition's
   *  candidate-confirm Enter arrives with `composing: true` and must not be
   *  treated as a commit (#627 Phase 5, Decision 3). */
  readonly composing: boolean;
  /** `preventDefault()` alone (no `stopPropagation()`) — for a caller that
   *  must suppress the browser's default action for a shortcut (e.g. a
   *  terminal's ⌘T/⌘W tab commands, which would otherwise open/close a real
   *  browser tab) without also stopping the key from bubbling to any other
   *  listener, unlike `consume()`. Mirrors `PointerSample`'s separate
   *  `preventDefault()`/`consume()` pair. */
  preventDefault(): void;
  consume(): void;
}

/** One wheel tick from `onElementWheel` — plain data, never a raw `WheelEvent`.
 *  `x`/`y` are client coordinates (where the wheel event landed); `dx`/`dy`
 *  are ALWAYS normalized to CSS pixels, regardless of the browser's reported
 *  `deltaMode` (line- or page-based wheels are scaled up first), so a caller
 *  never has to branch on the mode itself. */
export interface WheelSample {
  readonly x: number;
  readonly y: number;
  readonly dx: number;
  readonly dy: number;
  /** The browser's verbatim `deltaY`, un-normalized (no `deltaMode` scaling)
   *  — for a guest protocol that forwards the raw wheel event to a non-browser
   *  input model (DOSBox's SDL1 wheel injection), where the normalized `dy`
   *  would overstate a line- or page-mode tick by up to 16x. */
  readonly rawDy: number;
  readonly shift: boolean;
  readonly ctrl: boolean;
  /** `preventDefault()` alone (no `stopPropagation()`) — for a caller that
   *  must suppress the browser's default scroll/zoom without also stopping
   *  the wheel event from bubbling to any other listener. Mirrors
   *  `KeySample`/`PointerSample`'s separate `preventDefault()`/`consume()`
   *  pair. */
  preventDefault(): void;
  consume(): void;
}

/** Options for `onElementPointerStream` — a free-running pointer observation
 *  stream on ONE element (down/move/up/cancel), distinct from the capture-drag
 *  GESTURE `onElementDrag` already provides: a paint canvas or a game that
 *  hit-tests/paints on every move (not just during a drag) rides this instead.
 *  `capture: true` calls `setPointerCapture` on down, so move/up/cancel keep
 *  arriving for that pointer even once it leaves the element's bounds (or the
 *  browser viewport) — the reliable-release shape a held button state (a
 *  "firing" flag) needs so it can never get stuck on. Without `capture`, move
 *  only fires while the pointer is physically over the element, same as a
 *  plain DOM listener. */
const NOOP_STREAM_CTL: PointerStreamCtl = { capture: () => {} };
// Shared KeyboardEvent → KeySample / WheelEvent → WheelSample conversions,
// used by both the element-scoped (`onElementKeys`/`onWheel`) and module-level
// (`onGlobalKeys`) listeners below. The cast from `Event` lives HERE, once,
// at the platform boundary — nothing above this file ever names
// `KeyboardEvent`/`WheelEvent`.
// Whether an event landed on a text-entry element — resolved off the composed
// path's first node (`composedPath()[0]`), NOT `e.target`: an app body renders
// inside a shadow root, so by capture-phase the target has retargeted to the
// shadow host and an inner input/textarea/contenteditable would look non-text.
// Mirrors js/keyboard.ts's `isTextInput` (which platform can't import — that's
// a js/ program module), inlined here so the cast to a DOM node lives at the
// platform boundary alone.
export function eventInText(e: Event): boolean {
  const t = e.composedPath()[0] ?? e.target;
  if (!(t instanceof Element)) return false;
  if (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT") return true;
  return t instanceof HTMLElement && t.isContentEditable;
}

export function keySampleFrom(e: KeyboardEvent, kind: "down" | "up"): KeySample {
  return {
    kind,
    key: e.key,
    code: e.code,
    keyCode: e.keyCode,
    location: e.location,
    repeat: e.repeat,
    shift: e.shiftKey,
    alt: e.altKey,
    ctrl: e.ctrlKey,
    meta: e.metaKey,
    inText: eventInText(e),
    composing: e.isComposing,
    preventDefault: () => e.preventDefault(),
    consume: () => {
      e.preventDefault();
      e.stopPropagation();
    },
  };
}

// DOM_DELTA_LINE (1) and DOM_DELTA_PAGE (2) wheel deltas are reported in
// "lines"/"pages", not pixels — scale them up so `WheelSample.dx`/`dy` are
// always CSS pixels. 16px approximates one text line; a page is the viewport
// height. DOM_DELTA_PIXEL (0, the common case — trackpads and most mice)
// passes through unscaled.
const WHEEL_LINE_PX = 16;
function wheelSampleFrom(e: WheelEvent): WheelSample {
  const scale = e.deltaMode === 1 ? WHEEL_LINE_PX : e.deltaMode === 2 ? window.innerHeight : 1;
  return {
    x: e.clientX,
    y: e.clientY,
    dx: e.deltaX * scale,
    dy: e.deltaY * scale,
    rawDy: e.deltaY,
    shift: e.shiftKey,
    ctrl: e.ctrlKey,
    preventDefault: () => e.preventDefault(),
    consume: () => {
      e.preventDefault();
      e.stopPropagation();
    },
  };
}

// Shared `MouseEvent`/`PointerEvent` → `PointerSample` conversion, used by
// `onElementDrag`, `onElementPointerStream`, and the module-level
// `onGlobalPointerStream`. Accepts a plain `MouseEvent` (a `click`/
// `contextmenu` event is one, and lacks pointerId/pointerType) as well as a
// `PointerEvent` (its subclass). The cast to the DOM event lives HERE, once,
// at the platform boundary — nothing above this file names it. Exported for
// `sdk/platform/window.ts`'s handle events (a sibling INSIDE platform, which
// must build the same samples); still never imported from above the layer.
export function pointerSampleFrom(e: MouseEvent): PointerSample {
  const pe = e as PointerEvent;
  const pointerType =
    pe.pointerType === "touch" || pe.pointerType === "pen" ? pe.pointerType : "mouse";
  return {
    pointerId: typeof pe.pointerId === "number" ? pe.pointerId : -1,
    button: e.button,
    clientX: e.clientX,
    clientY: e.clientY,
    movementX: pe.movementX || 0,
    movementY: pe.movementY || 0,
    shift: e.shiftKey,
    alt: e.altKey,
    ctrl: e.ctrlKey,
    meta: e.metaKey,
    detail: e.detail,
    pointerType,
    overInteractiveChrome: overInteractiveChrome(e),
    preventDefault: () => e.preventDefault(),
    consume: () => {
      e.preventDefault();
      e.stopPropagation();
    },
  };
}

/** Options for `onElementDrag` — the one pointer-capture drag loop. Callbacks
 *  receive `PointerSample`s; the caller layers axis/snap/delta domain logic on
 *  top. `ignoreSelector` skips a pointerdown that originates on a matching
 *  descendant (an interactive control inside a drag surface); `cursor` is
 *  applied to the drag surface for the gesture's duration. */
export interface DragMechanics {
  readonly ignoreSelector?: string;
  readonly cursor?: string;
  /** Where the gesture's move/up/cancel listeners live for its duration.
   *
   *  `"element"` (the default) uses **pointer capture** on the drag surface:
   *  the browser routes every subsequent move/up to that element even when the
   *  pointer leaves it — no window listeners at all, and the cleanest shape for
   *  a splitter/knob/scrubber that stays put while it's dragged.
   *
   *  `"window"` binds them to the browser window instead, for the one gesture
   *  shape capture CANNOT serve: a drag that **reparents its own drag surface**
   *  (a list row being dragged past its siblings — Amp's Winamp-style playlist
   *  reorder). Chromium implicitly releases pointer capture the moment the
   *  capturing element is removed from the document, and an `insertBefore`
   *  reorder is a remove+insert — so a captured gesture goes deaf after the
   *  FIRST swap: no further moves, and `onEnd` never runs (the drag class and
   *  body cursor stay stuck forever). Window listeners have no such coupling
   *  to the element's position in the tree. */
  readonly scope?: "element" | "window";
  onStart?(p: PointerSample): void;
  onMove(p: PointerSample): void;
  onEnd?(p: PointerSample): void;
}

/** A single Web-Animations keyframe, expressed as plain property → value data
 *  — no DOM `Keyframe` type crosses the boundary (see `HTMLElement.animate`). Mirrors
 *  `sdk/gui/toolkit.ts`'s `AnimFrame`, duplicated here since platform can't
 *  depend on the toolkit (the dependency runs the other way). */
export type AnimFrame = Record<string, string | number>;
export interface AnimateOpts {
  duration: number;
  easing?: string;
  iterations?: number;
  fill?: "none" | "forwards" | "backwards" | "both" | "auto";
}

// ── adopted micro-sheets ─────────────────────────────────────────────────
// The few CSS-only features inline styles can't express — `@keyframes`,
// pseudo-elements, and rules keyed on classes a DOM-owning module toggles.
// Moved here from toolkit.ts: constructing/adopting a `CSSStyleSheet` is a
// native capability, so it lives in platform. Keyed by css text; each sheet is
// constructed once and adopted at most once per shadow root (or the document,
// for body-mounted floaters).
const microSheets = new Map<string, CSSStyleSheet>();
const microAdopted = new WeakMap<Node, Set<string>>();

// Returns whether the sheet is (now) adopted into the element's root — false
// while the element hasn't landed in a shadow root / the document yet, so the
// caller knows to try again later (see `adoptElementWhenRooted`).
export function adoptMicroSheet(el: Element, css: string): boolean {
  const root = el.getRootNode();
  if (!(root instanceof ShadowRoot) && root !== document) return false;
  let seen = microAdopted.get(root);
  if (!seen) microAdopted.set(root, (seen = new Set()));
  if (seen.has(css)) return true;
  seen.add(css);
  let sheet = microSheets.get(css);
  if (!sheet) {
    sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    microSheets.set(css, sheet);
  }
  const target = root instanceof ShadowRoot ? root : document;
  target.adoptedStyleSheets = [...target.adoptedStyleSheets, sheet];
  return true;
}

// ── event delegation ─────────────────────────────────────────────────────
// The shared seam for "a container listens once and resolves which child the
// event landed on" — window activation (was it a titlebar button?), a Tree's
// row context/drag, a table's column-header drag. Resolution walks the
// event's COMPOSED path, so it pierces shadow boundaries (a Tree row rendered
// inside an app shadow root still resolves). Callers get DOM-free descriptors
// and never touch the raw Event/Element.

/** The resolved event target, tested against selectors without naming a DOM
 *  type. `closest(sel)` mirrors `Element.closest(sel) != null` (does the target
 *  or any ancestor match?); `dataOf(sel, key)` reads `data-<key>` off the
 *  nearest matching ancestor (a row's stable `data-id`). */
export interface DelegatedTarget {
  closest(selector: string): boolean;
  dataOf(selector: string, key: string): string | null;
}

/** A DOM-free view of a delegated pointer/mouse event — coordinates, modifier
 *  keys, and the two flow controls a delegated handler needs. */
export interface DelegatedEvent {
  readonly x: number;
  readonly y: number;
  readonly shift: boolean;
  readonly alt: boolean;
  preventDefault(): void;
  stopPropagation(): void;
}

/** The drag payload/effect controls of an HTML5 drag event, DOM-free (no
 *  `DataTransfer`). Reads/writes are no-ops when the browser gives no transfer
 *  (a synthetic or protected event). */
export interface DragData {
  getData(mime: string): string;
  setData(mime: string, value: string): void;
  setDropEffect(effect: "move" | "copy" | "link" | "none"): void;
  setEffectAllowed(effect: string): void;
  /** Whether the drag is carrying a payload of this MIME — a per-strip private
   *  type guard (only react to our own drags, not a stray VFS/file drop). */
  hasType(mime: string): boolean;
  /** ESCAPE HATCH: the underlying `DataTransfer` (null if none) — for the
   *  OS-file-ingest boundary alone, where the drop handler must reach the
   *  browser's `DataTransfer.items` / `getAsFileSystemHandle` to pull real
   *  host files in. Never used by DOM-free consumers. */
  raw(): DataTransfer | null;
}

/** A delegated HTML5 drag event (`dragstart`/`dragover`/`dragleave`/`drop`/
 *  `dragend`) — the pointer view plus the drag payload and a real-leave test. */
export interface DelegatedDragEvent extends DelegatedEvent {
  readonly data: DragData;
  /** True when the drag's relatedTarget is still inside this element — a
   *  dragleave that fires merely because the pointer crossed onto a CHILD is
   *  not a real leave. */
  relatedInside(): boolean;
}

// Shared target resolution off an event's composed path (pierces shadow roots).
function resolveDelegatedTarget(path: readonly EventTarget[]): DelegatedTarget {
  return {
    closest: (sel) => path.some((n) => n instanceof Element && n.matches(sel)),
    dataOf: (sel, key) => {
      const el = path.find((n) => n instanceof Element && n.matches(sel));
      return el instanceof HTMLElement ? (el.dataset[key] ?? null) : null;
    },
  };
}

/** Element-scoped DOM operations retained after the old `HTMLElement` wrapper was
 * removed. These own the listener/observer mechanics and expose only the
 * existing value-level event samples. Widget uses the same mechanics
 * internally; DOM-owning app drivers call these with their native element. */
export function onElement(
  element: Element,
  event: string,
  handler: (event: Event) => void,
): Dispose {
  element.addEventListener(event, handler);
  return () => element.removeEventListener(event, handler);
}

export function onElementDelegated(
  element: Element | ShadowRoot,
  event: string,
  handler: (target: DelegatedTarget, event: DelegatedEvent) => void,
  opts?: { capture?: boolean },
): Dispose {
  const listener = (nativeEvent: Event) => {
    const mouse = nativeEvent as MouseEvent;
    handler(resolveDelegatedTarget(nativeEvent.composedPath()), {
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

export function onElementDragDelegated(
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
    handler(resolveDelegatedTarget(drag.composedPath()), {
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

export function onElementDrag(element: HTMLElement, opts: DragMechanics): Dispose {
  const windowScoped = opts.scope === "window";
  const stream: EventTarget = windowScoped ? window : element;
  let active: { pointerId: number; prevCursor: string } | null = null;
  const onMove = (nativeEvent: Event) => {
    const event = nativeEvent as PointerEvent;
    if (!active || event.pointerId !== active.pointerId) return;
    opts.onMove(pointerSampleFrom(event));
  };
  const detach = () => {
    stream.removeEventListener("pointermove", onMove);
    stream.removeEventListener("pointerup", onEnd);
    stream.removeEventListener("pointercancel", onEnd);
  };
  const onEnd = (nativeEvent: Event) => {
    const event = nativeEvent as PointerEvent;
    if (!active || event.pointerId !== active.pointerId) return;
    if (!windowScoped && element.hasPointerCapture(event.pointerId)) {
      element.releasePointerCapture(event.pointerId);
    }
    if (opts.cursor) element.style.cursor = active.prevCursor;
    active = null;
    detach();
    opts.onEnd?.(pointerSampleFrom(event));
  };
  const onStart = (nativeEvent: Event) => {
    const event = nativeEvent as PointerEvent;
    if (event.button !== 0 || active) return;
    const ignoreSelector = opts.ignoreSelector;
    if (
      ignoreSelector &&
      event
        .composedPath()
        .some((target) => target instanceof Element && target.matches(ignoreSelector))
    ) {
      return;
    }
    event.preventDefault();
    const prevCursor = element.style.cursor;
    if (opts.cursor) element.style.cursor = opts.cursor;
    if (!windowScoped) element.setPointerCapture(event.pointerId);
    active = { pointerId: event.pointerId, prevCursor };
    stream.addEventListener("pointermove", onMove);
    stream.addEventListener("pointerup", onEnd);
    stream.addEventListener("pointercancel", onEnd);
    opts.onStart?.(pointerSampleFrom(event));
  };
  element.addEventListener("pointerdown", onStart);
  return () => {
    element.removeEventListener("pointerdown", onStart);
    detach();
  };
}

export function onElementKeys(element: HTMLElement, fn: (key: KeySample) => void): Dispose {
  const down = (event: Event) => fn(keySampleFrom(event as KeyboardEvent, "down"));
  const up = (event: Event) => fn(keySampleFrom(event as KeyboardEvent, "up"));
  element.addEventListener("keydown", down);
  element.addEventListener("keyup", up);
  return () => {
    element.removeEventListener("keydown", down);
    element.removeEventListener("keyup", up);
  };
}

export function onElementWheel(element: HTMLElement, fn: (wheel: WheelSample) => void): Dispose {
  const handler = (event: Event) => fn(wheelSampleFrom(event as WheelEvent));
  element.addEventListener("wheel", handler, { passive: false });
  return () => element.removeEventListener("wheel", handler);
}

export function onElementPointerStream(element: HTMLElement, opts: PointerStreamOpts): Dispose {
  const onDown = (nativeEvent: Event) => {
    const event = nativeEvent as PointerEvent;
    if (opts.capture) element.setPointerCapture(event.pointerId);
    opts.onDown?.(pointerSampleFrom(event), {
      capture: () => element.setPointerCapture(event.pointerId),
    });
  };
  const onMove = (event: Event) => opts.onMove?.(pointerSampleFrom(event as PointerEvent));
  const onUp = (nativeEvent: Event) => {
    const event = nativeEvent as PointerEvent;
    if (element.hasPointerCapture(event.pointerId)) element.releasePointerCapture(event.pointerId);
    opts.onUp?.(pointerSampleFrom(event));
  };
  const onCancel = (event: Event) => opts.onCancel?.(pointerSampleFrom(event as PointerEvent));
  const onClick = opts.onClick
    ? (event: Event) => opts.onClick?.(pointerSampleFrom(event as MouseEvent))
    : null;
  const onContextMenu = opts.onContextMenu
    ? (event: Event) => opts.onContextMenu?.(pointerSampleFrom(event as MouseEvent))
    : null;
  element.addEventListener("pointerdown", onDown);
  element.addEventListener("pointermove", onMove);
  element.addEventListener("pointerup", onUp);
  element.addEventListener("pointercancel", onCancel);
  if (onClick) element.addEventListener("click", onClick);
  if (onContextMenu) element.addEventListener("contextmenu", onContextMenu);
  return () => {
    element.removeEventListener("pointerdown", onDown);
    element.removeEventListener("pointermove", onMove);
    element.removeEventListener("pointerup", onUp);
    element.removeEventListener("pointercancel", onCancel);
    if (onClick) element.removeEventListener("click", onClick);
    if (onContextMenu) element.removeEventListener("contextmenu", onContextMenu);
  };
}

export function observeElementSize(
  element: HTMLElement,
  fn: (width: number, height: number) => void,
): Dispose {
  const observer = new ResizeObserver(() => fn(element.clientWidth, element.clientHeight));
  observer.observe(element);
  return () => observer.disconnect();
}

export function observeElementAttrs(
  element: HTMLElement,
  names: string[],
  fn: () => void,
): Dispose {
  const observer = new MutationObserver(fn);
  observer.observe(element, { attributes: true, attributeFilter: names });
  return () => observer.disconnect();
}

export function adoptElementWhenRooted(element: HTMLElement, css: string): Dispose {
  const observer = new ResizeObserver(() => {
    if (adoptMicroSheet(element, css)) observer.disconnect();
  });
  observer.observe(element);
  return () => observer.disconnect();
}

export function elementWindow(element: HTMLElement): WindowHandle | null {
  const root = element.getRootNode();
  if (!(root instanceof ShadowRoot)) return null;
  const windowElement = root.host.closest(TK_WINDOW_SEL);
  return windowElement ? windowHandle(windowElement) : null;
}

export function elementHasFocus(element: HTMLElement): boolean {
  const root = element.getRootNode();
  return (
    element.isConnected &&
    (root instanceof Document || root instanceof ShadowRoot) &&
    root.activeElement === element
  );
}

export function childUnderPoint(
  element: HTMLElement,
  x: number,
  y: number,
  selector: string,
): HTMLElement | null {
  const root = element.getRootNode();
  if (!(root instanceof Document) && !(root instanceof ShadowRoot)) return null;
  let hit: Element | null = root.elementFromPoint(x, y);
  while (hit && hit !== element) {
    if (hit instanceof HTMLElement && hit.matches(selector) && hit.parentNode === element) {
      return hit;
    }
    hit = hit.parentElement;
  }
  return null;
}

export function descendantUnderPoint(
  element: HTMLElement,
  x: number,
  y: number,
  selector: string,
): HTMLElement | null {
  const root = element.getRootNode();
  if (!(root instanceof Document) && !(root instanceof ShadowRoot)) return null;
  let hit: Element | null = root.elementFromPoint(x, y);
  while (hit && hit !== element) {
    if (hit instanceof HTMLElement && hit.matches(selector) && element.contains(hit)) return hit;
    hit = hit.parentElement;
  }
  return null;
}

/** Open the native OS file picker via a transient hidden `<input type=file>`,
 *  invoking `onFile` with the chosen `File` — never called if the user
 *  cancels. The one-shot input is removed from the document either way.
 *  `accept` is the standard `<input accept>` MIME/extension filter (a
 *  DOM-free program never builds/clicks the input itself). */
export function pickLocalFile(accept: string, onFile: (file: File) => void): void {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = accept;
  input.style.display = "none";
  document.body.appendChild(input);
  input.addEventListener("change", () => {
    const file = input.files && input.files[0];
    input.remove();
    if (file) onFile(file);
  });
  input.click();
}

/** The viewport's inner size in CSS pixels — the DOM-free read of
 *  `window.innerWidth`/`innerHeight`. Popup/overlay code (menus, the floating
 *  layer, listbox dropdowns) clamps against this to keep from spilling off the
 *  edge, and hand-rolling `window.innerWidth` at each of those sites is exactly
 *  the raw-DOM reach this seam exists to absorb. */
export { viewport } from "./viewport.ts";

/** The current `devicePixelRatio` (1 when the platform reports none) — the
 *  DOM-free read a backing-store sizing driver needs to pick a crisp
 *  resolution multiplier without naming `window.devicePixelRatio` itself. */
export function devicePixelRatio(): number {
  return window.devicePixelRatio || 1;
}

/** Mobile Safari (and Android browsers) cap per-tab GPU memory tightly
 *  enough that a multi-GB local LLM usually can't load — Butler's model
 *  picker (js/apps/butler/models.ts) uses this to pick a phone-friendly
 *  default instead. iPadOS 13+ reports a Mac UA, so the touch-points check
 *  catches it. */
export function isMobileUserAgent(): boolean {
  if (typeof navigator === "undefined") return false;
  if ((navigator as ClientHintNavigator).userAgentData?.mobile) return true;
  const ua = navigator.userAgent || "";
  if (/iPhone|iPad|iPod|Android/i.test(ua)) return true;
  if (/Macintosh/.test(ua) && (navigator.maxTouchPoints ?? 0) > 1) return true;
  return false;
}

/** Resolves once pending web-font loads have settled (`document.fonts.ready`),
 *  or immediately if the platform has no `document.fonts` — a DOM-free wait
 *  for text-measurement code that must not measure a fallback-font layout
 *  (Amp's now-playing marquee overflow check). */
export function fontsReady(): Promise<void> {
  const fonts = document.fonts;
  return fonts ? fonts.ready.then(() => undefined) : Promise.resolve();
}

/** Set (or, passing `""`, clear) the CSS cursor on `<body>` — the global
 *  override a drag gesture applies so the cursor stays consistent everywhere
 *  while pointer capture keeps the drag's move/up events routed to one
 *  element, regardless of what's visually under the pointer (Amp's
 *  Winamp-style playlist reorder). */
export function setBodyCursor(cursor: string): void {
  document.body.style.cursor = cursor;
}

/** Toggle a class on the root `<html>` element — for document-wide CSS state
 *  a stylesheet keys on (`html.yore-window-dragging * { cursor: … }`, the
 *  drag-anywhere grabbing-cursor override). The class-name contract belongs
 *  to the caller; this is just the reach. */
export function toggleRootClass(cls: string, on: boolean): void {
  document.documentElement.classList.toggle(cls, on);
}

/** The word under the point `(x, y)` (CSS px, client-relative), expanded from
 *  the text caret at that point via `document.caretRangeFromPoint` — more
 *  reliable than reading the live selection (works headless too), and pierces
 *  shadow roots since it's a document-level API. Returns "" when the point
 *  doesn't land in a text node or resolves no word-shaped run. A reader
 *  pane's dblclick-to-define lookup (Omnia) is the reference caller. */
export function wordAtPoint(x: number, y: number): string {
  const range = document.caretRangeFromPoint?.(x, y);
  if (!range || range.startContainer.nodeType !== Node.TEXT_NODE) return "";
  const text = range.startContainer.textContent ?? "";
  const isWordChar = (c: string) => !!c && /[A-Za-z'-]/.test(c);
  let start = range.startOffset;
  let end = start;
  while (start > 0 && isWordChar(text[start - 1]!)) start--;
  while (end < text.length && isWordChar(text[end]!)) end++;
  return text.slice(start, end).replace(/^['-]+|['-]+$/g, "");
}

/** Whether the OS/browser currently prefers a dark color scheme
 *  (`prefers-color-scheme: dark`) — the DOM-free read of a one-shot
 *  `matchMedia` query (a paper/skin re-apply reads this at the moment it
 *  needs the current scheme, e.g. stickies' `applyPaperProps`). */
export { prefersDarkMode, onColorSchemeChange, prefersReducedMotion } from "./preferences.ts";

/** Fires `fn()` whenever the OS/browser dark/light preference FLIPS — does
 *  NOT fire immediately with the current state (same posture as a raw
 *  `matchMedia(...).addEventListener("change", ...)`; pair with
 *  `prefersDarkMode()` for the initial read). The DOM-free replacement for a
 *  nodom-checked module's own `MediaQueryList` listener. Returns a disposer;
 *  a no-op disposer if `matchMedia` isn't available. */
/** Schedule `cb` on the browser's idle queue (`requestIdleCallback`) when
 *  available, falling back to a same-turn `setTimeout` otherwise — the
 *  DOM-free replacement for a nodom-checked module's own capability probe
 *  (bare `requestIdleCallback` is Window-only; it isn't declared under the
 *  `webworker` lib the no-DOM gate compiles against, so a direct reference
 *  fails to compile there even though it never names a DOM TYPE). */
export function scheduleIdle(cb: () => void, timeout = 500): void {
  const w = window as unknown as {
    requestIdleCallback?: (fn: () => void, opts: { timeout: number }) => void;
  };
  if (typeof w.requestIdleCallback === "function") w.requestIdleCallback(cb, { timeout });
  else setTimeout(cb, 0);
}

// ── module-level window events (#627 Phase 3 §1) ────────────────────────
// Window-scoped — not tied to any one `HTMLElement` — for the "keyup anywhere / blur
// clears held keys" pattern several games need (asteroids/tetris/chopper):
// a movement key's DOWN is handled through an arbitrated, focus-scoped path
// (an element's `onKeys`, or a window's own key-routing), but its UP must
// still be observed even if focus moved on in the meantime, or the held
// state never clears and the game reads a permanently-stuck key. These fire
// UNCONDITIONALLY (no window-activation/visibility gating of their own) —
// the caller gates on its own state inside the handler (a visibility signal,
// a "did I request this" flag), the same shape as any other broad listener.

/** keydown+keyup on the browser `window`, as `KeySample`s — registered in the
 *  capture phase so it observes every key transition regardless of which
 *  element (or shadow root) currently holds focus. See the module note above
 *  for when to reach for this over the element-scoped `onElementKeys`. */
export function onGlobalKeys(fn: (k: KeySample) => void): Dispose {
  const down = (ev: Event) => fn(keySampleFrom(ev as KeyboardEvent, "down"));
  const up = (ev: Event) => fn(keySampleFrom(ev as KeyboardEvent, "up"));
  window.addEventListener("keydown", down, true);
  window.addEventListener("keyup", up, true);
  return () => {
    window.removeEventListener("keydown", down, true);
    window.removeEventListener("keyup", up, true);
  };
}

/** Fires when the browser window loses focus entirely (alt-tab, devtools, a
 *  native dialog) — pairs with `onGlobalKeys` to clear held-key state a keyup
 *  might never arrive for at all (the key was released while a DIFFERENT
 *  application had the keyboard). */
export function onWindowBlur(fn: () => void): Dispose {
  window.addEventListener("blur", fn);
  return () => window.removeEventListener("blur", fn);
}

/** Fires on `pagehide` (reload, tab close, back/forward-cache navigation) —
 *  the one genuine `window`-scoped lifecycle event a DOM-free app needs to
 *  flush unsaved state before the page goes away (Machines' guest disk
 *  overlays / RAM snapshots; a document editor's final save). */
export function onPageHide(fn: () => void): Dispose {
  window.addEventListener("pagehide", fn);
  return () => window.removeEventListener("pagehide", fn);
}

/** Fires on every browser window resize — the module-level counterpart to
 *  `HTMLElement.observeSize` for state that must track the VIEWPORT itself, not one
 *  element's box (a rootless engine's guest screen following the desktop
 *  size — Executor). */
export function onWindowResize(fn: () => void): Dispose {
  window.addEventListener("resize", fn);
  return () => window.removeEventListener("resize", fn);
}

/** Re-grab focus into `el` on pointer activity anywhere inside its owning
 *  `.yore-window` (SDL-style engines pull keyboard input off the focused
 *  canvas; a chrome click elsewhere in the window steals it — same fix as
 *  `sdk/platform/engine-host.ts`'s internal refocus guard, exposed standalone
 *  for a canvas whose glue lifecycle ISN'T managed by `EngineHost.boot()` —
 *  Executor's worker-hosted engine transfers canvas control to a Worker and
 *  never calls `boot()`). `isLive` gates the handler off after teardown; the
 *  listener itself leaks harmlessly (the window is usually removed with the
 *  app). */
export function installFocusGuard(el: HTMLElement, opts?: { isLive?(): boolean }): void {
  const isLive = opts?.isLive ?? (() => true);
  const node = el;
  const root = node.getRootNode() as ShadowRoot | Document;
  const rootHost = "host" in root ? root.host : null;
  const win = ((rootHost as Element | null) || node).closest(TK_WINDOW_SEL);
  if (!win) return;
  const refocus = () => {
    if (isLive() && node.isConnected && root.activeElement !== node) {
      node.focus();
    }
  };
  win.addEventListener("pointerdown", refocus, true);
  win.addEventListener("focusin", refocus, true);
}

/** Fires on the browser's own `offline` event — the raw connectivity signal
 *  (distinct from an app's higher-level reachability/relay state, e.g.
 *  `js/network/index.ts`'s `networkState`) a session needs to react to
 *  immediately (Buzz force-signs-off the instant the OS reports no link). */
export function onBrowserOffline(fn: () => void): Dispose {
  window.addEventListener("offline", fn);
  return () => window.removeEventListener("offline", fn);
}

/** Fires whenever the document's visibility changes, with the new hidden
 *  state — the DOM-free read of `document.hidden` + a `visibilitychange`
 *  listener (a session pausing/resuming activity while backgrounded). */
export function onVisibilityChange(fn: (hidden: boolean) => void): Dispose {
  const handler = () => fn(document.hidden);
  document.addEventListener("visibilitychange", handler);
  return () => document.removeEventListener("visibilitychange", handler);
}

/** Fires on any localStorage mutation (including from other tabs/windows). */
export function onStorageChange(fn: () => void): Dispose {
  window.addEventListener("storage", fn);
  return () => window.removeEventListener("storage", fn);
}

/** Fires when the browser's online/offline status flips. */
export function onWindowNetworkEvents(fn: () => void): Dispose {
  window.addEventListener("online", fn);
  window.addEventListener("offline", fn);
  return () => {
    window.removeEventListener("online", fn);
    window.removeEventListener("offline", fn);
  };
}

/** A window/document-scoped pointer stream — the module-level counterpart to
 *  `onElementPointerStream`, for a surface that must observe pointer activity it
 *  can't receive on its own element: a wallpaper game's fullscreen canvas is
 *  `pointer-events: none` (so desktop windows underneath stay draggable), so a
 *  canvas-scoped listener sees nothing and the stream has to ride the window
 *  instead. Down/move/up/cancel bind to `window` (bubble, matching the games'
 *  historical window-level `mousemove`/`mousedown`) unless `phase: "capture"`
 *  moves them to `document` in the capture phase, and use pointer events
 *  unless `family: "mouse"` selects the legacy mouse family (see
 *  `PointerStreamOpts`); `onClick`/`onContextMenu` ALWAYS bind to `document`
 *  in the CAPTURE phase so a handler can `consume()` before the desktop's own
 *  bubble-phase context-menu/click handlers run. `capture`
 *  (setPointerCapture) has no meaning without an owning element and is ignored
 *  here. Each sample reports the semantic `overInteractiveChrome` fact resolved
 *  against the real element under the pointer (the canvas being transparent),
 *  replacing the games' old `e.target.closest(chromeSelector)` guard. */
export function onGlobalPointerStream(opts: PointerStreamOpts): Dispose {
  const disposers: Dispose[] = [];
  const bind = (
    target: Window | Document,
    type: string,
    fn: (p: PointerSample) => void,
    capture: boolean,
  ) => {
    const listener = (ev: Event) => fn(pointerSampleFrom(ev as MouseEvent));
    target.addEventListener(type, listener, capture);
    disposers.push(() => target.removeEventListener(type, listener, capture));
  };
  const capturePhase = opts.phase === "capture";
  const host: Window | Document = capturePhase ? document : window;
  const mouse = opts.family === "mouse";
  if (opts.onDown) {
    // No owning element globally → per-gesture capture is a no-op here.
    const onDown = opts.onDown;
    bind(
      host,
      mouse ? "mousedown" : "pointerdown",
      (p) => onDown(p, NOOP_STREAM_CTL),
      capturePhase,
    );
  }
  if (opts.onMove) bind(host, mouse ? "mousemove" : "pointermove", opts.onMove, capturePhase);
  if (opts.onUp) bind(host, mouse ? "mouseup" : "pointerup", opts.onUp, capturePhase);
  if (opts.onCancel) bind(host, "pointercancel", opts.onCancel, capturePhase);
  if (opts.onClick) bind(document, "click", opts.onClick, true);
  if (opts.onContextMenu) bind(document, "contextmenu", opts.onContextMenu, true);
  return () => {
    for (const d of disposers) d();
  };
}

// ── opaque pc-window handles (#627 Phase 3 §2 — the toy-shell seam) ──────
// `mountWindow()`/`getSingletonWindow()` (js/app-mount.ts) hand back a real
// window element, typed DOM-side as `WindowEl` — but a DOM-free composer
// (`js/lib/toy-shell.ts`) only ever holds it as `unknown` and must still
// reach its ONE non-HTMLElement-shaped capability: the window-ACTIVATION-scoped key
// route (`setKeyHandler`, pushed/popped onto the
// keyboard broker as the window becomes/stops being the active app window —
// NOT plain DOM focus, so `onElementKeys` is not a substitute). The cast lives
// here, once, so toy-shell never names `KeyboardEvent`.

/** Register (or, passing `null`, clear) a `KeySample`-based handler on an
 *  opaque pc-window handle. */
export function setOpaqueWindowKeyHandler(
  win: unknown,
  fn: ((k: KeySample) => boolean | void) | null,
): void {
  const handle = windowAt(win);
  if (!handle) return;
  handle.setKeyHandler(
    fn
      ? (event) =>
          fn({
            kind: "down",
            key: event.key,
            code: "",
            keyCode: 0,
            location: 0,
            repeat: false,
            shift: event.shift,
            alt: event.alt,
            ctrl: event.ctrl,
            meta: event.meta,
            inText: event.inText,
            composing: false,
            preventDefault: event.preventDefault,
            consume: event.preventDefault,
          })
      : null,
  );
}

/** Append an `HTMLElement` directly to `document.body` — the body-mounted-floater
 *  pattern for a DOM-free composer (a wallpaper's fullscreen canvas layer)
 *  that isn't going through the toolkit's `Surface` (no z-band chrome, just
 *  a raw layer at its own fixed z-index). Returns a disposer that removes it. */
export function mountToDocumentBody(el: HTMLElement): Dispose {
  document.body.appendChild(el);
  return () => el.remove();
}

/** Await a custom element's registration (`customElements.whenDefined`) —
 *  the DOM-free wait for a classic-glue custom element (WASM-4's
 *  `<wasm4-app>` Lit runtime) to finish `customElements.define`-ing before a
 *  driver constructs/appends an instance of it. */
export function whenElementDefined(tag: string): Promise<void> {
  return customElements.whenDefined(tag).then(() => undefined);
}
