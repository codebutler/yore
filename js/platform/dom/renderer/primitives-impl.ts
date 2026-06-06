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
import type { ElementSpec, BoxHandle, CanvasController, DrawSurface, TooltipSpecProps, NativeSelectOption } from "/js/ui/types.ts";
import { getMountHook } from "/js/platform/dom/renderer/host-hooks.ts";
import { effect } from "/js/platform/dom/renderer/renderer-instance.ts";
import { projectEvent } from "/js/platform/dom/projection/event.ts";
import { projectDragPayload } from "/js/platform/dom/projection/drag-payload.ts";
import { makeDrawSurface } from "/js/platform/dom/projection/draw-surface.ts";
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

// Event + drag-payload projection (projectEvent, projectDragPayload) and the
// canvas draw-surface projection (makeDrawSurface) live in the consolidated
// platform projection layer (js/platform/dom/projection/), imported above. This
// file wires those projectors to native listeners; it no longer owns the
// membrane.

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

// ── BoxHandle ──────────────────────────────────────────────────────────
// Imperative ops over the realized element. Returns only structs (DOMRect) or
// void — never the element itself, preserving the realm boundary.

// CSSStyleDeclaration.setProperty requires kebab-case (e.g. "pointer-events"),
// not camelCase ("pointerEvents"). Convert before forwarding so callers can
// use either form — the same convention emotion and inline style:{} objects use.
function camelToKebab(p: string): string {
  return p.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
}

