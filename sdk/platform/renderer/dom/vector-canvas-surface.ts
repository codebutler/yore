// Private DOM realization for VectorCanvas. The public contract carries only
// closed vector values and semantic input samples; node maps and native controls
// stay inside this module.

import type {
  RgbColor,
  ThemeColor,
  VectorCanvasAction,
  VectorCanvasBounds,
  VectorCanvasDoubleClick,
  VectorCanvasHit,
  VectorCanvasModifiers,
  VectorCanvasPointerSample,
  VectorCanvasState,
  VectorCanvasTextEdit,
} from "../types.ts";
import { cssColor } from "./css-color.ts";
import { colorThemeValue } from "../color-value.ts";
import {
  SVG_NAMESPACE,
  XLINK_NAMESPACE,
  vectorCanvasSvg,
  vectorSvgLayer,
  type VectorSvgElement,
} from "../vector-canvas-svg.ts";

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

/** The pixels a theme colour paints now inside `within` (its accent, its
 *  colour scheme), for an export, which cannot hold a token. */
function computedRgb(within: Element, value: ThemeColor): RgbColor {
  const probe = within.ownerDocument.createElement("span");
  probe.style.color = cssColor(value);
  probe.style.display = "none";
  within.append(probe);
  const computed = getComputedStyle(probe).color;
  probe.remove();
  // `rgb(r, g, b)` / `rgba(r, g, b, a)`, or `color(srgb r g b / a)` (0–1
  // channels) for a colour mix.
  const channels = (computed.match(/[\d.]+/g) ?? []).map(Number);
  const scale = computed.startsWith("color(") ? 255 : 1;
  return {
    rgb: [(channels[0] ?? 0) * scale, (channels[1] ?? 0) * scale, (channels[2] ?? 0) * scale],
    opacity: channels[3] ?? 1,
  };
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
      .vector-canvas-scroll { position:relative; flex:1; min-width:0; min-height:0; display:flex; align-items:flex-start; justify-content:flex-start; }
      .vector-canvas-scroll[data-appearance="plain"] { align-items:stretch; justify-content:stretch; }
      .vector-canvas-stage { position:relative; flex:none; background-color:#fff;
        background-image:linear-gradient(45deg,#ddd 25%,transparent 25%),linear-gradient(-45deg,#ddd 25%,transparent 25%),
          linear-gradient(45deg,transparent 75%,#ddd 75%),linear-gradient(-45deg,transparent 75%,#ddd 75%);
        background-size:16px 16px; background-position:0 0,0 8px,8px -8px,-8px 0; }
      .vector-canvas-stage[data-appearance="plain"] { background:transparent; }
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
    this.#renderTree(this.#content, vectorSvgLayer(state, state.content));
    this.#renderTree(this.#overlay, vectorSvgLayer(state, state.overlay));
    this.#syncEditor();
  }

  command(
    action: VectorCanvasAction,
  ):
    | { readonly type: "vector-canvas-measure"; readonly bounds: VectorCanvasBounds | null }
    | { readonly type: "vector-canvas-png"; readonly dataUrl: Promise<string> }
    | { readonly type: "none" } {
    if (this.#disposed) return { type: "none" };
    if (action.type === "focus") {
      this.#overlay.focus();
      return { type: "none" };
    }
    if (action.type === "measure") {
      const target = this.#keys.get(action.key);
      if (!target || !(target instanceof SVGGraphicsElement))
        return { type: "vector-canvas-measure", bounds: null };
      const box = target.getBBox();
      return {
        type: "vector-canvas-measure",
        bounds: { x: box.x, y: box.y, width: box.width, height: box.height },
      };
    }
    // The shared SVG of the artwork, its theme colours as they paint here now.
    const source = vectorCanvasSvg(this.#state, (color) => computedRgb(this.#host, color));
    return {
      type: "vector-canvas-png",
      dataUrl: this.#rasterize(source, action.scale, action.region),
    };
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#editor?.remove();
    this.#host.replaceChildren();
  }

  #svg(): SVGSVGElement {
    return document.createElementNS(SVG_NAMESPACE, "svg");
  }

  #rasterize(source: string, requestedScale: number, region?: VectorCanvasBounds): Promise<string> {
    const scale = Number.isFinite(requestedScale) && requestedScale > 0 ? requestedScale : 1;
    const crop = region ?? {
      x: 0,
      y: 0,
      width: this.#state.width,
      height: this.#state.height,
    };
    const blob = new Blob([source], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    return new Promise<string>((resolve, reject) => {
      const image = new Image();
      image.onload = () => {
        try {
          const canvas = document.createElement("canvas");
          canvas.width = Math.max(1, Math.round(crop.width * scale));
          canvas.height = Math.max(1, Math.round(crop.height * scale));
          const context = canvas.getContext("2d");
          if (!context) throw new Error("VectorCanvas PNG export requires a 2D canvas context");
          context.drawImage(
            image,
            crop.x,
            crop.y,
            crop.width,
            crop.height,
            0,
            0,
            canvas.width,
            canvas.height,
          );
          resolve(canvas.toDataURL("image/png"));
        } catch (error) {
          reject(error);
        } finally {
          URL.revokeObjectURL(url);
        }
      };
      image.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error("VectorCanvas SVG could not be rasterized"));
      };
      image.src = url;
    });
  }

  /** Realize one layer of the shared SVG tree into `svg`, live: a theme
   *  colour goes in the element's style so it follows the accent and mode. */
  #renderTree(svg: SVGSVGElement, layer: VectorSvgElement): void {
    if (svg === this.#content) this.#keys.clear();
    for (const [name, value] of layer.attributes) svg.setAttribute(name, value);
    svg.replaceChildren(
      ...layer.children.map((child) =>
        typeof child === "string" ? document.createTextNode(child) : this.#element(child),
      ),
    );
  }

  #element(model: VectorSvgElement): SVGElement {
    const element = document.createElementNS(SVG_NAMESPACE, model.tag) as SVGElement;
    for (const [name, value] of model.attributes) {
      if (name === "xlink:href") element.setAttributeNS(XLINK_NAMESPACE, name, value);
      else element.setAttribute(name, value);
    }
    for (const [name, color] of model.colors) element.style.setProperty(name, cssColor(color));
    if (model.hit) this.#nodes.set(element, model.hit);
    if (model.key !== null) this.#keys.set(model.key, element);
    for (const child of model.children)
      element.append(
        typeof child === "string" ? document.createTextNode(child) : this.#element(child),
      );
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
    if (editor.color) this.#editor!.style.color = cssColor(colorThemeValue(editor.color));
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
