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
// An emotion-style object. Values may be static (`"8px"`, `12`) or reactive
// thunks (`() => value`) that the host renderer resolves at render time. Nested
// selectors (`"&:hover"`, `"& .child"`, `"@media …"`) carry nested StyleObjects.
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
  // Native HTML attributes/properties passed straight through to the realized
  // element (value, placeholder, disabled, type, name, …). The renderer's
  // setup applies these; primitives never touch the DOM.
  attrs?: Record<string, unknown>;
  // Projected event handlers, keyed by the projected event name (e.g. "click",
  // "pointerdown", "dragstart"). The host impl wires native listeners and calls
  // these with synthesized event objects — apps never see the live DOM event.
  on?: Record<string, EventHandler>;
  // controllerRef receives the BoxController once the element is realized.
  controllerRef?: (c: BoxController) => void;
  children?: WidgetTree;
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
  // through inside the handler; the lint rejects an `async` onDragStart.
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
  setData(mime: string, data: string | Blob): void;
  getData(mime: string): string | Blob | null;
  hasType(mime: string): boolean;
  readonly types: string[];
  effectAllowed?: EffectAllowed;
  dropEffect?: DropEffect;
  // Set by drop targets; read by the source's onDragEnd to distinguish
  // "accepted" from "dropped on nothing".
  consumed?: boolean;
}
