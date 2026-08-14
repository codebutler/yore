// sdk/platform/dom.ts — the node-handle primitive (#627 Phase 2, opener).
//
// #627's architecture: `sdk/platform/` is the ONLY layer allowed to touch the
// DOM; `sdk/gui/` (the toolkit) and every program above it compose platform
// primitives through OPAQUE HANDLES and never name a lib-dom type. This module
// is the first and most foundational primitive — the one the whole toolkit
// hangs off, since every widget is ultimately a styled element with children
// and event handlers.
//
// `El` wraps a single DOM element and exposes the exact, closed set of writes
// the toolkit's `Widget` base performs on it (inventoried from toolkit.ts: a
// style setter, class/attr/text mutators, child append, an auto-disposing
// event listener, and adopted-sheet plumbing). The toolkit's ~50 fluent style
// methods all funnel through `Widget.set()`, so routing that one method through
// `El.style()` moves the bulk of the toolkit's DOM writes behind this handle in
// a single move.
//
// TRANSITION NOTE (`raw`): the boundary is not enforced yet. `El.raw` exposes
// the underlying `HTMLElement` for the DOM-boundary code that hasn't migrated —
// the toolkit's own intricate bits (the pointer-drag loop, `getComputedStyle`,
// `getBoundingClientRect`), the widget subclasses that reach the native element
// (`Input`/`Canvas`/…), and the future-platform files (`surface.ts`,
// `window-surface.ts`, `menu.ts`, `gui-app.ts`) that read `widget.el`. Each of
// those is migrated in a later phase; `raw` shrinks to zero and is removed when
// the no-DOM gate flips `sdk/gui/` (Phase 6). Until then, `raw` keeps the tree
// green while the write path is rerouted through the handle.
//
// Named `El` (not `Node`) deliberately: this file compiles with the `dom` lib,
// where `Node` is a global DOM type — a class named `Node` here would shadow it.

import { windowHandle, type WindowHandle } from "./window.ts";

export type Dispose = () => void;

// The window-manager's `.yore-window` selector (js/window-manager/window-el.ts's
// `WINDOW_SEL`) — inlined as a literal (not imported) so `sdk/platform/`
// doesn't take a dependency on `js/`. Same rationale + duplicate literal as
// `engine-host.ts`'s private copy; keep both in sync if the window frame's
// class ever changes.
const TK_WINDOW_SEL = ".yore-window";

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

/** A single pointer observation delivered by `El.onDrag` / `El.onPointerStream`
 *  — plain data, never a raw `PointerEvent` (the toolkit and everything above
 *  it are DOM-free). `button` mirrors `PointerEvent.button` (0 left / 1 middle
 *  / 2 right) — `onDrag`'s own gesture is always left-button and ignores it,
 *  but `onPointerStream` callers that must tell buttons apart (a game routing
 *  left-click to "fire" and right-click to "bomb") need it on the sample
 *  itself. `preventDefault()` lets a caller suppress the browser's default
 *  action for one specific sample (e.g. a right-button down that shouldn't
 *  arm the context menu) without ever naming `PointerEvent`. */
export interface PointerSample {
  readonly pointerId: number;
  readonly button: number;
  readonly clientX: number;
  readonly clientY: number;
  /** Relative motion since the previous move event on this target (the raw
   *  `MouseEvent.movementX`/`movementY`) — meaningful WITHOUT a pointer lock
   *  too (an ordinary mousemove always reports it), unlike
   *  `pointer-lock.ts`'s `onDelta`, which is scoped to a LOCKED element and
   *  document-wide. A seamless/absolute tracking surface (Machines' v86/qemu
   *  guest screens) reads this directly instead of re-deriving deltas from
   *  consecutive `clientX`/`clientY` samples. */
  readonly movementX: number;
  readonly movementY: number;
  readonly shift: boolean;
  readonly alt: boolean;
  /** ctrl/meta modifiers — added for ScummVM's mouse-forward-to-worker path
   *  (the guest reads them on mouse events, not just keys). */
  readonly ctrl: boolean;
  readonly meta: boolean;
  /** Mirrors `MouseEvent.detail` — the click-count a multi-click gesture
   *  carries (1 = single, 2 = double, …); a guest protocol that forwards
   *  raw mouse events (DOSBox) needs this alongside the coordinates. */
  readonly detail: number;
  readonly pointerType: "mouse" | "touch" | "pen";
  preventDefault(): void;
  /** `preventDefault()` + `stopPropagation()` in one call — a wallpaper game
   *  marking a pointer "handled" so the desktop underneath (whose chrome the
   *  pointer-events:none canvas lets the event reach) doesn't also act on it,
   *  and so a right-button `onContextMenu` suppresses the native menu. Same
   *  idiom as `KeySample.consume()`. */
  consume(): void;
  /** Composed-path closest test — true when the pointer landed on (or inside)
   *  an element matching `selector`, false otherwise. A wallpaper game skips
   *  pointers that hit real desktop chrome (`hits(".yore-window, yore-taskbar, …")`)
   *  without ever naming a DOM node; pierces shadow roots. */
  hits(selector: string): boolean;
}

/** One key transition (keydown or keyup) from `El.onKeys` or the module-level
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

/** One wheel tick from `El.onWheel` — plain data, never a raw `WheelEvent`.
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

/** Options for `El.onPointerStream` — a free-running pointer observation
 *  stream on ONE element (down/move/up/cancel), distinct from the capture-drag
 *  GESTURE `El.onDrag` already provides: a paint canvas or a game that
 *  hit-tests/paints on every move (not just during a drag) rides this instead.
 *  `capture: true` calls `setPointerCapture` on down, so move/up/cancel keep
 *  arriving for that pointer even once it leaves the element's bounds (or the
 *  browser viewport) — the reliable-release shape a held button state (a
 *  "firing" flag) needs so it can never get stuck on. Without `capture`, move
 *  only fires while the pointer is physically over the element, same as a
 *  plain DOM listener. */
/** Per-gesture control handed to `PointerStreamOpts.onDown` — see its doc. */
export interface PointerStreamCtl {
  capture(): void;
}
const NOOP_STREAM_CTL: PointerStreamCtl = { capture: () => {} };

export interface PointerStreamOpts {
  capture?: boolean;
  /** `onGlobalPointerStream` only. Binds the down/move/up/cancel trio on
   *  `document` in the CAPTURE phase instead of the default `window` bubble
   *  phase — so a handler runs BEFORE every downstream listener in the path
   *  and its `consume()` (stopPropagation) actually swallows the event for
   *  them. A wallpaper that has to beat the desktop's own mouse handling (and
   *  not merely observe it at the last node in the path) opts in here. */
  phase?: "capture";
  /** `onGlobalPointerStream` only. Uses the legacy MOUSE event family
   *  (`mousedown`/`mousemove`/`mouseup`) instead of pointer events for the
   *  down/move/up trio. Two behaviors differ and a caller may depend on
   *  either: `preventDefault()` on a `mousemove` suppresses text selection
   *  (a `pointermove` has no such default action), and some browsers cancel
   *  the whole gesture when `preventDefault()` is called on a `pointerdown`.
   *  `onCancel` has no mouse counterpart and stays on `pointercancel`. */
  family?: "mouse";
  /** `ctl.capture()` takes pointer capture for THIS pointer only — the
   *  conditional-capture gesture shape (a card table that captures when the
   *  press lands on a draggable card but must leave a press on an overlay
   *  button alone — a blanket `capture: true` would retarget the button's
   *  click to the stream element and break it). Element-scoped streams only;
   *  the global stream passes a no-op. */
  onDown?(p: PointerSample, ctl: PointerStreamCtl): void;
  onMove?(p: PointerSample): void;
  onUp?(p: PointerSample): void;
  onCancel?(p: PointerSample): void;
  /** A completed primary/secondary click (`click` event — down+up on the same
   *  target). Distinct from `onDown` so a game can act on release, and so a
   *  wallpaper stream can listen capture-phase to beat the desktop. */
  onClick?(p: PointerSample): void;
  /** A context-menu request (`contextmenu` event, right button). `consume()`
   *  suppresses the native/desktop menu — the reason this can't be folded into
   *  an `onDown` with `button === 2` (the menu fires on its own event). */
  onContextMenu?(p: PointerSample): void;
}

// Shared KeyboardEvent → KeySample / WheelEvent → WheelSample conversions,
// used by both the element-scoped (`El.onKeys`/`onWheel`) and module-level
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
function eventInText(e: Event): boolean {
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
// `El.onDrag`, `El.onPointerStream`, and the module-level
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
    preventDefault: () => e.preventDefault(),
    consume: () => {
      e.preventDefault();
      e.stopPropagation();
    },
    hits: (sel) => e.composedPath().some((n) => n instanceof Element && n.matches(sel)),
  };
}

