// Private DOM realization for VectorCanvas. The public contract carries only
// closed vector values and semantic input samples; node maps and native controls
// stay inside this module.

import type {
  VectorCanvasAction,
  VectorCanvasBounds,
  VectorCanvasDoubleClick,
  VectorCanvasHit,
  VectorCanvasModifiers,
  VectorCanvasNode,
  VectorCanvasEffect,
  VectorCanvasPaint,
  VectorCanvasPointerSample,
  VectorCanvasState,
  VectorCanvasTextEdit,
} from "../types.ts";
import { cssColor } from "./css-color.ts";
import { colorThemeValue } from "../color-value.ts";
import type { Color } from "../../../std/color.ts";

const SVG_NS = "http://www.w3.org/2000/svg";
const XLINK_NS = "http://www.w3.org/1999/xlink";
const SAFE_IMAGE = /^data:image\/(?:gif|jpe?g|png|webp|avif);base64,[a-z0-9+/]+=*$/i;

/** Pure security predicate shared with the renderer contract test. */
export function isSafeVectorCanvasImageSource(source: string): boolean {
  return SAFE_IMAGE.test(source);
}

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

function setOn(element: Element, name: string, value: number | string): void {
  if (typeof value === "number" && !Number.isFinite(value)) return;
  if (typeof value === "string" && [...value].some((char) => char.charCodeAt(0) < 0x20)) return;
  element.setAttribute(name, String(value));
}

/** The colour properties a vector scene sets. A theme colour lives in the
 *  element's style (presentation attributes cannot hold `var()` or
 *  `light-dark()`), marked so export can write its current value. */
const COLOR_PROPERTIES = ["fill", "stroke", "stop-color", "flood-color"] as const;
const THEME_COLOR_MARK = "data-vector-theme-color";

function setColorOn(
  element: SVGElement,
  name: (typeof COLOR_PROPERTIES)[number],
  color: Color,
): void {
  const value = colorThemeValue(color);
  // A fixed colour must not sit under a theme colour left in the style from
  // an earlier paint of the same node (inline style beats the attribute).
  if ("rgb" in value) element.style.removeProperty(name);
  // A fixed colour stays a plain attribute in the form SVG tools have always
  // read: `#rrggbb`, or legacy `rgba()` when translucent.
  if ("rgb" in value) {
    const [r, g, b] = value.rgb.map((c) => Math.round(c));
    return setOn(
      element,
      name,
      value.opacity >= 1
        ? `#${[r, g, b].map((c) => c.toString(16).padStart(2, "0")).join("")}`
        : `rgba(${r}, ${g}, ${b}, ${value.opacity})`,
    );
  }
  element.style.setProperty(name, cssColor(value));
  element.setAttribute(THEME_COLOR_MARK, "");
}

/** Replace every theme colour in `clone` (a deep copy of `live`) with the
 *  colour it paints now, so an exported file stands on its own. */
function freezeThemeColors(live: Element, clone: Element): void {
  const originals = [...live.querySelectorAll(`[${THEME_COLOR_MARK}]`)];
  const copies = [...clone.querySelectorAll(`[${THEME_COLOR_MARK}]`)];
  originals.forEach((original, index) => {
    const copy = copies[index];
    if (!(original instanceof SVGElement) || !(copy instanceof SVGElement)) return;
    const computed = getComputedStyle(original);
    for (const name of COLOR_PROPERTIES) {
      if (!original.style.getPropertyValue(name)) continue;
      copy.style.removeProperty(name);
      copy.setAttribute(name, computed.getPropertyValue(name));
    }
    if (!copy.getAttribute("style")) copy.removeAttribute("style");
    copy.removeAttribute(THEME_COLOR_MARK);
  });
}

