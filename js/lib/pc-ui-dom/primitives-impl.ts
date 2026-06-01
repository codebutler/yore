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
import type { ElementSpec, BoxController, DragPayload, EffectAllowed, DropEffect, TooltipSpecProps } from "/js/lib/pc-ui/types.ts";
import { getMountHook } from "/js/lib/pc-ui-dom/host-hooks.ts";
// System tooltip manager (DOM-host realm). The per-element API wires hover/focus
// listeners DIRECTLY on the element so it works inside the app's per-window
// shadow root — where the global `data-tooltip` scraper is blind (pointerover
// retargets to the shadow host). pc-ui-dom is the one DOM-allowed realm, so this
// host import is legitimate here (it would be banned in pc-ui/**).
import { tooltip as wireTooltip } from "/js/tooltip.js";

// Host-realm spec extras (Canvas.draw, FileInput.onPick, NativeSelect.options)
// now ride a SEPARATE typed channel — `spec.host` (HostSpecProps in types.ts) —
// NOT the `attrs` bag. So the attr-apply pass no longer needs to filter them
// out: `attrs` is, by type, inert DOM attributes only, and the impl reads the
// host extras directly off `spec.host` (Phase 1 code-review HIGH — separating
// the inert DOM-attr channel from the host-callback channel). The host-element
// `_mount` hook lives even further out, in the unforgeable host-hooks WeakMap
// (host-hooks.ts), so an app can't forge/inject it (code-review CRITICAL #1/#3).
//
// Attrs that must be set as DOM PROPERTIES (not setAttribute) to behave.
const PROPERTY_ATTRS = new Set(["value", "checked", "readOnly", "disabled", "autofocus", "multiple"]);

// ── Event projection ─────────────────────────────────────────────────────
// A sanitized snapshot of a pointer/mouse/keyboard event — the safe subset apps
// read. NO `target`/`currentTarget`/`view` (those carry host DOM refs). Methods
// proxy through to the live event for the documented imperatives.
export function projectEvent(e: Event): Record<string, unknown> {
  const me = e as MouseEvent & PointerEvent & WheelEvent & KeyboardEvent;
  return {
    type: e.type,
    // pointer / mouse
    clientX: me.clientX,
    clientY: me.clientY,
    button: me.button,
    buttons: me.buttons,
    pointerId: me.pointerId,
    pointerType: me.pointerType,
    deltaX: me.deltaX,
    deltaY: me.deltaY,
    // keyboard
    key: me.key,
    code: me.code,
    // modifiers
    shiftKey: me.shiftKey,
    ctrlKey: me.ctrlKey,
    altKey: me.altKey,
    metaKey: me.metaKey,
    repeat: me.repeat,
    preventDefault: () => e.preventDefault(),
    stopPropagation: () => e.stopPropagation(),
  };
}

