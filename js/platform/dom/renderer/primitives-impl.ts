// Host-realm (DOM) implementation of the 10 primitives. This file lives under
// js/lib/pc-ui-dom/** — the ONE realm exempt from the DOM ban, where inert
// specs become real elements. The renderer's realize() calls `applyElementSpec`
// after creating the bare element; everything DOM-touching (native attrs,
// listener wiring, event projection, controller, NativeSelect <option>s,
// Canvas 2D draw, FileInput hidden trigger) happens here, never in the
// compartment-shared primitives.ts.
//
// Event projection contract (spec §"Standard event props"): handlers receive a
// SYNTHESIZED event object, never the live DOM event — no `target` element refs
// that would leak the host realm into the app compartment. Form events
// (change/input on Input/Checkbox/Radio/Range/NativeSelect) are projected to
// the *value* (string / boolean / number) the app actually wants.
import type { ElementSpec, BoxController, DrawSurface, DragPayload, DroppedFileInfo, EffectAllowed, DropEffect, TooltipSpecProps, NativeSelectOption } from "/js/ui/types.ts";
import { getMountHook } from "/js/platform/dom/renderer/host-hooks.ts";
import { effect } from "/js/platform/dom/renderer/renderer-instance.ts";
// System tooltip manager (DOM-host realm). The per-element API wires hover/focus
// listeners DIRECTLY on the element so it works inside the app's per-window
// shadow root — where the global `data-tooltip` scraper is blind (pointerover
// retargets to the shadow host). pc-ui-dom is the one DOM-allowed realm, so this
// host import is legitimate here (it would be banned in pc-ui/**).
import { tooltip as wireTooltip } from "/legacy/tooltip.js";

// Host-realm spec extras (Canvas.draw, FileInput.onPick, NativeSelect.options)
// now ride a SEPARATE typed channel — `spec.host` (HostSpecProps in types.ts) —
// NOT the `attrs` bag. So the attr-apply pass no longer needs to filter them
// out: `attrs` is, by type, inert DOM attributes only, and the impl reads the
// host extras directly off `spec.host` — separating the inert DOM-attr channel
// from the host-callback channel. The host-element `_mount` hook lives in the
// unforgeable host-hooks WeakMap (host-hooks.ts), so an app can't forge/inject it.
//
// Attrs that must be set as DOM PROPERTIES (not setAttribute) to behave.
const PROPERTY_ATTRS = new Set(["value", "checked", "readOnly", "disabled", "autofocus", "multiple"]);