function pathData(node: Extract<VectorCanvasNode, { kind: "path" }>): string {
  if (node.rings) {
    return node.rings
      .filter((ring) => ring.length > 0)
      .map(
        (ring) =>
          `M ${ring[0].x} ${ring[0].y} ${ring
            .slice(1)
            .map((point) => `L ${point.x} ${point.y}`)
            .join(" ")} Z`,
      )
      .join(" ");
  }
  const points = node.points ?? [];
  if (!points.length) return "";
  let result = `M ${points[0].x} ${points[0].y}`;
  const segments = node.closed ? points.length : points.length - 1;
  for (let index = 0; index < segments; index++) {
    const start = points[index];
    const end = points[(index + 1) % points.length];
    const c1 = start.handleOut ?? [start.x, start.y];
    const c2 = end.handleIn ?? [end.x, end.y];
    result += ` C ${c1[0]} ${c1[1]} ${c2[0]} ${c2[1]} ${end.x} ${end.y}`;
  }
  return node.closed ? `${result} Z` : result;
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
    this.#renderTree(this.#content, state.content);
    this.#renderTree(this.#overlay, state.overlay);
    this.#syncEditor();
  }

  command(
    action: VectorCanvasAction,
  ):
    | { readonly type: "vector-canvas-measure"; readonly bounds: VectorCanvasBounds | null }
    | { readonly type: "vector-canvas-svg"; readonly source: string }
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
    const source = this.#serializeContent();
    if (action.type === "export-svg") return { type: "vector-canvas-svg", source };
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
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.tabIndex = -1;
    return svg;
  }

  #serializeContent(): string {
    const svg = this.#content.cloneNode(true) as SVGSVGElement;
    freezeThemeColors(this.#content, svg);
    svg.setAttribute("xmlns", SVG_NS);
    svg.setAttribute("xmlns:xlink", XLINK_NS);
    const body = new XMLSerializer().serializeToString(svg);
    return `<?xml version="1.0" encoding="UTF-8"?>\n${body}`;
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

  #renderTree(svg: SVGSVGElement, nodes: readonly VectorCanvasNode[]): void {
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
    const defs = document.createElementNS(SVG_NS, "defs");
    svg.append(defs);
    for (const node of nodes) {
      const element = this.#node(node, defs);
      if (element) svg.append(element);
    }
  }

  #node(node: VectorCanvasNode, defs: SVGDefsElement): SVGElement | null {
    const tag = node.kind === "group" ? "g" : node.kind === "rectangle" ? "rect" : node.kind;
    const element = document.createElementNS(SVG_NS, tag) as SVGElement;
    this.#nodes.set(element, node.hit ?? null);
    if (node.key) this.#keys.set(node.key, element);
    const set = (name: string, value: number | string): void => {
      if (typeof value === "number" && !Number.isFinite(value)) return;
      if (typeof value === "string" && [...value].some((char) => char.charCodeAt(0) < 0x20)) return;
      element.setAttribute(name, String(value));
    };
    if (node.kind === "rectangle") {
      set("x", node.x);
      set("y", node.y);
      set("width", node.width);
      set("height", node.height);
      if (node.radius !== undefined) {
        set("rx", node.radius);
        set("ry", node.radius);
      }
    } else if (node.kind === "ellipse") {
      set("cx", node.cx);
      set("cy", node.cy);
      set("rx", node.radiusX);
      set("ry", node.radiusY);
    } else if (node.kind === "line") {
      set("x1", node.x1);
      set("y1", node.y1);
      set("x2", node.x2);
      set("y2", node.y2);
    } else if (node.kind === "path") {
      set("d", pathData(node));
      if (node.evenOdd) set("fill-rule", "evenodd");
    } else if (node.kind === "image") {
      if (isSafeVectorCanvasImageSource(node.source)) {
        set("x", node.x);
        set("y", node.y);
        set("width", node.width);
        set("height", node.height);
        element.setAttributeNS("http://www.w3.org/1999/xlink", "href", node.source);
      } else return null;
    } else if (node.kind === "text") {
      set("x", node.x);
      set("y", node.y + node.fontSize);
      set("font-family", node.fontFamily);
      set("font-size", node.fontSize);
      if (node.fontWeight !== undefined) set("font-weight", node.fontWeight);
      if (node.alignment)
        set(
          "text-anchor",
          node.alignment === "center" ? "middle" : node.alignment === "right" ? "end" : "start",
        );
      const lines = node.value.split("\n");
      if (lines.length === 1) element.append(document.createTextNode(lines[0]));
      else
        lines.forEach((line, index) => {
          const span = document.createElementNS(SVG_NS, "tspan");
          setOn(span, "x", node.x);
          if (index > 0) setOn(span, "dy", node.fontSize * (node.lineHeight ?? 1.2));
          span.append(document.createTextNode(line));
          element.append(span);
        });
    }
    if (
      (node.kind === "rectangle" || node.kind === "ellipse" || node.kind === "path") &&
      node.stroke?.alignment &&
      node.stroke.alignment !== "center"
    ) {
      return this.#alignedStrokeNode(element, node, defs);
    }
    if (node.paint) this.#paint(element, node.paint, defs, node.key ?? "node");
    if (node.stroke) {
      setColorOn(element, "stroke", node.stroke.color);
      setOn(element, "stroke-width", node.stroke.width);
      if (node.stroke.cap) setOn(element, "stroke-linecap", node.stroke.cap);
      if (node.stroke.join) setOn(element, "stroke-linejoin", node.stroke.join);
      if (node.stroke.dash?.length) setOn(element, "stroke-dasharray", node.stroke.dash.join(" "));
    }
    if (node.opacity !== undefined) set("opacity", node.opacity);
    if (node.transform?.type === "rotate")
      set(
        "transform",
        `rotate(${node.transform.degrees} ${node.transform.cx} ${node.transform.cy})`,
      );
    if (node.transform?.type === "scale")
      set(
        "transform",
        `translate(${node.transform.x} ${node.transform.y}) scale(${node.transform.sx} ${node.transform.sy})`,
      );
    if (node.effects?.length) this.#effects(element, node.effects, defs, node.key ?? "node");
    if (node.kind === "group") {
      for (const child of node.children) {
        const childElement = this.#node(child, defs);
        if (childElement) element.append(childElement);
      }
    }
    return element;
  }

  #alignedStrokeNode(
    geometry: SVGElement,
    node: Extract<VectorCanvasNode, { kind: "rectangle" | "ellipse" | "path" }>,
    defs: SVGDefsElement,
  ): SVGElement {
    const stroke = node.stroke!;
    const key = (node.key ?? "node").replace(/[^A-Za-z0-9_.-]/g, "-");
    const group = document.createElementNS(SVG_NS, "g");
    this.#nodes.set(group, node.hit ?? null);
    if (node.key) this.#keys.set(node.key, group);

    const fill = geometry;
    if (node.paint) this.#paint(fill, node.paint, defs, `${key}-fill`);
    group.append(fill);

    const outline = geometry.cloneNode(false) as SVGElement;
    setOn(outline, "fill", "none");
    setColorOn(outline, "stroke", stroke.color);
    setOn(outline, "stroke-width", stroke.width * 2);
    if (stroke.cap) setOn(outline, "stroke-linecap", stroke.cap);
    if (stroke.join) setOn(outline, "stroke-linejoin", stroke.join);
    if (stroke.dash?.length) setOn(outline, "stroke-dasharray", stroke.dash.join(" "));

    if (stroke.alignment === "inside") {
      const clip = document.createElementNS(SVG_NS, "clipPath");
      clip.id = `vector-stroke-clip-${key}`;
      clip.append(geometry.cloneNode(false));
      defs.append(clip);
      setOn(outline, "clip-path", `url(#${clip.id})`);
    } else {
      const box = this.#geometryBounds(node);
      const pad = stroke.width + 2;
      const mask = document.createElementNS(SVG_NS, "mask");
      mask.id = `vector-stroke-mask-${key}`;
      const backdrop = document.createElementNS(SVG_NS, "rect");
      setOn(backdrop, "x", box.x - pad);
      setOn(backdrop, "y", box.y - pad);
      setOn(backdrop, "width", box.width + pad * 2);
      setOn(backdrop, "height", box.height + pad * 2);
      setOn(backdrop, "fill", "white");
      mask.append(backdrop);
      const hole = geometry.cloneNode(false) as SVGElement;
      setOn(hole, "fill", "black");
      mask.append(hole);
      defs.append(mask);
      setOn(outline, "mask", `url(#${mask.id})`);
    }
    group.append(outline);

    if (node.opacity !== undefined) setOn(group, "opacity", node.opacity);
    if (node.transform?.type === "rotate")
      setOn(
        group,
        "transform",
        `rotate(${node.transform.degrees} ${node.transform.cx} ${node.transform.cy})`,
      );
    if (node.effects?.length) this.#effects(group, node.effects, defs, key);
    return group;
  }

  #geometryBounds(
    node: Extract<VectorCanvasNode, { kind: "rectangle" | "ellipse" | "path" }>,
  ): VectorCanvasBounds {
    if (node.kind === "rectangle") {
      return { x: node.x, y: node.y, width: node.width, height: node.height };
    }
    if (node.kind === "ellipse") {
      return {
        x: node.cx - node.radiusX,
        y: node.cy - node.radiusY,
        width: node.radiusX * 2,
        height: node.radiusY * 2,
      };
    }
    const points = node.rings?.flat() ?? node.points ?? [];
    if (!points.length) return { x: 0, y: 0, width: 0, height: 0 };
    const xs = points.map((point) => point.x);
    const ys = points.map((point) => point.y);
    const x = Math.min(...xs);
    const y = Math.min(...ys);
    return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
  }

  #paint(element: SVGElement, paint: VectorCanvasPaint, defs: SVGDefsElement, key: string): void {
    if (paint.type === "none") {
      element.style.removeProperty("fill");
      setOn(element, "fill", "none");
      return;
    }
    if (paint.type === "solid") {
      setColorOn(element, "fill", paint.color);
      return;
    }
    const id = `vector-paint-${key.replace(/[^A-Za-z0-9_.-]/g, "-")}`;
    const gradient = document.createElementNS(
      SVG_NS,
      paint.type === "linear-gradient" ? "linearGradient" : "radialGradient",
    );
    gradient.id = id;
    if (paint.type === "linear-gradient") {
      const rad = (paint.angle * Math.PI) / 180;
      const dx = Math.cos(rad) / 2;
      const dy = Math.sin(rad) / 2;
      setOn(gradient, "x1", 0.5 - dx);
      setOn(gradient, "y1", 0.5 - dy);
      setOn(gradient, "x2", 0.5 + dx);
      setOn(gradient, "y2", 0.5 + dy);
    }
    for (const stop of paint.stops) {
      const child = document.createElementNS(SVG_NS, "stop");
      setOn(child, "offset", stop.offset);
      setColorOn(child, "stop-color", stop.color);
      gradient.append(child);
    }
    defs.append(gradient);
    setOn(element, "fill", `url(#${id})`);
  }

  #effects(
    element: SVGElement,
    effects: readonly VectorCanvasEffect[],
    defs: SVGDefsElement,
    key: string,
  ): void {
    const filter = document.createElementNS(SVG_NS, "filter");
    filter.id = `vector-effect-${key.replace(/[^A-Za-z0-9_.-]/g, "-")}`;
    setOn(filter, "x", "-50%");
    setOn(filter, "y", "-50%");
    setOn(filter, "width", "200%");
    setOn(filter, "height", "200%");
    let previous = "SourceGraphic";
    effects.forEach((effect, index) => {
      const result = `effect-${index}`;
      if (effect.type === "shadow" || effect.type === "glow") {
        const node = document.createElementNS(SVG_NS, "feDropShadow");
        setOn(node, "in", previous);
        setOn(node, "dx", effect.type === "glow" ? 0 : effect.dx);
        setOn(node, "dy", effect.type === "glow" ? 0 : effect.dy);
        setOn(node, "stdDeviation", effect.blur);
        setColorOn(node, "flood-color", effect.color);
        setOn(node, "result", result);
        filter.append(node);
      } else if (effect.type === "blur") {
        const node = document.createElementNS(SVG_NS, "feGaussianBlur");
        setOn(node, "in", previous);
        setOn(node, "stdDeviation", effect.amount);
        setOn(node, "result", result);
        filter.append(node);
      } else {
        const saturation = document.createElementNS(SVG_NS, "feColorMatrix");
        const saturationResult = `${result}-saturation`;
        setOn(saturation, "in", previous);
        setOn(saturation, "type", "saturate");
        setOn(saturation, "values", effect.saturation);
        setOn(saturation, "result", saturationResult);
        filter.append(saturation);
        const brightness = document.createElementNS(SVG_NS, "feComponentTransfer");
        setOn(brightness, "in", saturationResult);
        setOn(brightness, "result", result);
        for (const channel of ["R", "G", "B"] as const) {
          const transfer = document.createElementNS(SVG_NS, `feFunc${channel}`);
          setOn(transfer, "type", "linear");
          setOn(transfer, "slope", effect.brightness);
          brightness.append(transfer);
        }
        filter.append(brightness);
      }
      previous = result;
    });
    defs.append(filter);
    setOn(element, "filter", `url(#${filter.id})`);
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