/** Options for `El.onDrag` — the one pointer-capture drag loop. Callbacks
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
 *  — no DOM `Keyframe` type crosses the boundary (see `El.animate`). Mirrors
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
// caller knows to try again later (see `El.adoptWhenRooted`).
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
 *  nearest matching ancestor (a row's `data-node-id`). */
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
   *  host files in. Never used by DOM-free consumers; the DnD equivalent of
   *  `El.raw`. */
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

// CSS property names for setProperty/getPropertyValue are kebab-case;
// custom properties (`--x`) are case-sensitive and pass through untouched.
function normalizeStyleProp(prop: string): string {
  return prop.startsWith("--") ? prop : prop.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase());
}

// ── the node handle ──────────────────────────────────────────────────────
export class El {
  /** TRANSITIONAL raw element access — see the module header. Not part of the
   *  DOM-free contract; shrinks to zero across the port. New callers should use
   *  the methods below, never `raw`. */
  readonly raw: HTMLElement;

  constructor(tagOrEl: string | HTMLElement) {
    this.raw = typeof tagOrEl === "string" ? document.createElement(tagOrEl) : tagOrEl;
  }

  // ── styling ──
  /** Set an inline style property (or a `--custom` property — the toolkit's
   *  `--yore-v-*` state-value indirection sets those through here too).
   *  Accepts camelCase too: `setProperty` only understands kebab-case, and a
   *  caller ported off `el.style.alignItems = …` (the IDL spelling) would
   *  otherwise silently no-op — a class of invisible layout regression the
   *  P3 driver reviews actually caught in the wild (machines' screen host). */
  style(prop: string, value: string): void {
    this.raw.style.setProperty(normalizeStyleProp(prop), value);
  }
  clearStyle(prop: string): void {
    this.raw.style.removeProperty(normalizeStyleProp(prop));
  }

  // ── text / classes / attributes ──
  text(s: string): void {
    this.raw.textContent = s;
  }
  /** The element's text content, read side of `text()` ("" when empty). */
  readText(): string {
    return this.raw.textContent ?? "";
  }
  /** Replace only the element's LEADING text run (the text node before any
   *  element children), creating it if absent — a titlebar label keeps its
   *  trailing `.yore-title-suffix` span across retitles, where `text()` would
   *  wipe it. */
  setLeadingText(s: string): void {
    const first = this.raw.firstChild;
    if (first && first.nodeType === Node.TEXT_NODE) first.nodeValue = s;
    else this.raw.insertBefore(document.createTextNode(s), first);
  }
  /** The element's LEADING text run — the read side of `setLeadingText()`, ""
   *  when there is none. `readText()` would fold in a trailing marker span's
   *  text (a titlebar label's `.yore-title-suffix`), which a rename edit must
   *  never treat as part of the name. */
  readLeadingText(): string {
    const first = this.raw.firstChild;
    return first && first.nodeType === Node.TEXT_NODE ? (first.nodeValue ?? "") : "";
  }
  /** Select just the element's LEADING text run (see `setLeadingText`) —
   *  the select-all seed for a rename edit on a label that also carries a
   *  trailing marker span, which `selectContents()` would sweep into the
   *  selection (and the first keystroke would then delete). No-op when there
   *  is no leading text node. Light-DOM only, same as `selectContents`. */
  selectLeadingText(): void {
    const first = this.raw.firstChild;
    if (!first || first.nodeType !== Node.TEXT_NODE) return;
    const sel = window.getSelection();
    if (!sel) return;
    const range = document.createRange();
    range.selectNodeContents(first);
    sel.removeAllRanges();
    sel.addRange(range);
  }
  /** Select the element's entire text content (collapsing any prior
   *  selection) — a titlebar label entering rename seeds the edit with
   *  everything selected. Light-DOM only; a shadow-rooted editor uses
   *  js/shadow-selection.js instead. */
  selectContents(): void {
    const sel = window.getSelection();
    if (!sel) return;
    const range = document.createRange();
    range.selectNodeContents(this.raw);
    sel.removeAllRanges();
    sel.addRange(range);
  }
  addClass(c: string): void {
    this.raw.classList.add(c);
  }
  removeClass(c: string): void {
    this.raw.classList.remove(c);
  }
  toggleClass(c: string, on: boolean): void {
    this.raw.classList.toggle(c, on);
  }
  attr(name: string, value: string): void {
    this.raw.setAttribute(name, value);
  }
  removeAttr(name: string): void {
    this.raw.removeAttribute(name);
  }
  /** The `hidden` DOM property (bindHidden) — distinct from `display:none` so a
   *  later inline `display` can still win, matching the toolkit's intent. */
  setHidden(on: boolean): void {
    this.raw.hidden = on;
  }
  isHidden(): boolean {
    // `hidden` is an enumerated attribute (`"" | "until-found" | boolean`);
    // coerce to the shown/hidden boolean, matching a bare `!el.hidden` read.
    return !!this.raw.hidden;
  }
  /** Set a `data-*` attribute via the dataset API — `setData("dockTo", v)`
   *  writes `data-dock-to` (a window frame stamps its identity/dock hints this
   *  way; the WM/cluster code reads them back). */
  setData(key: string, value: string): void {
    this.raw.dataset[key] = value;
  }
  /** Read a `data-*` value (undefined if unset) — the collapse animation
   *  stashes/restores the pre-collapse outer height here. */
  getData(key: string): string | undefined {
    return this.raw.dataset[key];
  }
  removeData(key: string): void {
    delete this.raw.dataset[key];
  }
  /** Read an inline style property value ("" if unset) — a window frame checks
   *  whether it has an explicit inline height before collapsing. */
  readStyle(prop: string): string {
    return this.raw.style.getPropertyValue(normalizeStyleProp(prop));
  }
  /** Dispatch a bubbling-less CustomEvent by name. (Geometry settles are NOT
   *  an event anymore — the window frame announces them through
   *  `WindowHandle.emitGeomSettled` / `onGeomSettled`, #874 W2.) */
  dispatch(event: string): void {
    this.raw.dispatchEvent(new CustomEvent(event));
  }

  // ── structure ──
  append(child: El): void {
    this.raw.appendChild(child.raw);
  }
  /** Append a plain text node — for an icon-then-label combo (an icon `El`
   *  child followed by a trailing text run) where `.text()` can't be used
   *  because it REPLACES all existing children; this only adds one. */
  appendText(s: string): void {
    this.raw.appendChild(document.createTextNode(s));
  }
  /** Insert `child` immediately before the existing child `ref` (a reactive
   *  list that keeps a trailing widget pinned last), or append at the end
   *  when `ref` is null — mirrors `Node.insertBefore`'s own
   *  null-ref-means-append contract. */
  insertBefore(child: El, ref: El | null): void {
    this.raw.insertBefore(child.raw, ref ? ref.raw : null);
  }
  /** Insert `child` immediately after the existing child `ref` — the
   *  reorder counterpart to `insertBefore` (a dragged row moving forward
   *  past a sibling lands right after it, not right before). */
  insertAfter(child: El, ref: El): void {
    this.raw.insertBefore(child.raw, ref.raw.nextSibling);
  }
  /** Insert `child` as the first child (a header band pushed above existing
   *  content). */
  prepend(child: El): void {
    this.raw.insertBefore(child.raw, this.raw.firstChild);
  }
  /** Remove every child (a Tree rebuilding its rows on each render). */
  clearChildren(): void {
    while (this.raw.firstChild) this.raw.removeChild(this.raw.firstChild);
  }
  remove(): void {
    this.raw.remove();
  }
  /** First descendant matching `selector`, wrapped as an `El` (null if none).
   *  Used by strip-level utilities (drag-reorder clearing/finding items) that
   *  can't hold per-child handles. */
  query(selector: string): El | null {
    const hit = this.raw.querySelector(selector);
    return hit instanceof HTMLElement ? new El(hit) : null;
  }
  /** All descendants matching `selector`, each wrapped as an `El`. */
  queryAll(selector: string): El[] {
    const out: El[] = [];
    for (const n of this.raw.querySelectorAll(selector)) {
      if (n instanceof HTMLElement) out.push(new El(n));
    }
    return out;
  }
  /** The nearest ancestor (starting at this element) matching `selector`,
   *  wrapped as an `El` (null if none) — a DOM-free `Element.closest`, for a
   *  driver that resolved a descendant via `queryAll` and needs its owning
   *  container (a reader pane resolving a plate `<img>` to its `<figure>`). */
  closest(selector: string): El | null {
    const hit = this.raw.closest(selector);
    return hit instanceof HTMLElement ? new El(hit) : null;
  }
  /** This element's parent, wrapped as an `El` (null at the root). */
  parent(): El | null {
    const p = this.raw.parentElement;
    return p instanceof HTMLElement ? new El(p) : null;
  }
  /** Identity comparison against another `El` — the DOM-free replacement for
   *  `elA === elB` (two `El` wrappers of the same underlying node don't
   *  compare equal by reference, only their `.raw` does). */
  sameAs(other: El | null): boolean {
    return !!other && this.raw === other.raw;
  }
  /** Replace this element's content with raw HTML (unlike `text`, which sets
   *  `textContent`) — for a driver rendering already-trusted markup (a
   *  caption banner, a definition popover) it builds itself, never
   *  attacker-controlled input. */
  html(markup: string): void {
    this.raw.innerHTML = markup;
  }
  /** This element's OWN already-attached shadow root, wrapped as an
   *  `ElRoot` (null if none) — the read-only counterpart to `attachShadow`
   *  (which CREATES one) for a driver that was handed an already-shadow-
   *  hosting widget's element via `.hostEl()` (e.g. the toolkit `HtmlView`
   *  widget, which attaches its content shadow root in its own
   *  constructor). */
  shadowContent(): ElRoot | null {
    return this.raw.shadowRoot ? new ElRoot(this.raw.shadowRoot) : null;
  }

