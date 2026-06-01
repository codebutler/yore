// Shared widget types for the pc-ui port surface.
//
// HOST-SIDE, but DOM-BANNED at the VALUE level (this file lives under
// js/lib/pc-ui/**, which the lint scopes). Everything here is TYPE-ONLY:
// `Node`, `DOMRect`, `MouseEvent`, etc. are type references that erase at
// transpile and never reach the sandboxed runtime, so they are permitted by
// the DOM-ban lint (which flags VALUE references only). This module emits no
// runtime code — it is pure types, imported with `import type`.
//
// The widget-tree contract is the Phase-0 inert-spec model: a primitive returns
// `ElementSpec` ({ _pcui: "el", tag, style, class, on, children }) — plain DATA,
// never a DOM node. The host renderer's realize() is the sole DOM-creation seam.

// ── Style ──────────────────────────────────────────────────────────────────
// An emotion-style object. Values may be static (`"8px"`, `12`) or render-time
// thunks (`() => value`). The host renderer's resolveStyle() (renderer.ts)
// EVALUATES each thunk at the realize() seam and passes the resulting plain
// object to emotion — necessary because emotion's css(obj) silently DROPS a
// function value (it only invokes function interpolations on the `styled` props
// path). This is a render-time SNAPSHOT, not a live reactive binding: the thunk
// re-runs on the next realize pass, not automatically when its reads change.
// Nested selectors (`"&:hover"`, `"& .child"`, `"@media …"`) carry nested
// StyleObjects (resolveStyle recurses into them).
export type StyleValue = string | number | undefined | StyleObject | (() => string | number | undefined);
export interface StyleObject {
  [key: string]: StyleValue;
}

// ── The inert widget tree ────────────────────────────────────────────────────
// What every primitive/widget returns. `_pcui: "el"` tags it as an element spec
// so the host renderer can distinguish it from leaf children (strings/numbers)
// and reactive thunks. Children are carried on the spec (via props.children in
// the automatic JSX runtime), never as positional rest args.
export interface ElementSpec {
  _pcui: "el";
  tag: string;
  style?: StyleObject;
  class?: string;
  // INERT native HTML attributes/properties ONLY (value, placeholder, disabled,
  // type, name, src, …) — plain data that becomes setAttribute/property writes.
  // The renderer's setup applies these; primitives never touch the DOM. Host-
  // realm callbacks (Canvas draw, FileInput pick) and non-attr structured data
  // (NativeSelect options) do NOT live here — they're a SEPARATE typed `host`
  // channel below — so the inert-attr channel can't smuggle an executable
  // callback past the realize() seam (Phase 1 code-review HIGH).
  attrs?: Record<string, unknown>;
  // Host-realm spec extras the DOM impl consumes DIRECTLY (never setAttribute'd).
  // This is a deliberately NARROW, TYPED channel — distinct from `attrs` — so the
  // few primitives that need more than DOM attrs (a draw callback, a pick
  // callback, structured option data) declare exactly what they carry, instead
  // of stuffing it into the untyped attr bag where it's indistinguishable from a
  // real DOM attribute. The impl reads only these named keys.
  host?: HostSpecProps;
  // Projected event handlers, keyed by the projected event name (e.g. "click",
  // "pointerdown", "dragstart"). The host impl wires native listeners and calls
  // these with synthesized event objects — apps never see the live DOM event.
  on?: Record<string, EventHandler>;
  // controllerRef receives the BoxController once the element is realized.
  controllerRef?: (c: BoxController) => void;
  children?: WidgetTree;
}

// The typed host-realm channel on ElementSpec (see `host` above). Each field is
// consumed by the DOM impl (primitives-impl.ts) and NEVER written to the DOM as
// an attribute:
//   - draw    — Canvas's host-realm draw(ctx) callback (gets a sanitized 2D
//               drawing facade, not the live context).
//   - onPick  — FileInput's host-realm pick callback (gets the projected File[]).
//   - options — NativeSelect's structured option data (built into <option>s).
//   - tooltip — Tooltip widget's hover/focus text. The DOM impl wires it via the
//               system tooltip manager's per-element API (tooltip(el, text)),
//               which attaches listeners DIRECTLY to the realized element — the
//               only path that works inside the app's per-window shadow root
//               (the global `data-tooltip` scraper can't see through it, because
//               pointerover retargets to the shadow host). NOT a DOM attribute.
export interface HostSpecProps {
  draw?: (ctx: unknown) => void;
  onPick?: (files: File[]) => void;
  options?: NativeSelectOption[];
  tooltip?: TooltipSpecProps;
}

// One Tooltip widget's host-realm data (see HostSpecProps.tooltip). The DOM impl
// feeds `text` to the system tooltip manager. `placement` is a forward-looking
// hint; the current manager auto-positions (above, flipping below near the top
// edge) and does not yet honor it.
export interface TooltipSpecProps {
  text: string;
  placement?: "top" | "bottom" | "left" | "right";
}

// One <select> option's data. Lives here (not in primitives.ts) because the
// ElementSpec.host channel references it.
export interface NativeSelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