// ── Synthesized event shape ───────────────────────────────────────────────
// The safe cross-realm snapshot: only scalar fields, no DOM refs. Apps receive
// this object from all projected event handlers.
interface SynthEvent {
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

// ── Event projection ─────────────────────────────────────────────────────────
// A sanitized snapshot of a pointer/mouse/keyboard event — the safe subset apps
// read. NO `target`/`currentTarget`/`view` (those carry host DOM refs). Methods
// proxy through to the live event for the documented imperatives.
export function projectEvent(e: Event): SynthEvent {
  // Use instanceof narrowing so TypeScript resolves the subtype properties
  // without casts. The event is one of several subtypes (MouseEvent,
  // PointerEvent, WheelEvent, KeyboardEvent) or a plain Event; each branch
  // contributes the fields it owns; the rest default to zero / empty / false.
  //
  // Note: PointerEvent extends MouseEvent (so instanceof MouseEvent is true for
  // pointer events too). KeyboardEvent and WheelEvent each stand alone.
  let clientX = 0, clientY = 0, button = 0, buttons = 0;
  let pointerId = 0, pointerType = "";
  let deltaX = 0, deltaY = 0;
  let key = "", code = "";
  let shiftKey = false, ctrlKey = false, altKey = false, metaKey = false;
  let repeat = false;

  if (e instanceof MouseEvent) {
    clientX = e.clientX; clientY = e.clientY;
    button = e.button; buttons = e.buttons;
    shiftKey = e.shiftKey; ctrlKey = e.ctrlKey;
    altKey = e.altKey; metaKey = e.metaKey;
  }
  if (e instanceof PointerEvent) {
    pointerId = e.pointerId; pointerType = e.pointerType;
  }
  if (e instanceof WheelEvent) {
    deltaX = e.deltaX; deltaY = e.deltaY;
  }
  if (e instanceof KeyboardEvent) {
    key = e.key; code = e.code;
    shiftKey = e.shiftKey; ctrlKey = e.ctrlKey;
    altKey = e.altKey; metaKey = e.metaKey;
    repeat = e.repeat;
  }

  return {
    type: e.type,
    clientX, clientY, button, buttons,
    pointerId, pointerType,
    deltaX, deltaY,
    key, code,
    shiftKey, ctrlKey, altKey, metaKey,
    repeat,
    preventDefault: () => e.preventDefault(),
    stopPropagation: () => e.stopPropagation(),
  };
}

// ── effectAllowed / dropEffect converters ────────────────────────────────────
// The DOM lib types DataTransfer.effectAllowed and .dropEffect as `string`, but
// the HTML spec constrains them to known literal values. Use typed Maps so the
// lookup returns the correctly-typed value directly — no cast at the return site,
// and an out-of-spec UA string surfaces as `undefined` rather than a lie.
const EFFECT_ALLOWED_MAP = new Map<string, EffectAllowed>([
  ["none","none"], ["copy","copy"], ["move","move"], ["link","link"],
  ["copyMove","copyMove"], ["copyLink","copyLink"], ["linkMove","linkMove"],
  ["all","all"],
]);
function toEffectAllowed(v: string): EffectAllowed | undefined {
  return EFFECT_ALLOWED_MAP.get(v);
}

const DROP_EFFECT_MAP = new Map<string, DropEffect>([
  ["none","none"], ["copy","copy"], ["move","move"], ["link","link"],
]);
function toDropEffect(v: string): DropEffect | undefined {
  return DROP_EFFECT_MAP.get(v);
}

// Project the native DataTransfer into the sanitized DragPayload (string/Blob
// data only — never element refs). effectAllowed/dropEffect write through
// synchronously (required for dragstart — see spec §DragStart timing).
// `onAccept` fires when the handler sets a non-"none" dropEffect — the app's
// signal that it accepts the drop, so wireEvent can preventDefault the dragover
// (HTML5 requires that for `drop` to fire on the element).
// Import OS files dropped onto the desktop into a VFS folder, via v1's
// classifier (host realm, browser-only). Lazy-loaded so this module stays
// headless-importable. The File objects stay HOST-side here — only the created
// VFS path strings cross back into the compartment.
async function importDroppedFiles(files: File[], destFolder: string): Promise<string[]> {
  const mod = await import("/legacy/external-drop.js");
  const extracted = files.map((file) => ({ file, handle: null }));
  const paths: string[] = await mod.importDropFilesInto(extracted, destFolder);
  return paths;
}

function projectDragPayload(dt: DataTransfer | null, onAccept?: () => void): DragPayload {
  // Capture the OS File objects SYNCHRONOUSLY — a File reference survives past
  // the event, but the DataTransfer (and its FileList) does not. Held host-side;
  // only inert descriptors + a host-run import cross into compartment code.
  const droppedFiles: File[] = dt && dt.files.length ? Array.from(dt.files) : [];
  return {
    files: droppedFiles.map((f): DroppedFileInfo => ({ name: f.name, type: f.type, size: f.size })),
    importFilesTo: droppedFiles.length
      ? (destFolder: string): Promise<string[]> => importDroppedFiles(droppedFiles, destFolder)
      : undefined,
    // String data only — matches DragPayload's type. The native getData is
    // string-by-MIME, so a Blob written via items.add() could never be read back
    // through getData; Blob/File transfer waits for a future async `files`
    // accessor on the projection (see types.ts DragPayload note).
    setData(mime: string, data: string): void {
      dt?.setData(mime, data);
    },
    getData(mime: string): string | null {
      return dt ? dt.getData(mime) : null;
    },
    hasType(mime: string): boolean {
      return dt ? Array.from(dt.types).includes(mime) : false;
    },
    get types(): string[] {
      return dt ? Array.from(dt.types) : [];
    },
    get effectAllowed(): EffectAllowed | undefined {
      return dt ? toEffectAllowed(dt.effectAllowed) : undefined;
    },
    set effectAllowed(v: EffectAllowed | undefined) {
      if (dt && v) dt.effectAllowed = v;
    },
    get dropEffect(): DropEffect | undefined {
      return dt ? toDropEffect(dt.dropEffect) : undefined;
    },
    set dropEffect(v: DropEffect | undefined) {
      if (dt && v) {
        dt.dropEffect = v;
        if (v !== "none") onAccept?.();
      }
    },
  };
}

const FORM_VALUE_EVENTS = new Set(["change", "input"]);

// Invoke an app's projected event handler with the throw CONTAINED. App
// handlers run synchronously inside the native event dispatch, OUTSIDE any
// Solid owner — the renderer's ErrorBoundary catches render/reactive-computation
// throws, NOT an exception thrown from inside an addEventListener callback. An
// unguarded throw here would surface as a GLOBAL uncaught error
// (window.onerror), which is cross-app contamination: one app's bad click
// handler pollutes the shared host realm's error channel and never reaches that
// app's in-window BrokenAppFrame. We can't reactively swap to BrokenAppFrame
// from here (there's no Solid owner / no boundary on the dispatch stack), so the
// minimal, plan-aligned containment is: catch + report at the source
// (console.error), and swallow so the event dispatch completes normally. The
// app's UI stays up; the throw is logged, not propagated.
export function safeInvoke(type: string, handler: (...a: unknown[]) => void, args: unknown[]): void {
  try {
    handler(...args);
  } catch (err) {
    console.error(`[pc-ui] app "${type}" handler threw`, err);
  }
}

// Wire one projected handler to a native listener on `el`.
function wireEvent(el: Element, type: string, handler: (...a: unknown[]) => void): void {
  if (type === "dragstart" || type === "dragover" || type === "drop") {
    el.addEventListener(type, (e: Event) => {
      // Only DragEvents carry dataTransfer; guard so non-drag firings are silently
      // ignored rather than read as undefined (should never happen in practice).
      if (!(e instanceof DragEvent)) return;
      let accepted = false;
      const payload = projectDragPayload(e.dataTransfer, () => { accepted = true; });
      safeInvoke(type, handler, [payload, { x: e.clientX, y: e.clientY }]);
      // HTML5 DnD plumbing: `drop` only fires on an element whose `dragover`
      // called preventDefault, and `drop` itself must preventDefault to suppress
      // the browser's default (file open / navigation). dragstart never
      // preventDefaults (that cancels the drag). The dragover handler signals
      // acceptance by setting a non-"none" dropEffect (→ `accepted`).
      if (type === "drop") e.preventDefault();
      else if (type === "dragover" && accepted) e.preventDefault();
    });
    return;
  }
  if (type === "dragend" || type === "dragleave") {
    // No payload — handler signature is `() => void`.
    el.addEventListener(type, () => safeInvoke(type, handler, []));
    return;
  }
  if (FORM_VALUE_EVENTS.has(type)) {
    el.addEventListener(type, (e: Event) => {
      // currentTarget is the listener's own element — an HTMLInputElement,
      // HTMLSelectElement, or HTMLTextAreaElement for form change/input events.
      // All three carry a readable `.value`; textarea is essential (every text
      // editor's onInput rides this path). Guard so an unexpected non-form
      // firing is ignored rather than misread.
      const t = e.currentTarget;
      if (
        !(t instanceof HTMLInputElement) &&
        !(t instanceof HTMLSelectElement) &&
        !(t instanceof HTMLTextAreaElement)
      )
        return;
      let value: unknown;
      if (t instanceof HTMLInputElement && t.type === "checkbox") value = t.checked;
      else if (t instanceof HTMLInputElement && t.type === "radio") value = t.checked;
      else if (t instanceof HTMLInputElement && t.type === "range") value = Number(t.value);
      else value = t.value;
      safeInvoke(type, handler, [value]);
    });
    return;
  }
  el.addEventListener(type, (e: Event) => safeInvoke(type, handler, [projectEvent(e)]));
}

// ── BoxController ──────────────────────────────────────────────────────────
// Imperative ops over the realized element. Returns only structs (DOMRect) or
// void — never the element itself, preserving the realm boundary.

// CSSStyleDeclaration.setProperty requires kebab-case (e.g. "pointer-events"),
// not camelCase ("pointerEvents"). Convert before forwarding so callers can
// use either form — the same convention emotion and inline style:{} objects use.
function camelToKebab(p: string): string {
  return p.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
}

function makeController(el: HTMLElement): BoxController {
  return {
    setPointerCapture: (id) => el.setPointerCapture(id),
    releasePointerCapture: (id) => el.releasePointerCapture(id),
    focus: (opts) => el.focus(opts),
    blur: () => el.blur(),
    scrollIntoView: (opts) => el.scrollIntoView(opts),
    getBoundingClientRect: () => el.getBoundingClientRect(),
    setStyle: (property, value) => { el.style.setProperty(camelToKebab(property), value); },
    setAttribute: (name, value) => {
      if (value === null || value === undefined) el.removeAttribute(name);
      else el.setAttribute(name, value);
    },
  };
}

// Resolve the `scrollbar` Box variant to inline style on the element.
function applyScrollbar(el: HTMLElement, variant: string): void {
  if (variant === "none") {
    el.style.scrollbarWidth = "none";
    // msOverflowStyle is a non-standard IE/Edge vendor property absent from
    // TypeScript's CSSStyleDeclaration. Object.assign sets it dynamically
    // without requiring a cast on the typed `style` object.
    Object.assign(el.style, { msOverflowStyle: "none" });
    el.dataset.scrollbar = "none";
  } else if (variant === "slim") {
    el.style.scrollbarWidth = "thin";
    el.dataset.scrollbar = "slim";
  } else {
    el.dataset.scrollbar = "default";
  }
}

// Build <option> children for a NativeSelect from its typed option data.
// Receives NativeSelectOption[] directly from the host channel (spec.host.options
// is typed NativeSelectOption[] in HostSpecProps), so no runtime coercion needed.
function applyOptions(sel: HTMLSelectElement, options: NativeSelectOption[], value: unknown): void {
  sel.replaceChildren();
  for (const o of options) {
    const opt = document.createElement("option");
    opt.value = o.value;
    opt.textContent = o.label;
    if (o.disabled) opt.disabled = true;
    sel.appendChild(opt);
  }
  if (typeof value === "string") sel.value = value;
}

// Safe 2D drawing methods + props forwarded to app `draw` callbacks (the
// DrawSurface op set). The raw CanvasRenderingContext2D is NEVER handed over:
// `ctx.canvas` is the live host <canvas> and `.ownerDocument.defaultView` is
// the host realm — a full sandbox escape. Instead `draw` gets a frozen
// DrawSurface exposing only the drawing API, with no `.canvas` and no path to a
// DOM node — mirroring projectEvent / projectDragPayload. (The DOM backend uses
// a 2D context; the Skia surface keeps the same DrawSurface shape.)
const CANVAS_METHODS = [
  "save", "restore", "scale", "rotate", "translate", "transform", "setTransform", "resetTransform",
  "clearRect", "fillRect", "strokeRect", "beginPath", "closePath", "moveTo", "lineTo",
  "bezierCurveTo", "quadraticCurveTo", "arc", "arcTo", "ellipse", "rect", "roundRect",
  "fill", "stroke", "clip", "isPointInPath", "isPointInStroke",
  "fillText", "strokeText", "measureText",
  "createLinearGradient", "createRadialGradient", "createConicGradient",
  "getImageData", "putImageData", "createImageData", "setLineDash", "getLineDash",
] as const;
const CANVAS_PROPS = [
  "fillStyle", "strokeStyle", "lineWidth", "lineCap", "lineJoin", "miterLimit", "lineDashOffset",
  "font", "textAlign", "textBaseline", "direction", "globalAlpha", "globalCompositeOperation",
  "shadowBlur", "shadowColor", "shadowOffsetX", "shadowOffsetY", "imageSmoothingEnabled",
] as const;

/**
 * Build a frozen {@link DrawSurface} from a host `CanvasRenderingContext2D`.
 *
 * The returned object exposes only the safe subset of 2D drawing methods and
 * properties (CANVAS_METHODS + CANVAS_PROPS). It carries NO `.canvas` property,
 * so a draw callback cannot walk `ctx.canvas.ownerDocument.defaultView` to reach
 * the host realm. Used by both the windowed Canvas primitive (here) and the
 * pc-os/canvas wallpaper/saver facade (`buildCanvasFacade` in pc-os/canvas.ts)
 * so the same sanitization path covers every app kind.
 */
export function makeDrawSurface(ctx: CanvasRenderingContext2D): DrawSurface {
  const surface: Record<string, unknown> = {};
  for (const m of CANVAS_METHODS) {
    // Reflect.get retrieves the method by name without requiring an index
    // signature on CanvasRenderingContext2D. The value is callable (checked
    // below) and is bound to `ctx` via Reflect.apply so `this` is correct.
    const fn: unknown = Reflect.get(ctx, m);
    if (typeof fn === "function") {
      // typeof narrows fn to Function; Reflect.apply accepts Function as its
      // first argument, so no cast is needed here.
      surface[m] = (...args: unknown[]) => Reflect.apply(fn, ctx, args);
    }
  }
  for (const p of CANVAS_PROPS) {
    Object.defineProperty(surface, p, {
      enumerable: true,
      get: () => Reflect.get(ctx, p),
      set: (v: unknown) => { Reflect.set(ctx, p, v); },
    });
  }
  // The runtime object carries exactly the DrawSurface op set (CANVAS_METHODS +
  // CANVAS_PROPS); the structural Record<string, unknown> build is opaque to TS,
  // so assert the concrete surface type (via unknown) at the one construction site.
  // oxlint-disable-next-line typescript/consistent-type-assertions
  return Object.freeze(surface) as unknown as DrawSurface;
}

// Wire a Canvas's host-realm `draw` callback REACTIVELY: run it inside a Solid
// render-effect so any signal the callback reads subscribes it, and a later
// signal change re-runs draw against a fresh frozen surface (the animation +
// state-repaint seam — an app drives a frame/time/state signal the draw reads).
// The effect is owned by the surrounding render owner (realize runs under the
// app's mount root), so it is disposed when the window tears down.
function applyCanvasDraw(canvas: HTMLCanvasElement, draw: (s: DrawSurface) => void): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const surface = makeDrawSurface(ctx);
  effect(() => draw(surface));
}