  // ── events (caller owns the returned disposer) ──
  on(event: string, handler: (e: Event) => void): Dispose {
    this.raw.addEventListener(event, handler);
    return () => this.raw.removeEventListener(event, handler);
  }

  /** Delegated listener: fires the handler with a DOM-free view of the target
   *  (resolved off the composed path, so shadow content works) and the event.
   *  `capture` runs the listener in the capture phase (a window's swallow-click
   *  guard must beat the app's own click handlers). Caller owns the disposer. */
  onDelegated(
    event: string,
    handler: (target: DelegatedTarget, e: DelegatedEvent) => void,
    opts?: { capture?: boolean },
  ): Dispose {
    const listener = (e: Event) => {
      const target = resolveDelegatedTarget(e.composedPath());
      const me = e as MouseEvent;
      handler(target, {
        x: me.clientX,
        y: me.clientY,
        shift: me.shiftKey,
        alt: me.altKey,
        preventDefault: () => e.preventDefault(),
        stopPropagation: () => e.stopPropagation(),
      });
    };
    const capture = !!opts?.capture;
    this.raw.addEventListener(event, listener, capture);
    return () => this.raw.removeEventListener(event, listener, capture);
  }

  /** Delegated HTML5 drag listener — like `onDelegated` but the event view
   *  carries the drag payload (`data`) and a `relatedInside()` real-leave test.
   *  A Tree's row reorder / a table's column drag ride this. */
  onDragDelegated(
    event: string,
    handler: (target: DelegatedTarget, e: DelegatedDragEvent) => void,
  ): Dispose {
    const listener = (e: Event) => {
      const de = e as DragEvent;
      const dt = de.dataTransfer;
      const data: DragData = {
        getData: (m) => dt?.getData(m) ?? "",
        setData: (m, v) => dt?.setData(m, v),
        setDropEffect: (eff) => {
          if (dt) dt.dropEffect = eff;
        },
        setEffectAllowed: (eff) => {
          if (dt) dt.effectAllowed = eff as DataTransfer["effectAllowed"];
        },
        hasType: (m) => !!dt && dt.types.includes(m),
        raw: () => dt,
      };
      handler(resolveDelegatedTarget(de.composedPath()), {
        x: de.clientX,
        y: de.clientY,
        shift: de.shiftKey,
        alt: de.altKey,
        preventDefault: () => de.preventDefault(),
        stopPropagation: () => de.stopPropagation(),
        data,
        relatedInside: () => this.raw.contains(de.relatedTarget as Node | null),
      });
    };
    this.raw.addEventListener(event, listener);
    return () => this.raw.removeEventListener(event, listener);
  }
  /** Synthesize a click (a keyboard Enter/Space forwarding to the element's
   *  own click handler, so the same path runs whether clicked or key-fired). */
  click(): void {
    this.raw.click();
  }

  // ── form controls ──
  // The live value/checked properties do NOT reflect to content attributes
  // (once the user edits, `getAttribute` is stale), so these are genuine
  // property accessors — the reason a form field can't ride on `attr` alone.
  // `disabled`/`readonly` DO reflect, so those toggle the content attribute
  // (behaviorally identical, and it keeps the cast surface minimal).
  /** The control's current value (input / textarea / select / range). */
  getValue(): string {
    return (this.raw as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement).value;
  }
  setValue(v: string): void {
    (this.raw as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement).value = v;
  }
  /** The live checked state (checkbox / radio). */
  getChecked(): boolean {
    return (this.raw as HTMLInputElement).checked;
  }
  setChecked(on: boolean): void {
    (this.raw as HTMLInputElement).checked = on;
  }
  setDisabled(on: boolean): void {
    if (on) this.raw.setAttribute("disabled", "");
    else this.raw.removeAttribute("disabled");
  }
  setReadOnly(on: boolean): void {
    if (on) this.raw.setAttribute("readonly", "");
    else this.raw.removeAttribute("readonly");
  }
  hasAttr(name: string): boolean {
    return this.raw.hasAttribute(name);
  }
  /** `preventScroll` matters when grabbing focus into a freshly-mounted engine
   *  canvas — without it the browser scrolls the container to reveal the
   *  focused element (the DOOM boot focus-grab regression the P3 reviews
   *  caught when a migration dropped the flag). */
  focus(opts?: { preventScroll?: boolean }): void {
    this.raw.focus(opts);
  }
  blur(): void {
    this.raw.blur();
  }
  /** Select the whole value (input / textarea) — the "rename this" affordance. */
  selectAll(): void {
    (this.raw as HTMLInputElement | HTMLTextAreaElement).select();
  }
  /** Place the selection/caret at [start, end] (input / textarea) — caret-to-end
   *  after an autofocus. */
  setSelectionRange(start: number, end: number): void {
    (this.raw as HTMLInputElement | HTMLTextAreaElement).setSelectionRange(start, end);
  }
  /** The current caret/selection start offset (input / textarea) — falls back
   *  to the value's length when the control reports null (no active
   *  selection), matching the common `el.selectionStart ?? value.length`
   *  idiom every caller of this otherwise needs to repeat. */
  selectionStart(): number {
    const el = this.raw as HTMLInputElement | HTMLTextAreaElement;
    return el.selectionStart ?? el.value.length;
  }
  /** The current caret/selection end offset — see `selectionStart`. */
  selectionEnd(): number {
    const el = this.raw as HTMLInputElement | HTMLTextAreaElement;
    return el.selectionEnd ?? el.value.length;
  }
  /** Dispatch a genuine bubbling `input` Event on this element — for a
   *  PROGRAMMATIC value edit (an autocomplete popover accepting a
   *  suggestion) that must still notify any `input`-bound listener attached
   *  to it, same as if the user had typed. Distinct from `dispatch()`'s bare
   *  non-bubbling `CustomEvent` marker. */
  notifyInput(): void {
    this.raw.dispatchEvent(new Event("input", { bubbles: true }));
  }
  /** The rendered content height (textarea auto-grow measures this against a
   *  max, then sets an explicit height). */
  scrollHeight(): number {
    return this.raw.scrollHeight;
  }
  /** Layout content-box width, in CSS px (a chunky progress bar snapping its
   *  fill to whole blocks needs the live inner width). */
  clientWidth(): number {
    return this.raw.clientWidth;
  }
  clientHeight(): number {
    return this.raw.clientHeight;
  }
  /** Border-box width/height, in CSS px — the TRANSFORM-FREE size (a window
   *  frame carries a fade-in `scale()`, so `getBoundingClientRect` would report
   *  the scaled size; offset* reports the true layout size the frame's resize
   *  math needs). */
  offsetWidth(): number {
    return this.raw.offsetWidth;
  }
  offsetHeight(): number {
    return this.raw.offsetHeight;
  }
  /** Border-box left offset relative to the nearest positioned ancestor
   *  (`HTMLElement.offsetLeft`) — an absolutely-positioned overlay
   *  (Amp sequencer's playhead) computing its position relative to a
   *  sibling needs this, not `measure()` (viewport-relative, wrong once
   *  scroll/position differ from the positioned ancestor's origin). */
  offsetLeft(): number {
    return this.raw.offsetLeft;
  }
  /** Border-box top offset relative to the nearest positioned ancestor
   *  (`HTMLElement.offsetTop`) — the vertical counterpart of `offsetLeft`,
   *  read by an absolutely-positioned overlay item (Sheet's floating clipart/
   *  FancyText images) that drags in its container's own coordinate space. */
  offsetTop(): number {
    return this.raw.offsetTop;
  }
  /** Whether the element currently carries class `c` (a window frame branches on
   *  its own `collapsed`/`maximized`/`active` state marker). */
  hasClass(c: string): boolean {
    return this.raw.classList.contains(c);
  }
  /** Whether the element is currently attached to a document/shadow-root tree
   *  (`Node.isConnected`) — a live-poll loop (a lobby match-list refresh timer)
   *  uses this to stop once its window has been torn down, without holding an
   *  opaque top-level host handle just to ask "am I still mounted". */
  isConnected(): boolean {
    return this.raw.isConnected;
  }
  /** Whether `node` is this element or a descendant of it — a containment
   *  hit-test (an outside-pointer handler checking whether a click landed
   *  inside a menu/submenu). */
  contains(node: Node): boolean {
    return this.raw.contains(node);
  }
  /** Whether `node` IS this element — an identity check (matching a submenu
   *  stack entry against the flyout a hovered row's `closest()` resolved to). */
  is(node: Node): boolean {
    return this.raw === node;
  }
  /** Whether this element currently holds DOM focus — shadow-root-aware: an
   *  element mounted inside a shadow root reads `activeElement` off its OWN
   *  root, since `document.activeElement` retargets to the shadow HOST once
   *  the element is inside one (same retargeting `pointer-lock.ts`'s
   *  `locked()` reads around, and `js/shadow-selection.ts`'s header
   *  comment). An engine-host input bridge (DOSBox) gates its keyboard
   *  forwarding on this instead of a raw `document.activeElement` read. */
  hasFocus(): boolean {
    const root = this.raw.getRootNode() as ShadowRoot | Document;
    return this.raw.isConnected && root.activeElement === this.raw;
  }