// A widget tree is anything realize() accepts: an element spec, a leaf
// (string/number/boolean/null), a reactive thunk, or an array of those.
export type WidgetTree =
  | ElementSpec
  | string
  | number
  | boolean
  | null
  | undefined
  | (() => WidgetTree)
  | WidgetTree[];

// A widget builder: a function from props (+ optional children carried on
// props.children) to an inert tree.
export type Widget<P = Record<string, unknown>> = (props?: P) => ElementSpec;

// ── Events ────────────────────────────────────────────────────────────────
// Handlers receive PROJECTIONS — typed event objects the system synthesizes
// from the underlying browser event, never the live DOM event (no `target`
// element refs that would leak the host realm). Typed here as the DOM event
// shapes (type-only) for editor ergonomics; the host impl decides projection.
export type EventHandler = (...args: unknown[]) => void;

export interface PointerHandlers {
  onClick?: (e: MouseEvent) => void;
  onDoubleClick?: (e: MouseEvent) => void;
  onContextMenu?: (e: MouseEvent) => void;
  onPointerDown?: (e: PointerEvent) => void;
  onPointerMove?: (e: PointerEvent) => void;
  onPointerUp?: (e: PointerEvent) => void;
  onPointerCancel?: (e: PointerEvent) => void;
  onPointerEnter?: (e: PointerEvent) => void;
  onPointerLeave?: (e: PointerEvent) => void;
  onLostPointerCapture?: (e: PointerEvent) => void;
  onWheel?: (e: WheelEvent) => void;
}

export interface DragHandlers {
  // onDragStart is SYNCHRONOUS-ONLY — effectAllowed/dropEffect must be written
  // through inside the handler, during the native dragstart dispatch (an async
  // handler's body runs after the microtask drain, too late to affect the drag).
  // A `() => void` return type can't enforce this (TS lets an `async` arrow
  // satisfy a void-returning callback slot), so the DOM-ban lint
  // (scripts/lint-dom-ban.mjs) is the real gate: it rejects an `async`
  // onDragStart at the AST level — type comment documents intent, lint enforces.
  onDragStart?: (payload: DragPayload, point: { x: number; y: number }) => void;
  onDragOver?: (payload: DragPayload, point: { x: number; y: number }) => void;
  onDrop?: (payload: DragPayload, point: { x: number; y: number }) => void;
}

export interface KeyHandlers {
  onKeyDown?: (e: KeyboardEvent) => void;
  onKeyUp?: (e: KeyboardEvent) => void;
}

export interface FocusHandlers {
  onFocus?: (e: FocusEvent) => void;
  onBlur?: (e: FocusEvent) => void;
}

// The full standard event-prop surface a Box (and its layout descendants)
// accept, plus the imperative controllerRef.
export interface StandardEventProps extends PointerHandlers, DragHandlers, KeyHandlers, FocusHandlers {
  controllerRef?: (c: BoxController) => void;
}

// ── Controller ───────────────────────────────────────────────────────────
// The handful of imperative ops apps need on a Box. Returns only structs
// (DOMRect) or void — never a live DOM node, preserving the realm boundary.
export interface BoxController {
  setPointerCapture(pointerId: number): void;
  releasePointerCapture(pointerId: number): void;
  focus(opts?: FocusOptions): void;
  blur(): void;
  scrollIntoView(opts?: ScrollIntoViewOptions): void;
  getBoundingClientRect(): DOMRect;
}

// A Canvas's controller adds redraw() — re-invokes the `draw` callback against
// the (freshly cleared-or-not, app's choice) 2D surface. The animation seam:
// the `draw` callback runs once at mount, and a frame/interval loop (pc-os/time)
// calls redraw() each tick to animate. (The DOM backend's 2D fallback; the Skia
// surface keeps the same controller shape.)
export interface CanvasController extends BoxController {
  redraw(): void;
}

// ── DragPayload ─────────────────────────────────────────────────────────
// The sanitized projection of the native DataTransfer for drag events. Apps
// never touch the live DataTransfer (it carries foreign-realm refs).
export type EffectAllowed =
  | "none"
  | "copy"
  | "move"
  | "link"
  | "copyMove"
  | "copyLink"
  | "linkMove"
  | "all";
export type DropEffect = "none" | "copy" | "move" | "link";

export interface DragPayload {
  // STRING data only. The native DataTransfer's synchronous get/setData is
  // string-keyed-by-MIME; Blob/File transfer rides the async items API on drop,
  // which this synchronous projection does not expose (Phase 1 — a `files`
  // accessor is a later addition, wired when an app needs file drag-in). Keeping
  // setData/getData string-only makes the type match the impl: getData can only
  // ever return a string the source set, never a Blob.
  setData(mime: string, data: string): void;
  getData(mime: string): string | null;
  hasType(mime: string): boolean;
  readonly types: string[];
  effectAllowed?: EffectAllowed;
  dropEffect?: DropEffect;
  // NOTE: a `consumed` round-trip flag (drop target marks accepted → source's
  // onDragEnd reads it) is intentionally NOT here in Phase 1. onDragEnd is not
  // yet a wired handler, and each event projects a FRESH DragPayload over its
  // own DataTransfer, so a flag set on the drop projection could never reach a
  // dragend projection. Re-introduce it together with onDragEnd + a payload
  // that persists across the source's drag lifecycle.
}
