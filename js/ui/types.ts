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
  // The element KIND — an agnostic element-type token the platform's renderer maps
  // to a native node (the DOM target's private map runs createElement(kind), e.g.
  // "div"/"span"/"table"; "canvas"/"window"/"table" get dedicated realizers). The
  // agnostic layer (js/ui, js/runtime, js/shared) never interprets it; only the
  // platform owns the kind→native mapping. Renamed from `tag` so the inert spec
  // carries no DOM-API name.
  kind: string;
  // List-reconcile identity (the JSX `key`). When a reactive child resolves to
  // an ARRAY of specs carrying keys, the renderer reuses the realized DOM node
  // for a given key across re-renders (stable identity → minimal moves) instead
  // of rebuilding the list — the basis for list enter/leave transitions and for
  // a list item surviving a drag-reorder. MUST be a stable machine id (an inode,
  // an instanceKey, a slug), NEVER a display string. Unkeyed array children
  // re-realize wholesale each pass.
  key?: string;
  style?: StyleObject;
  class?: string;
  // INERT native HTML attributes/properties ONLY (value, placeholder, disabled,
  // type, name, src, …) — plain data that becomes setAttribute/property writes.
  // The renderer's setup applies these; primitives never touch the DOM. Host-
  // realm callbacks (Canvas draw, FileInput pick) and non-attr structured data
  // (NativeSelect options) do NOT live here — they're a SEPARATE typed `host`
  // channel below — so the inert-attr channel can't smuggle an executable
  // callback past the realize() seam.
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
  // controllerRef receives the BoxHandle once the element is realized.
  controllerRef?: (c: BoxHandle) => void;
  children?: WidgetTree;
}

// The typed host-realm channel on ElementSpec (see `host` above). Each field is
// consumed by the DOM impl (primitives-impl.ts) and NEVER written to the DOM as
// an attribute:
//   - draw    — Canvas's host-realm draw(surface) callback (gets a sanitized 2D
//               DrawSurface, not the live context). The DOM impl re-runs it
//               inside a render-effect, so signal reads inside draw subscribe it.
//   - onPick  — FileInput's host-realm pick callback (gets the projected File[]).
//   - options — NativeSelect's structured option data (built into <option>s).
//   - tooltip — Tooltip widget's hover/focus text. The DOM impl wires it via the
//               system tooltip manager's per-element API (tooltip(el, text)),
//               which attaches listeners DIRECTLY to the realized element — the
//               only path that works inside the app's per-window shadow root
//               (the global `data-tooltip` scraper can't see through it, because
//               pointerover retargets to the shadow host). NOT a DOM attribute.
export interface HostSpecProps {
  draw?: (s: DrawSurface) => void;
  onPick?: (files: File[]) => void;
  options?: NativeSelectOption[];
  tooltip?: TooltipSpecProps;
  //   - canvasRef — Canvas's imperative paint controller (kind:"canvas"). Like
  //     `draw` it's a host-realm callback on the typed channel, not a DOM attr;
  //     the impl hands it a {@link CanvasController} once the <canvas> is realized.
  canvasRef?: (c: CanvasController) => void;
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

/**
 * The canonical PROJECTED pointer/mouse/keyboard/wheel event — the safe
 * cross-realm snapshot apps actually receive from a generic event handler. Only
 * scalar fields + the two documented imperatives; NO `target`/`currentTarget`/
 * `view` (those carry host DOM refs). The renderer's event-wiring seam produces
 * this from the live host event at the one place that sees it; the DOM projector
 * lives in js/platform/dom/projection/event.ts.
 */
export interface SynthEvent {
  type: string;
  clientX: number;
  clientY: number;
  button: number;
  buttons: number;
  pointerId: number;
  pointerType: string;
  deltaX: number;
  deltaY: number;
  key: string;
  code: string;
  shiftKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  repeat: boolean;
  preventDefault(): void;
  stopPropagation(): void;
}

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
  /** Fires on the drag SOURCE after a drop or cancellation. Use to clear drag-in-flight state (e.g. data-dragging). */
  onDragEnd?: () => void;
  onDragOver?: (payload: DragPayload, point: { x: number; y: number }) => void;
  /** Fires when the pointer leaves this element during a drag (use to clear drop-indicator state). */
  onDragLeave?: () => void;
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
  controllerRef?: (c: BoxHandle) => void;
}