export function makeController(el: HTMLElement): BoxHandle {
  return {
    setPointerCapture: (id) => el.setPointerCapture(id),
    releasePointerCapture: (id) => el.releasePointerCapture(id),
    focus: (opts) => el.focus(opts),
    blur: () => el.blur(),
    select: () => { if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) el.select(); },
    scrollIntoView: (opts) => el.scrollIntoView(opts),
    getBoundingClientRect: () => el.getBoundingClientRect(),
    setStyle: (property, value) => { el.style.setProperty(camelToKebab(property), value); },
    setAttribute: (name, value) => {
      if (value === null || value === undefined) el.removeAttribute(name);
      else el.setAttribute(name, value);
    },
    getAttribute: (name) => el.getAttribute(name),
    contains: (node) => el.contains(node),
    isConnected: () => el.isConnected,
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

// Build the imperative paint CanvasController for a windowed <canvas>. Extends
// the BoxHandle with a persistent bitmap + pixel-draw (v1 pixel-draw.js, run
// host-side against the real 2D context) + host-held undo snapshots + inert IO.
// The big ImageData buffers (flood fill, snapshots) NEVER cross the realm
// boundary — only numbers / colour strings / a data-URL string return.
function makeCanvasController(canvas: HTMLCanvasElement): CanvasController {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas: 2D context unavailable");
  const base = makeController(canvas);

  const hexToRGBA = (hex: string): [number, number, number, number] => {
    const n = Number.parseInt(hex.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 255];
  };
  // Bresenham square-stamp stroke (crisp pixel-art line — fillRect per step).
  const stampLine = (x0: number, y0: number, x1: number, y1: number, color: string, size: number): void => {
    ctx.fillStyle = color;
    const dx = Math.abs(x1 - x0);
    const dy = Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1;
    const sy = y0 < y1 ? 1 : -1;
    let err = dx - dy;
    let x = x0;
    let y = y0;
    const half = Math.floor(size / 2);
    for (;;) {
      ctx.fillRect(x - half, y - half, size, size);
      if (x === x1 && y === y1) break;
      const e2 = 2 * err;
      if (e2 > -dy) { err -= dy; x += sx; }
      if (e2 < dx) { err += dx; y += sy; }
    }
  };

  const snaps = new Map<number, ImageData>();
  let nextSnapId = 1;

  return {
    ...base,
    size: () => ({ w: canvas.width, h: canvas.height }),
    resize: (w: number, h: number) => {
      const keepW = Math.min(canvas.width, w);
      const keepH = Math.min(canvas.height, h);
      const prev = keepW > 0 && keepH > 0 ? ctx.getImageData(0, 0, keepW, keepH) : null;
      canvas.width = w;
      canvas.height = h;
      if (prev) ctx.putImageData(prev, 0, 0);
      snaps.clear();
    },
    stampLine,
    strokeRect: (x0: number, y0: number, x1: number, y1: number, color: string, size: number) => {
      stampLine(x0, y0, x1, y0, color, size);
      stampLine(x1, y0, x1, y1, color, size);
      stampLine(x1, y1, x0, y1, color, size);
      stampLine(x0, y1, x0, y0, color, size);
    },
    strokeEllipse: (x0: number, y0: number, x1: number, y1: number, color: string, size: number) => {
      const cx = (x0 + x1) / 2;
      const cy = (y0 + y1) / 2;
      const rx = Math.abs(x1 - x0) / 2;
      const ry = Math.abs(y1 - y0) / 2;
      if (rx < 0.5 || ry < 0.5) return;
      ctx.fillStyle = color;
      const half = Math.floor(size / 2);
      const steps = Math.max(32, Math.ceil(Math.PI * (rx + ry)));
      for (let i = 0; i <= steps; i++) {
        const t = (i / steps) * Math.PI * 2;
        ctx.fillRect(Math.round(cx + Math.cos(t) * rx) - half, Math.round(cy + Math.sin(t) * ry) - half, size, size);
      }
    },
    floodFill: (x: number, y: number, color: string) => {
      const W = canvas.width;
      const H = canvas.height;
      if (x < 0 || y < 0 || x >= W || y >= H) return;
      const img = ctx.getImageData(0, 0, W, H);
      const data = img.data;
      const at = (px: number, py: number): number => (py * W + px) * 4;
      const sIdx = at(x, y);
      const seed = [data[sIdx], data[sIdx + 1], data[sIdx + 2], data[sIdx + 3]];
      const tgt = hexToRGBA(color);
      if (seed[0] === tgt[0] && seed[1] === tgt[1] && seed[2] === tgt[2] && seed[3] === tgt[3]) return;
      const matches = (i: number): boolean =>
        data[i] === seed[0] && data[i + 1] === seed[1] && data[i + 2] === seed[2] && data[i + 3] === seed[3];
      const stack: number[] = [x, y];
      while (stack.length) {
        const py = stack.pop();
        const px = stack.pop();
        if (px === undefined || py === undefined) break;
        let lx = px;
        while (lx >= 0 && matches(at(lx, py))) lx--;
        lx++;
        let spanAbove = false;
        let spanBelow = false;
        let rx = lx;
        while (rx < W && matches(at(rx, py))) {
          const i = at(rx, py);
          data[i] = tgt[0];
          data[i + 1] = tgt[1];
          data[i + 2] = tgt[2];
          data[i + 3] = tgt[3];
          if (py > 0) {
            const m = matches(at(rx, py - 1));
            if (!spanAbove && m) { stack.push(rx, py - 1); spanAbove = true; }
            else if (spanAbove && !m) spanAbove = false;
          }
          if (py < H - 1) {
            const m = matches(at(rx, py + 1));
            if (!spanBelow && m) { stack.push(rx, py + 1); spanBelow = true; }
            else if (spanBelow && !m) spanBelow = false;
          }
          rx++;
        }
      }
      ctx.putImageData(img, 0, 0);
    },
    pickColorAt: (x: number, y: number): string => {
      const d = ctx.getImageData(x, y, 1, 1).data;
      return "#" + [d[0], d[1], d[2]].map((v) => v.toString(16).padStart(2, "0")).join("");
    },
    clear: (color?: string) => {
      if (color) {
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      } else {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
      }
    },
    snapshot: (): number => {
      const id = nextSnapId++;
      snaps.set(id, ctx.getImageData(0, 0, canvas.width, canvas.height));
      return id;
    },
    restore: (id: number) => {
      const s = snaps.get(id);
      if (s) ctx.putImageData(s, 0, 0);
    },
    releaseSnapshot: (id: number) => { snaps.delete(id); },
    toDataURL: (type?: string, quality?: number): string => canvas.toDataURL(type, quality),
    drawImageURL: (url: string, x: number, y: number, w?: number, h?: number): Promise<void> =>
      new Promise<void>((resolve, reject) => {
        const img = new Image();
        img.onload = (): void => {
          if (w !== undefined && h !== undefined) ctx.drawImage(img, x, y, w, h);
          else ctx.drawImage(img, x, y);
          resolve();
        };
        img.onerror = (): void => reject(new Error("canvas: image load failed"));
        img.src = url;
      }),
  };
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

// Entry point: the renderer calls this after `document.createElement(spec.kind)`.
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
  if (spec.kind === "select" && host?.options && el instanceof HTMLSelectElement) {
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
  if (spec.kind === "input" && el instanceof HTMLInputElement && typeof host?.onPick === "function") {
    applyFileInput(el, host.onPick);
  }

  // Canvas: wire the reactive 2D draw (host-realm callback off spec.host). The
  // draw runs inside a render-effect, so signals it reads repaint it — there is
  // no imperative redraw handle; animation drives a signal the draw reads.
  if (spec.kind === "canvas" && el instanceof HTMLCanvasElement && typeof host?.draw === "function") {
    applyCanvasDraw(el, host.draw);
  }
  // Canvas: the imperative paint controller (persistent bitmap + pixel-draw +
  // host-held undo snapshots + inert IO). Independent of the reactive `draw` —
  // paint apps use this, animation apps use `draw`; either or both can be set.
  if (spec.kind === "canvas" && el instanceof HTMLCanvasElement && typeof host?.canvasRef === "function") {
    host.canvasRef(makeCanvasController(el));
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
