// Private DOM realization for VectorCanvas. The public contract carries only
// closed SVG values and semantic input samples; node maps and native controls
// stay inside this module.

import type {
  VectorCanvasAction,
  VectorCanvasBounds,
  VectorCanvasDoubleClick,
  VectorCanvasHit,
  VectorCanvasModifiers,
  VectorCanvasPointerSample,
  VectorCanvasState,
  VectorCanvasSvgAttributes,
  VectorCanvasSvgNode,
  VectorCanvasTextEdit,
} from "./renderer/types.ts";

const SVG_NS = "http://www.w3.org/2000/svg";
const XLINK_NS = "http://www.w3.org/1999/xlink";
const SAFE_IMAGE = /^data:image\/(?:gif|jpe?g|png|webp|avif);base64,[a-z0-9+/]+=*$/i;
const TAGS = new Set([
  "g",
  "defs",
  "linearGradient",
  "radialGradient",
  "stop",
  "filter",
  "feDropShadow",
  "feGaussianBlur",
  "feColorMatrix",
  "feComponentTransfer",
  "feFuncR",
  "feFuncG",
  "feFuncB",
  "clipPath",
  "mask",
  "rect",
  "circle",
  "ellipse",
  "line",
  "path",
  "polygon",
  "polyline",
  "text",
  "textPath",
  "image",
  "tspan",
]);
const ATTRS = new Set([
  "x",
  "y",
  "x1",
  "y1",
  "x2",
  "y2",
  "cx",
  "cy",
  "r",
  "rx",
  "ry",
  "width",
  "height",
  "d",
  "points",
  "viewBox",
  "fill",
  "stroke",
  "stroke-width",
  "stroke-linecap",
  "stroke-linejoin",
  "opacity",
  "fill-opacity",
  "stroke-opacity",
  "transform",
  "preserveAspectRatio",
  "font-family",
  "font-size",
  "font-weight",
  "text-anchor",
  "startOffset",
  "dominant-baseline",
  "href",
  "id",
  "in",
  "stdDeviation",
  "flood-color",
  "flood-opacity",
  "result",
  "type",
  "values",
  "slope",
  "fill-rule",
  "stroke-dasharray",
  "clip-path",
  "mask",
  "dy",
  "offset",
  "gradientUnits",
  "gradientTransform",
  "stop-color",
  "stop-opacity",
  "filterUnits",
  "filter",
  "color-interpolation-filters",
]);

export interface VectorCanvasSurfaceCallbacks {
  readonly onPointer?: (sample: VectorCanvasPointerSample) => void;
  readonly onDoubleClick?: (click: VectorCanvasDoubleClick) => void;
  readonly onTextEdit?: (edit: VectorCanvasTextEdit) => void;
}

type HitTarget = Element;

function finite(value: number, fallback = 0): number {
  return Number.isFinite(value) ? value : fallback;
}

function modifiers(event: PointerEvent | MouseEvent): VectorCanvasModifiers {
  return { shift: event.shiftKey, alt: event.altKey, ctrl: event.ctrlKey, meta: event.metaKey };
}

function pointerType(value: string): VectorCanvasPointerSample["pointerType"] {
  return value === "mouse" || value === "touch" || value === "pen" ? value : "unknown";
}