// Project the native DataTransfer into the sanitized DragPayload (string/Blob
// data only — never element refs). effectAllowed/dropEffect write through
// synchronously (required for dragstart — see spec §DragStart timing).
function projectDragPayload(dt: DataTransfer | null): DragPayload {
  return {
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
      return dt ? (dt.effectAllowed as EffectAllowed) : undefined;
    },
    set effectAllowed(v: EffectAllowed | undefined) {
      if (dt && v) dt.effectAllowed = v;
    },
    get dropEffect(): DropEffect | undefined {
      return dt ? (dt.dropEffect as DropEffect) : undefined;
    },
    set dropEffect(v: DropEffect | undefined) {
      if (dt && v) dt.dropEffect = v;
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
      const de = e as DragEvent;
      const payload = projectDragPayload(de.dataTransfer);
      safeInvoke(type, handler, [payload, { x: de.clientX, y: de.clientY }]);
    });
    return;
  }
  if (FORM_VALUE_EVENTS.has(type)) {
    el.addEventListener(type, (e: Event) => {
      const t = e.currentTarget as HTMLInputElement | HTMLSelectElement;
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
function makeController(el: HTMLElement): BoxController {
  return {
    setPointerCapture: (id) => el.setPointerCapture(id),
    releasePointerCapture: (id) => el.releasePointerCapture(id),
    focus: (opts) => el.focus(opts),
    blur: () => el.blur(),
    scrollIntoView: (opts) => el.scrollIntoView(opts),
    getBoundingClientRect: () => el.getBoundingClientRect(),
  };
}

// Resolve the `scrollbar` Box variant to inline style on the element.
function applyScrollbar(el: HTMLElement, variant: string): void {
  if (variant === "none") {
    el.style.scrollbarWidth = "none";
    (el.style as unknown as Record<string, string>)["msOverflowStyle"] = "none";
    el.dataset.scrollbar = "none";
  } else if (variant === "slim") {
    el.style.scrollbarWidth = "thin";
    el.dataset.scrollbar = "slim";
  } else {
    el.dataset.scrollbar = "default";
  }
}

// Build <option> children for a NativeSelect from its `options` attr.
function applyOptions(sel: HTMLSelectElement, options: unknown, value: unknown): void {
  sel.replaceChildren();
  const list = Array.isArray(options) ? options : [];
  for (const o of list as Array<{ value: string; label: string; disabled?: boolean }>) {
    const opt = document.createElement("option");
    opt.value = o.value;
    opt.textContent = o.label;
    if (o.disabled) opt.disabled = true;
    sel.appendChild(opt);
  }
  if (typeof value === "string") sel.value = value;
}

// Wire a Canvas's host-realm `draw` callback against a 2D context (the DOM
// backend's fallback paint path; the Skia binding lands with the canvas
// backend). Runs after the element sizes itself.
// Safe 2D drawing methods + props forwarded to app `draw` callbacks. The raw
// CanvasRenderingContext2D is NEVER handed over: `ctx.canvas` is the live host
// <canvas> and `ctx.canvas.ownerDocument.defaultView` is the host realm — a
// full sandbox escape (Phase 1 code-review CRITICAL #2). Instead `draw` gets a
// frozen facade exposing only the drawing API, with no `.canvas` and no path to
// a DOM node — mirroring projectEvent / projectDragPayload. (The Phase-1 DOM
// backend is a 2D fallback; the Skia surface replaces this with the canvas spec.)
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

function makeDrawSurface(ctx: CanvasRenderingContext2D): object {
  const surface: Record<string, unknown> = {};
  const raw = ctx as unknown as Record<string, unknown>;
  for (const m of CANVAS_METHODS) {
    const fn = raw[m];
    if (typeof fn === "function") surface[m] = (...args: unknown[]) => (fn as (...a: unknown[]) => unknown).apply(ctx, args);
  }
  for (const p of CANVAS_PROPS) {
    Object.defineProperty(surface, p, {
      enumerable: true,
      get: () => raw[p],
      set: (v) => { raw[p] = v; },
    });
  }
  return Object.freeze(surface);
}

function applyCanvasDraw(canvas: HTMLCanvasElement, draw: (ctx: unknown) => void): void {
  const ctx = canvas.getContext("2d");
  if (ctx) draw(makeDrawSurface(ctx));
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
function applyTooltip(el: Element, tip: TooltipSpecProps): void {
  if (tip && typeof tip.text === "string") wireTooltip(el as HTMLElement, tip.text);
}

// Apply a single attr to the element (property vs setAttribute), with the
// camelCase→DOM-name fixups native elements need.
function applyAttr(el: Element, name: string, value: unknown): void {
  // Refuse inline event-handler attributes (onclick/onerror/onload/...). Real
  // event wiring goes through the projected `on` map, never DOM attributes — so
  // a forged app spec cannot inject an executable handler via attrs (Phase 1
  // code-review CRITICAL #3).
  if (/^on/i.test(name)) return;
  if (name === "scrollbar") {
    applyScrollbar(el as HTMLElement, String(value));
    return;
  }
  if (name === "tabIndex") {
    (el as HTMLElement).tabIndex = Number(value);
    return;
  }
  if (name === "autocomplete" || name === "inputMode") {
    // inputMode → inputmode property; autocomplete is fine as attribute.
    if (name === "inputMode") (el as HTMLElement).inputMode = String(value);
    else el.setAttribute("autocomplete", String(value));
    return;
  }
  if (PROPERTY_ATTRS.has(name)) {
    (el as unknown as Record<string, unknown>)[name] = value;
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
export function applyElementSpec(el: Element, spec: ElementSpec): void {
  const attrs = spec.attrs ?? {};
  const host = spec.host;

  // NativeSelect: build <option>s from the typed host channel's option data.
  if (spec.tag === "select" && host?.options) {
    applyOptions(el as HTMLSelectElement, host.options, attrs.value);
  }

  // `attrs` is inert DOM attributes only — host callbacks/data live on
  // spec.host, so this pass applies every entry without filtering.
  for (const [name, value] of Object.entries(attrs)) {
    if (value === undefined) continue;
    applyAttr(el, name, value);
  }

  if (spec.on) {
    for (const [type, handler] of Object.entries(spec.on)) {
      if (typeof handler === "function") wireEvent(el, type, handler as (...a: unknown[]) => void);
    }
  }

  // FileInput: hide + project picks (host-realm callback off spec.host).
  if (spec.tag === "input" && typeof host?.onPick === "function") {
    applyFileInput(el as HTMLInputElement, host.onPick);
  }

  // Canvas: run the 2D-context draw path (host-realm callback off spec.host).
  const canvasDraw =
    spec.tag === "canvas" && typeof host?.draw === "function" ? (host.draw as (ctx: unknown) => void) : null;
  if (canvasDraw) {
    applyCanvasDraw(el as HTMLCanvasElement, canvasDraw);
  }

  // Tooltip: wire the per-element manager API (host-realm data off spec.host).
  if (host?.tooltip) {
    applyTooltip(el, host.tooltip);
  }

  if (typeof spec.controllerRef === "function") {
    const controller = makeController(el as HTMLElement);
    // A canvas controller adds redraw() — re-invokes the draw callback (the
    // animation seam: a pc-os/time frame/interval loop calls redraw() per tick).
    // The canvas controller carries an extra redraw(); cast to BoxController at
    // the call (CanvasController extends it — a sound widening for the loose
    // ElementSpec.controllerRef slot; the app's typed controllerRef reads redraw).
    const finalController = canvasDraw
      ? { ...controller, redraw: () => applyCanvasDraw(el as HTMLCanvasElement, canvasDraw) }
      : controller;
    spec.controllerRef(finalController as BoxController);
  }

  // Host-realm element hook (Window widget only). Read ONLY from the
  // unforgeable host-private WeakMap keyed by this spec object — never from
  // app-supplied attrs — so a forged or mutated spec can't trigger host-element
  // wiring (Phase 1 code-review CRITICAL #1/#3). Fires last, on the applied node.
  getMountHook(spec)?.(el as HTMLElement);
}
