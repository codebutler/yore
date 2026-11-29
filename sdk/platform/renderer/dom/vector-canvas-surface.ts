// Private DOM realization for VectorCanvas. The public contract carries only
// closed vector values and semantic input samples; node maps and native controls
// stay inside this module.

import { VECTOR_CANVAS_CHECKER } from "../vector-canvas-geometry.ts";
import type {
  RgbColor,
  ThemeColor,
  VectorCanvasAction,
  VectorCanvasBounds,
  VectorCanvasDoubleClick,
  VectorCanvasHit,
  VectorCanvasModifiers,
  VectorCanvasPointerSample,
  VectorCanvasScene,
} from "../types.ts";
import { cssColor } from "./css-color.ts";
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

// The checkerboard behind a `checker` scene (VECTOR_CANVAS_CHECKER, which
// Skia draws too): `light` squares at the origin, alternating with `dark`.
const { square, light, dark } = VECTOR_CANVAS_CHECKER;
const darkSquare = `rgb(${dark.join(" ")})`;
const CHECKER_STYLE = {
  backgroundColor: `rgb(${light.join(" ")})`,
  backgroundImage: [
    `linear-gradient(45deg,${darkSquare} 25%,transparent 25%)`,
    `linear-gradient(-45deg,${darkSquare} 25%,transparent 25%)`,
    `linear-gradient(45deg,transparent 75%,${darkSquare} 75%)`,
    `linear-gradient(-45deg,transparent 75%,${darkSquare} 75%)`,
  ].join(","),
  backgroundSize: `${String(square * 2)}px ${String(square * 2)}px`,
  backgroundPosition: `0 0,0 ${String(square)}px,${String(square)}px -${String(square)}px,-${String(square)}px 0`,
};
const PLAIN_STYLE = {
  backgroundColor: "transparent",
  backgroundImage: "none",
  backgroundSize: "",
  backgroundPosition: "",
};

export class VectorCanvasSurface {
  readonly #host: HTMLElement;
  readonly #callbacks: VectorCanvasSurfaceCallbacks;
  readonly #scroll: HTMLDivElement;
  readonly #stage: HTMLDivElement;
  readonly #content: SVGSVGElement;
  readonly #overlay: SVGSVGElement;
  readonly #nodes = new WeakMap<HitTarget, VectorCanvasHit | null>();
  readonly #keys = new Map<string, SVGElement>();
  #state: VectorCanvasScene;
  #disposed = false;

  constructor(
    host: HTMLElement,
    state: VectorCanvasScene,
    callbacks: VectorCanvasSurfaceCallbacks = {},
  ) {
    this.#host = host;
    this.#callbacks = callbacks;
    this.#state = state;
    this.#scroll = document.createElement("div");
    this.#scroll.className = "vector-canvas-scroll";
    this.#stage = document.createElement("div");
    this.#stage.className = "vector-canvas-stage";
    this.#content = this.#svg();
    this.#overlay = this.#svg();
    Object.assign(this.#scroll.style, {
      position: "relative",
      flex: "1",
      minWidth: "0",
      minHeight: "0",
      display: "flex",
    });
    Object.assign(this.#stage.style, {
      position: "relative",
      flex: "none",
      letterSpacing: "normal",
    });
    for (const svg of [this.#content, this.#overlay])
      Object.assign(svg.style, { display: "block", outline: "none" });
    Object.assign(this.#overlay.style, { position: "absolute", inset: "0", touchAction: "none" });
    this.#stage.append(this.#content, this.#overlay);
    this.#scroll.append(this.#stage);
    host.append(this.#scroll);
    this.#wire();
    this.update(state);
  }

  update(state: VectorCanvasScene): void {
    if (this.#disposed) return;
    this.#state = state;
    const checker = (state.appearance ?? "checker") === "checker";
    this.#scroll.dataset.appearance = checker ? "checker" : "plain";
    this.#stage.dataset.appearance = checker ? "checker" : "plain";
    this.#scroll.style.alignItems = checker ? "flex-start" : "stretch";
    this.#scroll.style.justifyContent = checker ? "flex-start" : "stretch";
    Object.assign(this.#stage.style, checker ? CHECKER_STYLE : PLAIN_STYLE);
    for (const svg of [this.#content, this.#overlay])
      svg.style.shapeRendering = checker ? "geometricPrecision" : "auto";
    this.#stage.style.width = `${String(Math.max(1, finite(state.width, 1)))}px`;
    this.#stage.style.height = `${String(Math.max(1, finite(state.height, 1)))}px`;
    this.#renderTree(this.#content, vectorSvgLayer(state, state.content));
    this.#renderTree(this.#overlay, vectorSvgLayer(state, state.overlay));
  }

  command(
    action: VectorCanvasAction,
  ):
    | { readonly type: "vector-canvas-measure"; readonly bounds: VectorCanvasBounds | null }
    | { readonly type: "vector-canvas-png"; readonly bytes: Promise<Uint8Array> }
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
      bytes: this.#rasterize(source, action.scale, action.region),
    };
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#host.replaceChildren();
  }

  #svg(): SVGSVGElement {
    return document.createElementNS(SVG_NAMESPACE, "svg");
  }

  #rasterize(
    source: string,
    requestedScale: number,
    region?: VectorCanvasBounds,
  ): Promise<Uint8Array> {
    const scale = Number.isFinite(requestedScale) && requestedScale > 0 ? requestedScale : 1;
    const crop = region ?? {
      x: 0,
      y: 0,
      width: this.#state.width,
      height: this.#state.height,
    };
    const blob = new Blob([source], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    return new Promise<Uint8Array>((resolve, reject) => {
      const image = new Image();
      image.onload = async () => {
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
          const png = await new Promise<Blob>((done, fail) => {
            canvas.toBlob((blob) => {
              if (blob) done(blob);
              else fail(new Error("VectorCanvas PNG encode failed"));
            }, "image/png");
          });
          resolve(new Uint8Array(await png.arrayBuffer()));
        } catch (error) {
          // Propagate the original host/operation rejection identity, including nullable or non-Error reasons.
          // oxlint-disable-next-line typescript/prefer-promise-reject-errors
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
    const element = document.createElementNS(SVG_NAMESPACE, model.tag);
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
    this.#overlay.addEventListener("pointerdown", (event) => {
      pointer(event, "down");
    });
    this.#overlay.addEventListener("pointermove", (event) => {
      pointer(event, "move");
    });
    this.#overlay.addEventListener("pointerup", (event) => {
      pointer(event, "up");
    });
    this.#overlay.addEventListener("pointercancel", (event) => {
      pointer(event, "cancel");
    });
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
}