// ── Controller ───────────────────────────────────────────────────────────
// The handful of imperative ops apps need on a Box. Returns only structs
// (DOMRect) or void — never a live DOM node, preserving the realm boundary.
export interface BoxHandle {
  setPointerCapture(pointerId: number): void;
  releasePointerCapture(pointerId: number): void;
  focus(opts?: FocusOptions): void;
  blur(): void;
  /** Select all text in a text input/textarea (no-op otherwise). Safe: acts on
   *  the element's own selection and returns void — used to select-all when an
   *  inline-rename input opens (matches v1 startInlineRename's input.select()). */
  select(): void;
  scrollIntoView(opts?: ScrollIntoViewOptions): void;
  getBoundingClientRect(): DOMRect;
  /** Set a CSS inline style property by name. Safe: applies only CSS string values, never DOM nodes. */
  setStyle(property: string, value: string): void;
  /**
   * Set or remove a DOM attribute by name. Passing `null` or `undefined`
   * removes the attribute. Safe: name and value are plain strings, never DOM
   * nodes — this is the data-* setter the desktop icon selection state uses to
   * keep `[data-selected]` in sync with the reactive selection signal.
   */
  setAttribute(name: string, value: string | null | undefined): void;
  /**
   * Read a DOM attribute by name (or null). Safe: returns a plain string —
   * the menu keyboard-nav reads `data-state`/`data-current`/`data-nav-orig-state`
   * to derive the initial highlight + restore the pre-nav state.
   */
  getAttribute(name: string): string | null;
  /**
   * True if `node` is this box or a descendant. Safe: accepts a host node for a
   * host-realm containment test (the popup registry's click-outside check) and
   * returns a boolean — the node is never stored or exposed back out.
   */
  contains(node: Node): boolean;
  /**
   * True if this box is still attached to the live document. Safe: a boolean.
   * A flyout's mount guards on its parent panel surviving an async items resolve.
   */
  isConnected(): boolean;
}

/**
 * The imperative paint surface a Canvas primitive yields through `canvasRef`
 * (kind:"canvas") — extends {@link BoxHandle} for a PERSISTENT bitmap that
 * accumulates strokes drawn on `pointermove` (the model v1 Paint/Slide need, vs
 * the reactive `draw` callback). The host owns the `<canvas>` + 2D context and
 * all ImageData; the controller crosses only NUMBERS / COLOUR STRINGS / a
 * data-URL string back into the compartment — the big ImageData buffers (flood
 * fill, undo snapshots) NEVER cross the realm boundary. Undo snapshots are
 * host-held and referenced by an opaque numeric id.
 */
export interface CanvasController extends BoxHandle {
  /** Current backing-store dimensions in device pixels. */
  size(): { w: number; h: number };
  /** Resize the bitmap (content beyond the new dims is cropped; clears snapshots). */
  resize(w: number, h: number): void;
  /** Bresenham square-stamp stroke (the crisp pixel-art line). */
  stampLine(x0: number, y0: number, x1: number, y1: number, color: string, size: number): void;
  /** Stroke the rectangle outline through four stampLines. */
  strokeRect(x0: number, y0: number, x1: number, y1: number, color: string, size: number): void;
  /** Stroke the ellipse bounded by the two corners (parametric square-stamp sweep). */
  strokeEllipse(x0: number, y0: number, x1: number, y1: number, color: string, size: number): void;
  /** 4-connected flood fill from (x,y) to the hex colour — reads/writes ImageData HOST-side. */
  floodFill(x: number, y: number, color: string): void;
  /** Read the pixel at (x,y) as a #rrggbb hex string (the colour picker). */
  pickColorAt(x: number, y: number): string;
  /** Clear the whole bitmap (to `color`, or transparent when omitted). */
  clear(color?: string): void;
  /** Snapshot the bitmap host-side; returns an opaque id for restore/release. */
  snapshot(): number;
  /** Restore a host-held snapshot by id (no-op if the id was released/unknown). */
  restore(id: number): void;
  /** Release a host-held snapshot (the undo ring drops the oldest as it overflows). */
  releaseSnapshot(id: number): void;
  /** Export the bitmap as a data URL (PNG by default) — an inert string for VFS save. */
  toDataURL(type?: string, quality?: number): string;
  /** Load an image from a URL/data-URL and draw it (host decodes — no host Image crosses). */
  drawImageURL(url: string, x: number, y: number, w?: number, h?: number): Promise<void>;
}

/**
 * The frozen, sanitized 2D drawing surface a Canvas `draw` callback receives.
 *
 * This is the EXACT op set `makeDrawSurface` (pc-ui-dom/primitives-impl.ts)
 * exposes off a host `CanvasRenderingContext2D` — and the SAME surface the
 * pc-os/canvas facade hands wallpaper/saver draw callbacks. It carries NO
 * `.canvas` property, so a draw callback cannot walk
 * `ctx.canvas.ownerDocument.defaultView` to reach the host realm.
 *
 * Methods/structs that would return a live host object (gradients, image data,
 * text metrics) are typed `unknown` here: the surface forwards the real return
 * value (it isn't a DOM node, but it is a foreign-realm object), so apps treat
 * it as opaque and pass it back into `fillStyle`/`putImageData`/etc.
 */