  /** Reference equality against another `El` — the DOM-free counterpart to
   *  `is(node)` for a caller that only ever holds `El` handles (a drag/reorder
   *  handler comparing the hit-tested row against the row being dragged). */
  equals(other: El): boolean {
    return this.raw === other.raw;
  }
  /** Zero-based index of `child` among THIS element's direct children, or -1
   *  if `child` isn't one — a drag-reorder computing which direction a
   *  dragged row crossed a sibling in. */
  childIndex(child: El): number {
    return Array.prototype.indexOf.call(this.raw.children, child.raw);
  }
  /** Hit-test at viewport coordinates (`elementFromPoint`, resolved against
   *  this element's own root so it works inside a shadow-rooted app body),
   *  then walk up from the hit to the nearest ancestor-or-self matching
   *  `selector` that is a DIRECT CHILD of this element. Returns that child as
   *  an `El`, or null. For a pointer-CAPTURED drag gesture specifically: once
   *  an element holds pointer capture, every subsequent event's own target is
   *  pinned to the capturing element, not whatever the pointer is visually
   *  over — so "which sibling row is under the cursor right now" (Amp's
   *  Winamp-style playlist reorder) needs a genuine coordinate hit-test
   *  instead of the event's `composedPath()`. */
  elementUnderPoint(x: number, y: number, selector: string): El | null {
    const root = this.raw.getRootNode() as Document | ShadowRoot;
    let hit: Element | null = root.elementFromPoint(x, y);
    while (hit && hit !== this.raw) {
      if (hit.matches(selector) && hit.parentNode === this.raw) return new El(hit as HTMLElement);
      hit = hit.parentElement;
    }
    return null;
  }
  /** Hit-test at viewport coordinates against this element's own root, then
   *  walk up from the hit to the nearest ancestor-or-self matching `selector`,
   *  bounded by this element (the match must be a DESCENDANT of it — any
   *  depth, unlike `elementUnderPoint`'s direct-child rule). Returns that
   *  descendant as an `El`, or null. The DOM-free form of
   *  `document.elementFromPoint(x, y)?.closest(sel)`: a drag that tracks
   *  "which grid cell is under the pointer now" (Sheet's range-select and
   *  fill-handle gestures) needs the coordinate hit-test, and its cells sit
   *  two levels down (`table > tbody > tr > td`). */
  closestUnderPoint(x: number, y: number, selector: string): El | null {
    const root = this.raw.getRootNode() as Document | ShadowRoot;
    let hit: Element | null = root.elementFromPoint(x, y);
    while (hit && hit !== this.raw) {
      if (hit.matches(selector) && this.raw.contains(hit)) return new El(hit as HTMLElement);
      hit = hit.parentElement;
    }
    return null;
  }
  /** The closest ancestor window frame (`.yore-window`), resolved by walking up
   *  through one shadow boundary (`getRootNode().host`) when this element
   *  sits inside an app's shadow-DOM body — the same lookup `EngineHost` does
   *  internally for its own titlebar routing (`sdk/platform/engine-host.ts`'s
   *  private `TK_WINDOW_SEL` constant). Returns the interned `WindowHandle`
   *  (#874 W1 — never an element, and `===`-comparable), suitable for
   *  `pickPath({ parent })` / `customDialog({ parent })`, which resolve it back
   *  to a real window internally — `null` if this element isn't (yet) inside a
   *  mounted window. */
  closestWindow(): WindowHandle | null {
    const root = this.raw.getRootNode();
    if (!(root instanceof ShadowRoot)) return null;
    const win = root.host.closest(TK_WINDOW_SEL);
    return win ? windowHandle(win) : null;
  }
  /** Attach (and return) an open shadow root — the app-isolation host. The
   *  ShadowRoot is a boundary object: app-mount and the mounted app render
   *  their own DOM into it, so it's handed back raw (the frame stores it as its
   *  content root, the same posture as the WM element handoffs). */
  attachShadow(): ShadowRoot {
    return this.raw.attachShadow({ mode: "open" });
  }

  // ── <progress> reads/writes ──
  // `.value`/`.position` are computed native reads with no attribute mirror
  // (position is value/max, or -1 when indeterminate), so a progress bar's
  // state queries go through these rather than `getValue`/`attr`.
  progressValue(): number {
    return (this.raw as HTMLProgressElement).value;
  }
  progressPosition(): number {
    return (this.raw as HTMLProgressElement).position;
  }
  /** Set the live `.value` PROPERTY (not the `value` content attribute —
   *  `attr("value", …)` only sets the initial state; a driver updating a
   *  progress bar during a download must write the property). */
  setProgressValue(v: number): void {
    (this.raw as HTMLProgressElement).value = v;
  }

  // ── measurement / layout reads ──
  /** This element's layout box, viewport-relative (getBoundingClientRect). */
  measure(): Rect {
    const r = this.raw.getBoundingClientRect();
    return {
      left: r.left,
      top: r.top,
      right: r.right,
      bottom: r.bottom,
      width: r.width,
      height: r.height,
    };
  }
  /** A resolved computed-style property (e.g. the live `grid-template-columns`
   *  track list). */
  computedStyle(prop: string): string {
    return getComputedStyle(this.raw).getPropertyValue(normalizeStyleProp(prop));
  }
  /** Force a synchronous layout flush (read `offsetHeight`) so a just-applied
   *  inline style is committed before the next mutation — the transition
   *  `from`-state trick. */
  reflow(): void {
    void this.raw.offsetHeight;
  }
  /** Observe the element's content box; `fn(w, h)` fires on layout changes in
   *  CSS px. Owns the observer; the returned disposer stops it. */
  observeSize(fn: (w: number, h: number) => void): Dispose {
    const ro = new ResizeObserver(() => fn(this.raw.clientWidth, this.raw.clientHeight));
    ro.observe(this.raw);
    return () => ro.disconnect();
  }
  /** Observe attribute mutations on this element (`MutationObserver` scoped
   *  to `attributes: true, attributeFilter: names`); `fn()` fires on each
   *  mutation batch. Owns the observer; the returned disposer stops it. A
   *  guest-screen canvas whose `width`/`height` content attributes change at
   *  runtime (Machines' `screen-host.ts` re-fitting the window to a guest
   *  resolution change) is the reference use — CSS layout size alone
   *  (`observeSize`) can't see this, since the canvas is letterbox-scaled
   *  independently of its intrinsic backing size. */
  observeAttrs(names: string[], fn: () => void): Dispose {
    const mo = new MutationObserver(() => fn());
    mo.observe(this.raw, { attributes: true, attributeFilter: names });
    return () => mo.disconnect();
  }
  /** The `<canvas>` `width`/`height` IDL properties — numeric, canvas-
   *  specific (NOT a generic attribute read: these have their own per-spec
   *  parsing/defaulting). Machines' guest-screen re-fit reads a guest's
   *  native framebuffer resolution this way. Throws if this element isn't a
   *  canvas. */
  canvasSize(): { width: number; height: number } {
    if (!(this.raw instanceof HTMLCanvasElement)) {
      throw new Error("El.canvasSize: element is not a <canvas>");
    }
    return { width: this.raw.width, height: this.raw.height };
  }