// Wire a FileInput: hide it, project the file list on change, and expose a
// programmatic trigger via controllerRef (so a visible Button can open it).
function applyFileInput(input: HTMLInputElement, onPick: (files: File[]) => void): void {
  input.style.display = "none";
  input.addEventListener("change", () => {
    onPick(Array.from(input.files ?? []));
  });
}

// Wire the Tooltip widget's host-channel data to the system tooltip manager.
// The per-element API (tooltip(el, text)) attaches pointer/focus listeners and a
// body-mounted floater directly to `el` — the cross-shadow-boundary path. The
// `placement` hint is carried on the spec but not yet honored by the manager
// (it auto-positions); forwarded for when the manager gains placement support.
// Accepts HTMLElement: tooltips are always wired to interactive host elements,
// never to bare SVGElement or other non-HTML element types.
function applyTooltip(el: HTMLElement, tip: TooltipSpecProps): void {
  if (tip && typeof tip.text === "string") wireTooltip(el, tip.text);
}

// Apply a single attr to the element (property vs setAttribute), with the
// camelCase→DOM-name fixups native elements need. Accepts HTMLElement because
// document.createElement always returns HTMLElement (or HTMLUnknownElement, a
// subtype) — SVGElement and non-HTML elements are never created by the renderer.
function applyAttr(el: HTMLElement, name: string, value: unknown): void {
  // Refuse inline event-handler attributes (onclick/onerror/onload/...). Real
  // event wiring goes through the projected `on` map, never DOM attributes — so
  // a forged app spec cannot inject an executable handler via attrs.
  if (/^on/i.test(name)) return;
  if (name === "scrollbar") {
    applyScrollbar(el, String(value));
    return;
  }
  if (name === "tabIndex") {
    el.tabIndex = Number(value);
    return;
  }
  if (name === "autocomplete" || name === "inputMode") {
    // inputMode → inputmode property; autocomplete is fine as attribute.
    if (name === "inputMode") el.inputMode = String(value);
    else el.setAttribute("autocomplete", String(value));
    return;
  }
  if (PROPERTY_ATTRS.has(name)) {
    // Reflect.set writes a named property on the element without requiring an
    // index signature on HTMLElement. The names in PROPERTY_ATTRS are DOM
    // property names (value, checked, readOnly, disabled, autofocus, multiple)
    // that are defined on specific element subtypes but inherited from the
    // HTMLElement prototype chain — Reflect.set finds them correctly.
    Reflect.set(el, name, value);
    return;
  }
  if (value === false || value == null) {
    el.removeAttribute(name);
    return;
  }
  el.setAttribute(name, String(value));
}