export interface DrawSurface {
  // ── State / transform ─────────────────────────────────────────────────────
  save(): void;
  restore(): void;
  scale(x: number, y: number): void;
  rotate(angle: number): void;
  translate(x: number, y: number): void;
  transform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  resetTransform(): void;

  // ── Rects ─────────────────────────────────────────────────────────────────
  clearRect(x: number, y: number, w: number, h: number): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  strokeRect(x: number, y: number, w: number, h: number): void;

  // ── Paths ─────────────────────────────────────────────────────────────────
  beginPath(): void;
  closePath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number): void;
  quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void;
  arc(x: number, y: number, r: number, a0: number, a1: number, counterclockwise?: boolean): void;
  arcTo(x1: number, y1: number, x2: number, y2: number, r: number): void;
  ellipse(x: number, y: number, rx: number, ry: number, rotation: number, a0: number, a1: number, counterclockwise?: boolean): void;
  rect(x: number, y: number, w: number, h: number): void;
  roundRect(x: number, y: number, w: number, h: number, radii?: number | number[]): void;

  // ── Path painting ─────────────────────────────────────────────────────────
  fill(): void;
  stroke(): void;
  clip(): void;
  isPointInPath(x: number, y: number): boolean;
  isPointInStroke(x: number, y: number): boolean;

  // ── Text ──────────────────────────────────────────────────────────────────
  fillText(text: string, x: number, y: number, maxWidth?: number): void;
  strokeText(text: string, x: number, y: number, maxWidth?: number): void;
  // Returns a host TextMetrics — opaque to apps (read `.width` etc. off it).
  measureText(text: string): unknown;

  // ── Gradients (return opaque host objects, assigned to fill/strokeStyle) ────
  createLinearGradient(x0: number, y0: number, x1: number, y1: number): unknown;
  createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number): unknown;
  createConicGradient(startAngle: number, x: number, y: number): unknown;

  // ── Image data (opaque host ImageData) ─────────────────────────────────────
  getImageData(sx: number, sy: number, sw: number, sh: number): unknown;
  putImageData(imageData: unknown, dx: number, dy: number): void;
  createImageData(sw: number, sh: number): unknown;

  // ── Line dash ───────────────────────────────────────────────────────────────
  setLineDash(segments: number[]): void;
  getLineDash(): number[];

  // ── Properties ───────────────────────────────────────────────────────────────
  // fill/strokeStyle accept a color string OR an opaque gradient/pattern.
  fillStyle: string | unknown;
  strokeStyle: string | unknown;
  lineWidth: number;
  lineCap: string;
  lineJoin: string;
  miterLimit: number;
  lineDashOffset: number;
  font: string;
  textAlign: string;
  textBaseline: string;
  direction: string;
  globalAlpha: number;
  globalCompositeOperation: string;
  shadowBlur: number;
  shadowColor: string;
  shadowOffsetX: number;
  shadowOffsetY: number;
  imageSmoothingEnabled: boolean;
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

/** An OS file in a drop, projected to inert metadata only — never the live File. */
export interface DroppedFileInfo {
  readonly name: string;
  readonly type: string;
  readonly size: number;
}

export interface DragPayload {
  // STRING data only for setData/getData — the native DataTransfer's synchronous
  // API is string-keyed-by-MIME. Files dropped from the OS ride `files` +
  // `importFilesTo` below, NOT getData (getData can only return a string the
  // source set, never a Blob).
  setData(mime: string, data: string): void;
  getData(mime: string): string | null;
  hasType(mime: string): boolean;
  readonly types: string[];
  effectAllowed?: EffectAllowed;
  dropEffect?: DropEffect;
  /**
   * Inert metadata for OS files in this drop (empty when none). The live `File`
   * objects are held HOST-side — their prototype chain reaches the host realm,
   * so they must NOT cross into a compartment. Read `files.length` to decide
   * whether to accept an external file drop.
   */
  readonly files: readonly DroppedFileInfo[];
  /**
   * Import the dropped OS files into `destFolder`, returning the created VFS
   * paths. Runs the classification + write HOST-side (the captured File objects
   * never enter the compartment); only the resulting path strings come back.
   * Present only when `files.length > 0`. Call it from within onDrop.
   */
  importFilesTo?(destFolder: string): Promise<string[]>;
}