  // ── scrolling ──
  /** Scroll the nearest scrollable ancestor just enough to reveal this element. */
  scrollIntoViewNearest(): void {
    this.raw.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  /** Reveal the i-th child — index-based so keyboard nav needn't hold child
   *  handles (the model index is the address). */
  scrollChildIntoViewNearest(i: number): void {
    this.raw.children[i]?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  /** Set this element's own vertical scroll offset directly. */
  setScrollTop(top: number): void {
    this.raw.scrollTop = top;
  }
  /** Read this element's own vertical scroll offset (an infinite-scroll
   *  "near the bottom yet?" check pairs this with `clientHeight()` and
   *  `scrollHeight()`). */
  scrollTop(): number {
    return this.raw.scrollTop;
  }
  scrollWidth(): number {
    return this.raw.scrollWidth;
  }
  setScrollLeft(left: number): void {
    this.raw.scrollLeft = left;
  }

  // ── pointer-drag (the one capture loop) ──
  /** pointerdown → pointer capture → per-move samples → pointerup/cancel
   *  release, on THIS element as the drag surface. Capture keeps move/end
   *  arriving even if the pointer leaves the surface — no document listeners.
   *  A second pointerdown mid-drag is ignored (single-pointer gestures). The
   *  caller gets plain `PointerSample`s and layers its own axis/snap/delta
   *  logic; all the DOM (capture, cursor, ignore-selector, preventDefault)
   *  lives here. Returns a disposer that detaches everything.
   *
   *  `opts.scope: "window"` swaps the capture routing for window-scoped
   *  move/up/cancel listeners — the one shape capture can't serve, a gesture
   *  that reparents its own drag surface (see `DragMechanics.scope`). */
  onDrag(opts: DragMechanics): Dispose {
    const windowScoped = opts.scope === "window";
    // Where the in-gesture listeners live: on the element (whose pointer
    // capture is what keeps them arriving even off-surface) or on the window.
    const stream: EventTarget = windowScoped ? window : this.raw;
    let active: { pointerId: number; prevCursor: string } | null = null;
    const sample = (pe: PointerEvent): PointerSample => pointerSampleFrom(pe);
    const onMove = (ev: Event) => {
      const pe = ev as PointerEvent;
      if (!active || pe.pointerId !== active.pointerId) return;
      opts.onMove(sample(pe));
    };
    const detach = () => {
      stream.removeEventListener("pointermove", onMove);
      stream.removeEventListener("pointerup", onEnd);
      stream.removeEventListener("pointercancel", onEnd);
    };
    const onEnd = (ev: Event) => {
      const pe = ev as PointerEvent;
      if (!active || pe.pointerId !== active.pointerId) return;
      const s = sample(pe);
      if (!windowScoped && this.raw.hasPointerCapture(pe.pointerId)) {
        this.raw.releasePointerCapture(pe.pointerId);
      }
      if (opts.cursor) this.raw.style.cursor = active.prevCursor;
      active = null;
      detach();
      opts.onEnd?.(s);
    };
    const onStart = (ev: Event) => {
      const pe = ev as PointerEvent;
      if (pe.button !== 0 || active) return;
      if (opts.ignoreSelector) {
        const sel = opts.ignoreSelector;
        if (pe.composedPath().some((el) => el instanceof Element && el.matches(sel))) return;
      }
      pe.preventDefault();
      const prevCursor = this.raw.style.cursor;
      if (opts.cursor) this.raw.style.cursor = opts.cursor;
      if (!windowScoped) this.raw.setPointerCapture(pe.pointerId);
      active = { pointerId: pe.pointerId, prevCursor };
      stream.addEventListener("pointermove", onMove);
      stream.addEventListener("pointerup", onEnd);
      stream.addEventListener("pointercancel", onEnd);
      opts.onStart?.(sample(pe));
    };
    this.raw.addEventListener("pointerdown", onStart);
    return () => {
      this.raw.removeEventListener("pointerdown", onStart);
      detach();
    };
  }

  // ── keyboard / wheel / free pointer stream (#627 Phase 3 §1) ──
  /** keydown+keyup on THIS element, as `KeySample`s — fires only while the
   *  element (or a descendant) holds DOM focus, same as any plain keydown/
   *  keyup listener would. The element-scoped half of the keyboard
   *  vocabulary; the module-level `onGlobalKeys` below is the window-wide
   *  half (for the "keyup anywhere clears held state" pattern several games
   *  need, where DOM focus can't be relied on to still be on the element by
   *  the time the key is released). */
  onKeys(fn: (k: KeySample) => void): Dispose {
    const down = (ev: Event) => fn(keySampleFrom(ev as KeyboardEvent, "down"));
    const up = (ev: Event) => fn(keySampleFrom(ev as KeyboardEvent, "up"));
    this.raw.addEventListener("keydown", down);
    this.raw.addEventListener("keyup", up);
    return () => {
      this.raw.removeEventListener("keydown", down);
      this.raw.removeEventListener("keyup", up);
    };
  }

  /** Wheel ticks on this element, as normalized `WheelSample`s. Registered
   *  non-passive so `consume()` can actually suppress the browser's default
   *  scroll/zoom (a passive listener's `preventDefault()` is a silent no-op). */
  onWheel(fn: (w: WheelSample) => void): Dispose {
    const handler = (ev: Event) => fn(wheelSampleFrom(ev as WheelEvent));
    this.raw.addEventListener("wheel", handler, { passive: false });
    return () => this.raw.removeEventListener("wheel", handler);
  }

  /** A free-running pointer observation stream on this element — see
   *  `PointerStreamOpts` for the down/move/up/cancel shape and what
   *  `capture` does. Unlike `onDrag`, this never calls `preventDefault()` or
   *  touches `cursor` itself — a caller that needs either does so through the
   *  `PointerSample`/`El` methods, on its own terms. */
  onPointerStream(opts: PointerStreamOpts): Dispose {
    const onDown = (ev: Event) => {
      const pe = ev as PointerEvent;
      if (opts.capture) this.raw.setPointerCapture(pe.pointerId);
      opts.onDown?.(pointerSampleFrom(pe), {
        capture: () => this.raw.setPointerCapture(pe.pointerId),
      });
    };
    const onMove = (ev: Event) => opts.onMove?.(pointerSampleFrom(ev as PointerEvent));
    const onUp = (ev: Event) => {
      const pe = ev as PointerEvent;
      // Covers both the blanket `capture: true` mode and a per-gesture
      // `ctl.capture()` — release is by actual held state, not by option.
      if (this.raw.hasPointerCapture(pe.pointerId)) {
        this.raw.releasePointerCapture(pe.pointerId);
      }
      opts.onUp?.(pointerSampleFrom(pe));
    };
    const onCancel = (ev: Event) => opts.onCancel?.(pointerSampleFrom(ev as PointerEvent));
    this.raw.addEventListener("pointerdown", onDown);
    this.raw.addEventListener("pointermove", onMove);
    this.raw.addEventListener("pointerup", onUp);
    this.raw.addEventListener("pointercancel", onCancel);
    // `click`/`contextmenu` are higher-level than the pointer events above
    // (they don't exist in the pointer-event stream) — wired only when a
    // handler asks for them so a pure down/move/up consumer adds no listeners.
    const onClick = opts.onClick
      ? (ev: Event) => opts.onClick?.(pointerSampleFrom(ev as MouseEvent))
      : null;
    const onContextMenu = opts.onContextMenu
      ? (ev: Event) => opts.onContextMenu?.(pointerSampleFrom(ev as MouseEvent))
      : null;
    if (onClick) this.raw.addEventListener("click", onClick);
    if (onContextMenu) this.raw.addEventListener("contextmenu", onContextMenu);
    return () => {
      this.raw.removeEventListener("pointerdown", onDown);
      this.raw.removeEventListener("pointermove", onMove);
      this.raw.removeEventListener("pointerup", onUp);
      this.raw.removeEventListener("pointercancel", onCancel);
      if (onClick) this.raw.removeEventListener("click", onClick);
      if (onContextMenu) this.raw.removeEventListener("contextmenu", onContextMenu);
    };
  }

  // ── animation ──
  /** Awaitable WAAPI animation on this element — plain keyframe DATA, never a
   *  DOM `Keyframe` type (mirrors `sdk/gui/toolkit.ts`'s free-function
   *  `animate(widget, …)`, duplicated here since a DOM-free program driving
   *  an `El` directly — not a toolkit `Widget` — needs the same escape hatch;
   *  terminal-window.ts's visual-bell flash is the first caller). Always
   *  resolves (a cancelled animation's rejected `.finished` is swallowed),
   *  same contract as the toolkit's version. */
  animate(frames: AnimFrame[], o: AnimateOpts): Promise<void> {
    const anim = this.raw.animate(frames as Keyframe[], {
      duration: o.duration,
      easing: o.easing,
      iterations: o.iterations,
      fill: o.fill,
    });
    return anim.finished.then(
      () => undefined,
      () => undefined,
    );
  }

  // ── adopted sheets ──
  /** Adopt a micro-sheet into this element's containing root right now; returns
   *  false if it hasn't landed in a shadow root / the document yet. */
  adopt(css: string): boolean {
    return adoptMicroSheet(this.raw, css);
  }
  /** Adopt a micro-sheet as soon as the element lands in a real root, retrying
   *  until it does (Chromium delivers an initial ResizeObserver callback even
   *  for a detached element, so a one-shot would miss widgets built detached —
   *  e.g. a modal built in a fragment then moved into its host). Owns the
   *  observer; the returned disposer stops it. */
  adoptWhenRooted(css: string): Dispose {
    const ro = new ResizeObserver(() => {
      if (adoptMicroSheet(this.raw, css)) ro.disconnect();
    });
    ro.observe(this.raw);
    return () => ro.disconnect();
  }
}

/** A DOM-free handle onto a shadow-root CONTENT SCOPE — the same query/
 *  mutate/delegate vocabulary `El` exposes for a single element, but for a
 *  root that OWNS a subtree rather than being an element itself. Reached via
 *  `El.shadowContent()` (an already-attached shadow root, e.g. an `HtmlView`
 *  widget's nested content root handed out through `.hostEl()`) — never
 *  constructed directly by a driver. Content-rendering (`HtmlView.loadHtml`)
 *  stays on the toolkit widget; this is for the imperative DOM-side work a
 *  widget's declarative API can't express (Omnia's reader-host: figure/
 *  nation-media hydration, the dblclick definition popover). */
export class ElRoot {
  private readonly raw: ShadowRoot;
  constructor(raw: ShadowRoot) {
    this.raw = raw;
  }

  /** First descendant matching `selector`, wrapped as an `El` (null if none). */
  query(selector: string): El | null {
    const hit = this.raw.querySelector(selector);
    return hit instanceof HTMLElement ? new El(hit) : null;
  }
  /** All descendants matching `selector`, each wrapped as an `El`. */
  queryAll(selector: string): El[] {
    const out: El[] = [];
    for (const n of this.raw.querySelectorAll(selector)) {
      if (n instanceof HTMLElement) out.push(new El(n));
    }
    return out;
  }
  /** Append `child` as this root's last child. */
  append(child: El): void {
    this.raw.appendChild(child.raw);
  }
  /** Insert `child` immediately before `ref` (append at the end when `ref`
   *  is null) — mirrors `Node.insertBefore`'s own null-ref-means-append
   *  contract. */
  insertBefore(child: El, ref: El | null): void {
    this.raw.insertBefore(child.raw, ref ? ref.raw : null);
  }

  /** Delegated listener scoped to this root: fires `handler` with a DOM-free
   *  view of the target (resolved off the composed path, so content the root
   *  itself rendered still resolves) and the event. Caller owns the disposer.
   *  Same contract as `El.onDelegated`. */
  onDelegated(
    event: string,
    handler: (target: DelegatedTarget, e: DelegatedEvent) => void,
  ): Dispose {
    const listener = (e: Event) => {
      const target = resolveDelegatedTarget(e.composedPath());
      const me = e as MouseEvent;
      handler(target, {
        x: me.clientX,
        y: me.clientY,
        shift: me.shiftKey,
        alt: me.altKey,
        preventDefault: () => e.preventDefault(),
        stopPropagation: () => e.stopPropagation(),
      });
    };
    this.raw.addEventListener(event, listener);
    return () => this.raw.removeEventListener(event, listener);
  }

  /** The current selection's plain text, scoped to this root where the
   *  browser exposes `ShadowRoot.getSelection()` (Chromium), falling back to
   *  the document-wide selection otherwise (a reader pane's dblclick lookup,
   *  when the caret-range word expansion comes up empty). */
  selectionText(): string {
    const withSel = this.raw as ShadowRoot & { getSelection?: () => Selection | null };
    const sel = withSel.getSelection ? withSel.getSelection() : window.getSelection();
    return (sel?.toString() || "").trim();
  }
}

export function createEl(tag: string): El {
  return new El(tag);
}

/** Wrap an EXISTING element in an `El` handle — the bridge for `js/` programs
 *  that already hold a raw element (a taskbar item, a desktop icon) and want to
 *  drive it through platform primitives (`onDragDelegated`, `measure`, …)
 *  instead of hand-rolling `addEventListener`/`DataTransfer`. The element the
 *  caller passes is a lib-dom type, so this is only callable from a dom-typed
 *  (`js/`) module, never from the DOM-free toolkit. */
export function wrapEl(el: HTMLElement): El {
  return new El(el);
}

// ── the opaque host handle (#627 — the abstraction-principle correction) ──
// An opaque handle is a REAL TYPE, never `unknown`. `unknown` is not
// abstraction: it permits forgery (a program can pass a `<div>`, a string, or
// another app's element), it is undiscoverable (no IDE surface, no compile-time
// contract), and it defers the contract to a runtime throw. A brand costs
// nothing at runtime and the compiler enforces the whole thing.
//
// `HostEl` names "the element a widget handed out through `.hostEl()`". A
// program may HOLD one and hand it back to platform. Three separate mechanisms
// keep it from doing anything else, and they are NOT all the type system:
//
//   1. INSPECTION — blocked by the brand. `h.tagName` is a compile error, in
//      every tsconfig.
//   2. LITERAL FORGERY — blocked by the brand. The brand key is a `unique
//      symbol` that is `declare`d and never defined, so no program can name it
//      and `{ [BRAND]: true }` cannot be written.
//   3. PROVENANCE (minting) — blocked by a GATE, not by the brand.
//      `scripts/check-host-mint.mjs` restricts imports of `asHostEl` to
//      `sdk/gui/**` and `sdk/platform/**`. Without it, nothing stopped a
//      program: ES modules have no module-private exports, `asHostEl` sits in
//      the same file as `createEl`, and every DOM driver already imports
//      `createEl` — so `asHostEl(createEl("div"))` type-checks from a program
//      with no cast at all. The earlier claim here that "only platform and the
//      toolkit can produce an `El`" was simply false; the gate is what makes
//      the restriction real.
//
// A deliberate `el as unknown as HostEl` still compiles and always will —
// TypeScript cannot forbid it. That is banned by rule 1 of
// `.claude/rules/platform-layering.md` and caught in review, not by a gate;
// unlike an innocuous-looking `asHostEl(...)` call, it is loud at the call site.
//
// The brand is a `unique symbol` that is DECLARED but never defined, so the
// type exists only at compile time — a `HostEl` value IS the raw element at
// runtime, exactly as `.hostEl()` has always handed out. The two casts that
// bridge the brand live in this file and nowhere else (`asHostEl`, `hostNode`).
//
// MIGRATION STATUS (honest): the `host*(hostEl: unknown)` family below is
// mid-conversion. The functions already converted take `HostEl`; the rest still
// take `unknown` and are TRANSITIONAL DEBT with a burn-down, not a design — see
// `.claude/rules/platform-layering.md`. A `HostEl` is assignable to `unknown`,
// so a converted producer feeds an unconverted consumer without a cast; the
// reverse is (correctly) an error, which is what makes the burn-down monotone.
declare const HOST_EL_BRAND: unique symbol;

/** An opaque handle to an element a widget owns and handed out through
 *  `.hostEl()`. Hold it, hand it back to a `sdk/platform/` seam — never read
 *  it, never construct one. Compile-time only; the runtime value is the
 *  element itself. */
export interface HostEl {
  readonly [HOST_EL_BRAND]: true;
}

/** Mint the opaque host handle for an element platform (or the toolkit, the
 *  one layer above that still legitimately holds `El`s) owns. This is the ONLY
 *  mint, and `scripts/check-host-mint.mjs` — not the type system — is what
 *  keeps a program from calling it: the gate allows this import only from
 *  `sdk/gui/**` and `sdk/platform/**`. */
export function asHostEl(el: El): HostEl {
  return el.raw as unknown as HostEl;
}

/** Unwrap a host handle to platform's own node handle. Platform-internal: the
 *  inverse of `asHostEl`, and the reason the `host*()` seams below need no
 *  runtime validation — the type system already proved the caller was handed
 *  this by `asHostEl`. */
function hostNode(h: HostEl): El {
  return new El(h as unknown as HTMLElement);
}

/** Unwrap a host handle to platform's node handle, for a DOM-typed DRIVER
 *  (`tsconfig.drivers.json`) that owns the element's DOM outright — the
 *  sanctioned replacement for a driver's `host as HTMLElement` entry cast,
 *  which the brand now (correctly) rejects. `elFromHost` is the `unknown`-
 *  taking predecessor and is transitional; this one is typed. */
export function elOfHost(h: HostEl): El {
  return hostNode(h);
}

/** Wrap a node handed across an OPAQUE boundary as an `El`, with the
 *  unavoidable cast living HERE in the platform layer so the caller's side
 *  names no DOM type (it must stay clean under the no-DOM gate's
 *  es2022+webworker lib).
 *
 *  `.hostEl()` no longer feeds this — it hands out a typed `HostEl`, whose
 *  unwrap is `elOfHost` above. What is left for `wrapUnknown` is the
 *  UNCONVERTED half of the burn-down: the `host*(hostEl: unknown)` seams and
 *  `.js`-sourced handles that still arrive untyped and have to be adopted
 *  somewhere. It shrinks as those seams convert (see
 *  `.claude/rules/platform-layering.md` §4) and should not gain new callers.
 *  TRANSITIONAL (#627 Phase 3 spec §6): program code must not import this name
 *  directly — use `elFromHost` below, the sanctioned landing spot for the same
 *  cast. */
export function wrapUnknown(el: unknown): El {
  return new El(el as HTMLElement);
}

/** Adopt an opaque handle — a `.hostEl()` handout, or the (possibly-null)
 *  result of `El.closestWindow()` — as a full `El` node handle: append/text/
 *  measure/style/query/listeners, the whole surface. For a driver that only
 *  needs ONE narrow operation on a host, prefer the single-purpose seams
 *  below (`mountHostChild`/`observeHostSize`/`onHostPointerDown`) instead —
 *  this is for a driver that genuinely needs the full `El` surface (butler's
 *  character/reply hosts; window-positioning reads/writes off a
 *  `closestWindow()` result). The cast still lives here, inside platform —
 *  `wrapUnknown` just isn't the name a DOM-free call site imports. */
export function elFromHost(hostEl: unknown): El {
  return wrapUnknown(hostEl);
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
export function viewport(): { width: number; height: number } {
  return { width: window.innerWidth, height: window.innerHeight };
}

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
  if (navigator.userAgentData?.mobile) return true;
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
export function prefersDarkMode(): boolean {
  return !!window.matchMedia?.("(prefers-color-scheme: dark)").matches;
}

/** Fires `fn()` whenever the OS/browser dark/light preference FLIPS — does
 *  NOT fire immediately with the current state (same posture as a raw
 *  `matchMedia(...).addEventListener("change", ...)`; pair with
 *  `prefersDarkMode()` for the initial read). The DOM-free replacement for a
 *  nodom-checked module's own `MediaQueryList` listener. Returns a disposer;
 *  a no-op disposer if `matchMedia` isn't available. */
export function onColorSchemeChange(fn: () => void): Dispose {
  const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
  if (!mq) return () => {};
  mq.addEventListener("change", fn);
  return () => mq.removeEventListener("change", fn);
}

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
// Window-scoped — not tied to any one `El` — for the "keyup anywhere / blur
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
 *  for when to reach for this over the element-scoped `El.onKeys`. */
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
 *  `El.observeSize` for state that must track the VIEWPORT itself, not one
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
export function installFocusGuard(el: El, opts?: { isLive?(): boolean }): void {
  const isLive = opts?.isLive ?? (() => true);
  const node = el.raw;
  const root = node.getRootNode() as ShadowRoot | Document;
  const rootHost = "host" in root ? root.host : null;
  const win = ((rootHost as Element | null) || node).closest(TK_WINDOW_SEL);
  if (!win) return;
  const refocus = () => {
    if (isLive() && node.isConnected && root.activeElement !== node) {
      node.focus({ preventScroll: true });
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
 *  `El.onPointerStream`, for a surface that must observe pointer activity it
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
 *  here. Each sample's `hits(selector)` resolves against the real element under
 *  the pointer (the canvas being transparent), the DOM-free replacement for the
 *  games' old `e.target.closest(chromeSelector)` desktop-chrome guard. */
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
// reach its ONE non-El-shaped capability: the window-ACTIVATION-scoped key
// route (CbWindow/WindowSurface's `setKeyHandler`, pushed/popped onto the
// keyboard broker as the window becomes/stops being the active app window —
// NOT plain DOM focus, so `El.onKeys` is not a substitute). The cast lives
// here, once, so toy-shell never names `KeyboardEvent`.

interface KeyHandlerHost {
  setKeyHandler(fn: ((e: KeyboardEvent) => boolean | void) | null): void;
}

/** Register (or, passing `null`, clear) a `KeySample`-based handler on an
 *  opaque pc-window handle. */
export function setOpaqueWindowKeyHandler(
  win: unknown,
  fn: ((k: KeySample) => boolean | void) | null,
): void {
  (win as KeyHandlerHost).setKeyHandler(
    fn ? (e) => fn(keySampleFrom(e, e.type === "keyup" ? "up" : "down")) : null,
  );
}

/** Append an `El` directly to `document.body` — the body-mounted-floater
 *  pattern for a DOM-free composer (a wallpaper's fullscreen canvas layer)
 *  that isn't going through the toolkit's `Surface` (no z-band chrome, just
 *  a raw layer at its own fixed z-index). Returns a disposer that removes it. */
export function mountToDocumentBody(el: El): Dispose {
  document.body.appendChild(el.raw);
  return () => el.remove();
}

/** Await a custom element's registration (`customElements.whenDefined`) —
 *  the DOM-free wait for a classic-glue custom element (WASM-4's
 *  `<wasm4-app>` Lit runtime) to finish `customElements.define`-ing before a
 *  driver constructs/appends an instance of it. */
export function whenElementDefined(tag: string): Promise<void> {
  return customElements.whenDefined(tag).then(() => undefined);
}

/** Append `child` into an opaque `.hostEl()` handout (`unknown`) — the single
 *  unavoidable unknown→`El` bridge for a driver being ported OFF `wrapUnknown`
 *  itself (#627 Phase 3 §3's `EngineHost` consumers: the driver builds its own
 *  subtree with `createEl`/`El` methods same as always, but never unwraps the
 *  opaque host handle it was handed — this does that once, here, so the call
 *  site never names `wrapUnknown`). */
export function mountHostChild(hostEl: unknown, child: El): void {
  wrapUnknown(hostEl).append(child);
}

/** Adopt a micro-sheet into an opaque `.hostEl()` handout's containing root —
 *  the module-level counterpart to `El.adopt` for a driver being ported OFF
 *  `wrapUnknown` itself (same posture as `mountHostChild`). Returns false if
 *  the host hasn't landed in a shadow root / the document yet. */
export function adoptHostStyles(hostEl: HostEl, css: string): boolean {
  return hostNode(hostEl).adopt(css);
}

/** Set the `class` attribute on an opaque `.hostEl()` handout — the
 *  module-level counterpart to `El.attr("class", …)` for a driver being
 *  ported OFF `wrapUnknown` itself (same posture as `mountHostChild`). */
export function setHostClass(hostEl: HostEl, cls: string): void {
  hostNode(hostEl).attr("class", cls);
}

/** Clear an opaque `.hostEl()` handout and apply inline styles — the unknown→`El`
 *  bridge so invite-card.ts (and similar template-rendering layers) never need to
 *  name `wrapUnknown` themselves. The returned host is consumed by `Widget.mountInto`
 *  or never re-read; the host element is reset for reuse. */
export function resetHost(hostEl: unknown, styles?: Record<string, string>): void {
  const el = wrapUnknown(hostEl);
  el.clearChildren();
  for (const [prop, value] of Object.entries(styles ?? {})) {
    el.style(prop, value);
  }
}

/** Mount an opaque element built by a js/ DOM component (`createSeekBar().el`,
 *  …) into an opaque `.hostEl()` handout. Both casts stay inside platform, so
 *  a DOM-free driver can host a classic component without ever naming
 *  `wrapUnknown` or an element type — #627/#807. */
export function mountHostNode(hostEl: unknown, node: unknown): void {
  wrapUnknown(hostEl).append(wrapUnknown(node));
}

/** Adopt a micro-sheet into the root containing an opaque `.hostEl()` handout,
 *  as soon as it lands in one (`El.adoptWhenRooted`) — how a driver ported off
 *  `wrapUnknown` gets the CSS-only rules inline styles can't express
 *  (`@keyframes`, `::-webkit-scrollbar`, `:host(...)`) into its window's shadow
 *  root without ever unwrapping the host. Returns the observer's disposer. */
export function adoptHostSheetWhenRooted(hostEl: unknown, css: string): Dispose {
  return wrapUnknown(hostEl).adoptWhenRooted(css);
}

/** Add/remove a state class on an opaque `.hostEl()` handout (the toggle form
 *  of `addHostClass` — Amp's `is-overflowing` marquee state). */
export function toggleHostClass(hostEl: unknown, cls: string, on: boolean): void {
  wrapUnknown(hostEl).toggleClass(cls, on);
}

/** The opaque `.hostEl()` handout's content-box width in CSS px — the one-shot
 *  read a driver needs when its host is also the measured surface (Amp's
 *  marquee compares its text's `scrollWidth` against it to decide whether to
 *  scroll); `observeHostSize` is the reactive counterpart. */
export function hostClientWidth(hostEl: unknown): number {
  return wrapUnknown(hostEl).clientWidth();
}

/** Delegated listener on an opaque `.hostEl()` handout — same contract as
 *  `El.onDelegated` (DOM-free target + event views, composed-path resolution),
 *  for a driver that never unwraps its host (Amp's right-click-anywhere backend
 *  menu, wired identically on all four of its surfaces). */
export function onHostDelegated(
  hostEl: unknown,
  event: string,
  handler: (target: DelegatedTarget, e: DelegatedEvent) => void,
  opts?: { capture?: boolean },
): Dispose {
  return wrapUnknown(hostEl).onDelegated(event, handler, opts);
}

/** Append one opaque host-shaped value as a child of ANOTHER opaque
 *  `.hostEl()` handout — the fully-untyped counterpart to `mountHostChild`
 *  for a caller that holds neither side as a typed `El` (a shared system
 *  module like js/path-bar.ts / js/folder-view.ts that deliberately exposes
 *  its own raw element for a DOM-owning host to adopt, mounted into a
 *  toolkit `.hostEl()` host by a DOM-free driver — Filer's path-bar/
 *  folder-view adoption is the reference caller). */
export function appendHostChild(hostEl: unknown, child: unknown): void {
  wrapUnknown(hostEl).append(wrapUnknown(child));
}

/** Observe an opaque `.hostEl()` handout's content-box size — the module-level
 *  counterpart to `El.observeSize` for a driver that never unwraps its host
 *  itself (the terminal driver's "refit the active tab as the window resizes"
 *  watch). Owns the observer; the returned disposer stops it. */
export function observeHostSize(hostEl: unknown, fn: (w: number, h: number) => void): Dispose {
  return wrapUnknown(hostEl).observeSize(fn);
}

/** Fire `fn` on any `pointerdown` anywhere inside an opaque `.hostEl()`
 *  handout — the terminal driver's "any click in the panes refocuses the
 *  active tab" (doom-style) watch, for a driver that never unwraps its host
 *  itself. */
export function onHostPointerDown(hostEl: unknown, fn: () => void): Dispose {
  return wrapUnknown(hostEl).on("pointerdown", fn);
}

/** The first descendant of an opaque handle matching `selector`, wrapped as
 *  `El` (null if none) — the query-family counterpart to `mountHostChild`,
 *  for a driver that never unwraps its host/window handle itself (Machines'
 *  `screen-host.ts` locating the guest canvas a backend mounted into its
 *  `.hostEl()` screen host). */
export function queryHostChild(hostEl: unknown, selector: string): El | null {
  return wrapUnknown(hostEl).query(selector);
}

/** Set an inline style property on an opaque handle — a `.hostEl()` handout,
 *  or any other element a DOM-free caller was only ever given as `unknown`
 *  (a yore-window handle, for `screen-host.ts`'s guest-resolution re-fit). */
export function setHostStyle(hostEl: unknown, prop: string, value: string): void {
  wrapUnknown(hostEl).style(prop, value);
}

/** Add a class to an opaque `.hostEl()` handout — the module-level counterpart
 *  to `El.addClass` for a driver that styles the host element it was handed
 *  without ever unwrapping it. */
export function addHostClass(hostEl: HostEl, cls: string): void {
  hostNode(hostEl).addClass(cls);
}

/** Bind a full `El` handle onto an opaque `.hostEl()` handout that IS itself
 *  the element a driver must read/write directly — distinct from
 *  `mountHostChild`'s "build my own subtree, mount it into an empty host"
 *  shape. For a driver bound to an ALREADY-BUILT interactive control the
 *  view constructed (a toolkit `TextArea`/`Input` widget's own element,
 *  handed out via `.hostEl()`) that needs the full `El` surface — value,
 *  selection, keys, inline style (buzz-window.ts's composer textarea/color
 *  input are the reference callers). The unavoidable unknown→El cast lives
 *  here so the call site never touches `wrapUnknown` itself. */
export function bindHostEl(hostEl: unknown): El {
  return wrapUnknown(hostEl);
}

/** An opaque `.hostEl()` handout's OWN already-attached shadow content root
 *  (null if none) — the module-level counterpart to `El.shadowContent` for a
 *  driver that never unwraps its host itself (Omnia's reader-host, handed the
 *  `HtmlView` widget's element, whose content shadow root the widget attaches
 *  in its own constructor). */
export function hostShadowContent(hostEl: unknown): ElRoot | null {
  return wrapUnknown(hostEl).shadowContent();
}

/** Set an inline style property on an opaque `.hostEl()` handout — the
 *  module-level counterpart to `El.style` for a driver that never unwraps
 *  its host itself (Mail's preview body sets `white-space`/`word-break`
 *  once at construction). */
export function styleHost(hostEl: unknown, prop: string, value: string): void {
  wrapUnknown(hostEl).style(prop, value);
}

/** Remove every child of an opaque `.hostEl()` handout — the module-level
 *  counterpart to `El.clearChildren` (Mail's preview body clearing between
 *  messages). */
export function clearHostChildren(hostEl: unknown): void {
  wrapUnknown(hostEl).clearChildren();
}

/** Set an opaque `.hostEl()` handout's text content — the module-level
 *  counterpart to `El.text` (Mail's preview body falling back to plain
 *  text when a message has no registered custom-kind renderer). */
export function setHostText(hostEl: unknown, text: string): void {
  wrapUnknown(hostEl).text(text);
}

/** Watch until an opaque host element is removed from the document (or its
 *  shadow root) entirely, firing `fn` exactly once when it happens — a
 *  MutationObserver-based "was this window closed" watch, for a window
 *  lifecycle that isn't otherwise hooked into `TOPIC_BEFORE_CLOSE` (Filer's
 *  per-window teardown: unfollow/unsubscribe/tree-destroy once its
 *  `.tk-window` leaves the document). Owns the observer; the returned
 *  disposer stops it early without firing. */
export function onHostDisconnected(hostEl: unknown, fn: () => void): Dispose {
  const el = wrapUnknown(hostEl);
  const obs = new MutationObserver(() => {
    if (!el.isConnected()) {
      fn();
      obs.disconnect();
    }
  });
  obs.observe(document.body, { childList: true, subtree: true });
  return () => obs.disconnect();
}

/** Register a DevTools-only global hook (`window.<name> = fn`) — for the
 *  handful of `__x`/`xHost` escape hatches documented in `js/types/globals.d.ts`
 *  (called only from the browser console, never by typed code). The one
 *  legitimate `window.<key> =` write a DOM-free program needs; lives here so
 *  the call site never names `window` itself. `name` must already be declared
 *  on the ambient `Window` interface. */
export function setDevHook<K extends keyof Window>(name: K, fn: Window[K]): void {
  (window as Window)[name] = fn;
}