function safeAttr(name: string, value: unknown): string | null {
  if (!ATTRS.has(name) || value === undefined || value === null) return null;
  if (name === "href") return typeof value === "string" && SAFE_IMAGE.test(value) ? value : null;
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : null;
  if (typeof value !== "string" || [...value].some((char) => char.charCodeAt(0) < 0x20))
    return null;
  if (["fill", "stroke", "filter", "clip-path", "mask"].includes(name) && /url\(/i.test(value))
    return /^url\(#[A-Za-z_][A-Za-z0-9_.:-]*\)$/.test(value) ? value : null;
  return value;
}

/** Pure sanitization seam used by the DOM writer and security tests. */
export function sanitizeVectorCanvasAttributes(
  attrs: VectorCanvasSvgAttributes,
): VectorCanvasSvgAttributes {
  const result: Record<string, number | string> = {};
  for (const [name, value] of Object.entries(attrs)) {
    const sanitized = safeAttr(name, value);
    if (sanitized !== null) result[name] = sanitized;
  }
  return result as VectorCanvasSvgAttributes;
}

export class VectorCanvasSurface {
  readonly #host: HTMLElement;
  readonly #callbacks: VectorCanvasSurfaceCallbacks;
  readonly #scroll: HTMLDivElement;
  readonly #stage: HTMLDivElement;
  readonly #content: SVGSVGElement;
  readonly #overlay: SVGSVGElement;
  readonly #nodes = new WeakMap<HitTarget, VectorCanvasHit | null>();
  readonly #keys = new Map<string, SVGElement>();
  readonly #style: HTMLStyleElement;
  #state: VectorCanvasState;
  #editor: HTMLTextAreaElement | null = null;
  #editorKey: string | null = null;
  #disposed = false;

  constructor(
    host: HTMLElement,
    state: VectorCanvasState,
    callbacks: VectorCanvasSurfaceCallbacks = {},
  ) {
    this.#host = host;
    this.#callbacks = callbacks;
    this.#state = state;
    this.#style = document.createElement("style");
    this.#style.textContent = `
      .vector-canvas-scroll { position:relative; flex:1; min-width:0; min-height:0; overflow:auto; display:flex; align-items:center; justify-content:center; padding:16px; background:rgb(var(--c-fg) / .06); }
      .vector-canvas-scroll[data-appearance="plain"] { overflow:visible; padding:0; background:transparent; align-items:stretch; justify-content:stretch; }
      .vector-canvas-stage { position:relative; flex:none; background-color:#fff;
        background-image:linear-gradient(45deg,#ddd 25%,transparent 25%),linear-gradient(-45deg,#ddd 25%,transparent 25%),
          linear-gradient(45deg,transparent 75%,#ddd 75%),linear-gradient(-45deg,transparent 75%,#ddd 75%);
        background-size:16px 16px; background-position:0 0,0 8px,8px -8px,-8px 0; box-shadow:0 1px 6px rgb(0 0 0 / .25); }
      .vector-canvas-stage[data-appearance="plain"] { background:transparent; box-shadow:none; }
      .vector-canvas-stage > svg { display:block; shape-rendering:geometricPrecision; outline:none; }
      .vector-canvas-stage[data-appearance="plain"] > svg { shape-rendering:auto; }
      .vector-canvas-stage > svg + svg { position:absolute; inset:0; touch-action:none; }
      .vector-canvas-editor { position:absolute; margin:0; padding:0; resize:none; overflow:hidden; border:1px dashed rgb(var(--c-accent) / .8);
        background:rgb(255 255 255 / .85); color:inherit; line-height:1.3; outline:none; white-space:pre; }
    `;
    this.#scroll = document.createElement("div");
    this.#scroll.className = "vector-canvas-scroll";
    this.#stage = document.createElement("div");
    this.#stage.className = "vector-canvas-stage";
    this.#content = this.#svg();
    this.#overlay = this.#svg();
    this.#stage.append(this.#content, this.#overlay);
    this.#scroll.append(this.#stage);
    host.append(this.#style, this.#scroll);
    this.#wire();
    this.update(state);
  }

  update(state: VectorCanvasState): void {
    if (this.#disposed) return;
    this.#state = state;
    this.#scroll.dataset.appearance = state.appearance ?? "checker";
    this.#stage.dataset.appearance = state.appearance ?? "checker";
    this.#stage.style.cursor = state.cursor ?? "default";
    this.#stage.style.width = `${Math.max(1, finite(state.width, 1))}px`;
    this.#stage.style.height = `${Math.max(1, finite(state.height, 1))}px`;
    this.#renderTree(this.#content, state.content);
    this.#renderTree(this.#overlay, state.overlay);
    this.#syncEditor();
  }

  command(
    action: VectorCanvasAction,
  ):
    | { readonly type: "vector-canvas-measure"; readonly bounds: VectorCanvasBounds | null }
    | { readonly type: "none" } {
    if (this.#disposed) return { type: "none" };
    if (action.type === "focus") {
      this.#overlay.focus();
      return { type: "none" };
    }
    const target = this.#keys.get(action.key);
    if (!target || !(target instanceof SVGGraphicsElement))
      return { type: "vector-canvas-measure", bounds: null };
    const box = target.getBBox();
    return {
      type: "vector-canvas-measure",
      bounds: { x: box.x, y: box.y, width: box.width, height: box.height },
    };
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#editor?.remove();
    this.#host.replaceChildren();
  }

  #svg(): SVGSVGElement {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.tabIndex = -1;
    return svg;
  }

  #renderTree(svg: SVGSVGElement, nodes: readonly VectorCanvasSvgNode[]): void {
    svg.replaceChildren();
    if (svg === this.#content) this.#keys.clear();
    svg.setAttribute("width", String(Math.max(1, finite(this.#state.width, 1))));
    svg.setAttribute("height", String(Math.max(1, finite(this.#state.height, 1))));
    const viewBox = this.#state.viewBox ?? {
      x: 0,
      y: 0,
      width: this.#state.width,
      height: this.#state.height,
    };
    svg.setAttribute(
      "viewBox",
      `${finite(viewBox.x)} ${finite(viewBox.y)} ${Math.max(1, finite(viewBox.width, 1))} ${Math.max(1, finite(viewBox.height, 1))}`,
    );
    for (const node of nodes) {
      const element = this.#node(node);
      if (element) svg.append(element);
    }
  }

  #node(node: VectorCanvasSvgNode): SVGElement | null {
    if (!TAGS.has(node.tag)) return null;
    const element = document.createElementNS(SVG_NS, node.tag) as SVGElement;
    this.#nodes.set(element, node.hit ?? null);
    if (node.key) this.#keys.set(node.key, element);
    for (const [name, attr] of Object.entries(sanitizeVectorCanvasAttributes(node.attrs ?? {}))) {
      if (name === "href") element.setAttributeNS(XLINK_NS, "href", attr);
      else element.setAttribute(name, attr);
    }
    if (
      node.text !== undefined &&
      (node.tag === "text" || node.tag === "tspan" || node.tag === "textPath")
    )
      element.append(document.createTextNode(node.text));
    for (const child of node.children ?? []) {
      const childElement = this.#node(child);
      if (childElement) element.append(childElement);
    }
    return element;
  }

  #hit(target: EventTarget | null): VectorCanvasHit | null {
    let element = target instanceof Element ? target : null;
    while (element && element !== this.#stage) {
      const hit = this.#nodes.get(element);
      if (hit) return hit;
      element = element.parentElement;
    }
    return null;
  }

  #point(clientX: number, clientY: number): { x: number; y: number } {
    const rect = this.#content.getBoundingClientRect();
    const viewBox = this.#state.viewBox ?? {
      x: 0,
      y: 0,
      width: this.#state.width,
      height: this.#state.height,
    };
    return {
      x: Math.max(
        viewBox.x,
        Math.min(
          viewBox.x + viewBox.width,
          viewBox.x + ((clientX - rect.left) * viewBox.width) / Math.max(1, rect.width),
        ),
      ),
      y: Math.max(
        viewBox.y,
        Math.min(
          viewBox.y + viewBox.height,
          viewBox.y + ((clientY - rect.top) * viewBox.height) / Math.max(1, rect.height),
        ),
      ),
    };
  }

  #wire(): void {
    const pointer = (event: PointerEvent, phase: VectorCanvasPointerSample["phase"]): void => {
      if (phase === "down") {
        try {
          this.#overlay.setPointerCapture(event.pointerId);
        } catch {
          /* not yet connected */
        }
      }
      const point = this.#point(event.clientX, event.clientY);
      this.#callbacks.onPointer?.({
        phase,
        ...point,
        pointerId: event.pointerId,
        pointerType: pointerType(event.pointerType),
        button: event.button,
        buttons: event.buttons,
        pressure: finite(event.pressure),
        modifiers: modifiers(event),
        hit: this.#hit(event.target),
      });
    };
    this.#overlay.addEventListener("pointerdown", (event) => pointer(event, "down"));
    this.#overlay.addEventListener("pointermove", (event) => pointer(event, "move"));
    this.#overlay.addEventListener("pointerup", (event) => pointer(event, "up"));
    this.#overlay.addEventListener("pointercancel", (event) => pointer(event, "cancel"));
    this.#overlay.addEventListener("dblclick", (event) => {
      const point = this.#point(event.clientX, event.clientY);
      this.#callbacks.onDoubleClick?.({
        ...point,
        button: event.button,
        modifiers: modifiers(event),
        hit: this.#hit(event.target),
      });
    });
  }

  #syncEditor(): void {
    const editor = this.#state.textEditor;
    if (!editor) {
      this.#editor?.remove();
      this.#editor = null;
      this.#editorKey = null;
      return;
    }
    if (!this.#editor || this.#editorKey !== editor.key) {
      this.#editor?.remove();
      const textarea = document.createElement("textarea");
      textarea.className = "vector-canvas-editor";
      textarea.value = editor.value;
      textarea.spellcheck = false;
      textarea.addEventListener("input", () => this.#resizeEditor());
      textarea.addEventListener("keydown", (event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          this.#commitEditor("escape");
          return;
        }
        if (event.key === "Enter" && !event.shiftKey && !editor.multiline) {
          event.preventDefault();
          this.#commitEditor("enter");
        }
      });
      this.#editor = textarea;
      this.#editorKey = editor.key;
      this.#stage.append(textarea);
      requestAnimationFrame(() => {
        if (this.#editor !== textarea) return;
        textarea.focus();
        textarea.select();
        textarea.addEventListener("blur", () => {
          if (this.#editor === textarea) this.#commitEditor("blur");
        });
      });
    }
    this.#editor!.style.left = `${editor.x}px`;
    this.#editor!.style.top = `${editor.y}px`;
    this.#editor!.style.width = `${Math.max(1, editor.width)}px`;
    this.#editor!.style.minHeight = `${Math.max(1, editor.height)}px`;
    if (editor.fontFamily) this.#editor!.style.fontFamily = editor.fontFamily;
    if (editor.fontSize !== undefined) this.#editor!.style.fontSize = `${editor.fontSize}px`;
    if (editor.lineHeight !== undefined) this.#editor!.style.lineHeight = String(editor.lineHeight);
    if (editor.color) this.#editor!.style.color = editor.color;
    this.#resizeEditor();
  }

  #resizeEditor(): void {
    if (!this.#editor) return;
    this.#editor.style.width = "auto";
    this.#editor.style.width = `${Math.max(40, this.#editor.scrollWidth + 4)}px`;
    this.#editor.style.height = "auto";
    this.#editor.style.height = `${Math.max(parseFloat(this.#editor.style.fontSize) || 14, this.#editor.scrollHeight)}px`;
  }

  #commitEditor(reason: "enter" | "escape" | "blur"): void {
    if (!this.#editor || !this.#editorKey) return;
    const editor = this.#editor;
    const edit = { key: this.#editorKey, text: editor.value, reason };
    this.#editor = null;
    this.#editorKey = null;
    editor.remove();
    this.#callbacks.onTextEdit?.(edit);
  }
}