// Entry point: the renderer calls this after `document.createElement(spec.tag)`.
// It applies the inert `attrs`, wires projected events, and consumes the typed
// `spec.host` extras (NativeSelect options, Canvas draw, FileInput pick), then
// hands the controller to controllerRef.
// The element is created by the renderer via document.createElement, so it is
// always an HTMLElement (document.createElement returns HTMLElement for any tag,
// including unknown ones — the only non-HTMLElement creation paths are
// createElementNS for SVG/MathML, which the renderer never uses).
export function applyElementSpec(el: HTMLElement, spec: ElementSpec): void {
  const attrs = spec.attrs ?? {};
  const host = spec.host;

  // NativeSelect: build <option>s from the typed host channel's option data.
  if (spec.tag === "select" && host?.options && el instanceof HTMLSelectElement) {
    applyOptions(el, host.options, attrs.value);
  }

  // `attrs` is inert DOM attributes only — host callbacks/data live on
  // spec.host, so this pass applies every entry without filtering.
  for (const [name, value] of Object.entries(attrs)) {
    if (value === undefined) continue;
    applyAttr(el, name, value);
  }

  if (spec.on) {
    for (const [type, handler] of Object.entries(spec.on)) {
      // spec.on is Record<string, EventHandler>; handler is already typed as
      // EventHandler = (...args: unknown[]) => void — the typeof guard is a
      // defense-in-depth runtime check, not a type narrowing step.
      if (typeof handler === "function") wireEvent(el, type, handler);
    }
  }

  // FileInput: hide + project picks (host-realm callback off spec.host).
  if (spec.tag === "input" && el instanceof HTMLInputElement && typeof host?.onPick === "function") {
    applyFileInput(el, host.onPick);
  }

  // Canvas: wire the reactive 2D draw (host-realm callback off spec.host). The
  // draw runs inside a render-effect, so signals it reads repaint it — there is
  // no imperative redraw handle; animation drives a signal the draw reads.
  if (spec.tag === "canvas" && el instanceof HTMLCanvasElement && typeof host?.draw === "function") {
    applyCanvasDraw(el, host.draw);
  }

  // Tooltip: wire the per-element manager API (host-realm data off spec.host).
  if (host?.tooltip) {
    applyTooltip(el, host.tooltip);
  }

  if (typeof spec.controllerRef === "function") {
    spec.controllerRef(makeController(el));
  }

  // Host-realm element hook (Window widget only). Read ONLY from the
  // unforgeable host-private WeakMap keyed by this spec object — never from
  // app-supplied attrs — so a forged or mutated spec can't trigger host-element
  // wiring. Fires last, on the applied node.
  getMountHook(spec)?.(el);
}
