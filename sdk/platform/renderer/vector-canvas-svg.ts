// A vector scene as SVG: the one encoder of `VectorCanvasState` into SVG
// elements. Pure and renderer-neutral — no DOM, no CSS — so it loads under
// `bun test`, the toolkit exports a scene with it (`VectorCanvas.exportSvg`),
// and the DOM renderer realizes the same element tree live. A second encoder
// (say, a live one and an export one) would drift; this file is both.
//
// A colour that is fixed (`#rrggbb`) is an attribute. A theme colour (a
// token, a light/dark pair, a mix) is kept as its retained paint: the DOM
// renderer puts it in the element's style, where it follows the accent and the
// mode, and `vectorCanvasSvg` writes the colour it resolves to now, after
// the element's other attributes (where the browser's serializer used to put
// it).

import { colorThemeValue } from "./color-value.ts";
import type { Color } from "../../std/color.ts";
import type { RgbColor, StyledTextState, TextRangeFormat, ThemeColor } from "./types.ts";
import type {
  VectorCanvasBounds,
  VectorCanvasEffect,
  VectorCanvasHit,
  VectorCanvasNode,
  VectorCanvasPaint,
  VectorCanvasState,
  VectorCanvasStroke,
  VectorCanvasText,
  VectorCanvasTransform,
} from "./vector-canvas-contract.ts";

export const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
export const XLINK_NAMESPACE = "http://www.w3.org/1999/xlink";

const SAFE_IMAGE = /^data:image\/(?:gif|jpe?g|png|webp|avif);base64,[a-z0-9+/]+=*$/i;

/** An image source the scene may show: a base64 `data:` image, nothing else. */
export function isSafeVectorCanvasImageSource(source: string): boolean {
  return SAFE_IMAGE.test(source);
}

/** The colour properties a scene sets, in the order an export writes them. */
export const VECTOR_COLOR_PROPERTIES = ["fill", "stroke", "stop-color", "flood-color"] as const;
export type VectorColorProperty = (typeof VECTOR_COLOR_PROPERTIES)[number];

/** One SVG element of a scene. `attributes` keep the order they were set in;
 *  `colors` are the theme colours (see the file comment). `hit` and `key`
 *  are the scene node the element draws, for hit-testing and measuring. */
export interface VectorSvgElement {
  readonly tag: string;
  readonly attributes: ReadonlyMap<string, string>;
  readonly colors: ReadonlyMap<VectorColorProperty, ThemeColor>;
  readonly children: readonly (VectorSvgElement | string)[];
  readonly hit: VectorCanvasHit | null;
  readonly key: string | null;
}

class Element implements VectorSvgElement {
  readonly attributes = new Map<string, string>();
  readonly colors = new Map<VectorColorProperty, ThemeColor>();
  readonly children: (Element | string)[] = [];
  hit: VectorCanvasHit | null = null;
  key: string | null = null;
  constructor(readonly tag: string) {}

  /** Sets an attribute, skipping a value an attribute cannot carry (a
   *  non-finite number, a control character). A set attribute keeps its
   *  place when it is set again. */
  set(name: string, value: number | string): void {
    if (typeof value === "number" && !Number.isFinite(value)) return;
    if (typeof value === "string" && Array.from(value).some((char) => char.charCodeAt(0) < 0x20))
      return;
    this.attributes.set(name, String(value));
  }

  color(name: VectorColorProperty, color: Color): void {
    const value = colorThemeValue(color);
    if ("rgb" in value) {
      this.colors.delete(name);
      this.set(name, fixedColor(value));
    } else this.paintColor(name, value);
  }

  /** A retained paint (a styled text range's colour is one already). */
  paintColor(name: VectorColorProperty, value: ThemeColor): void {
    if ("rgb" in value) {
      this.colors.delete(name);
      this.set(name, fixedColor(value));
      return;
    }
    this.attributes.delete(name);
    this.colors.set(name, value);
  }

  /** A shallow copy for a clip or mask: the attributes as they are now, no
   *  theme colours (the copy is geometry; its paint is set again). */
  clone(): Element {
    const copy = new Element(this.tag);
    for (const [name, value] of this.attributes) copy.attributes.set(name, value);
    return copy;
  }
}

/** A fixed colour as SVG tools have always read it: `#rrggbb`, or legacy
 *  `rgba()` when translucent. */
function fixedColor(value: RgbColor): string {
  const [red, green, blue] = value.rgb;
  const r = Math.round(red);
  const g = Math.round(green);
  const b = Math.round(blue);
  return value.opacity >= 1
    ? `#${[r, g, b].map((c) => c.toString(16).padStart(2, "0")).join("")}`
    : `rgba(${String(r)}, ${String(g)}, ${String(b)}, ${String(value.opacity)})`;
}

/** A resolved theme colour, the way a browser's computed style spells it. */
function resolvedColor(value: RgbColor): string {
  const [red, green, blue] = value.rgb;
  const r = Math.round(red);
  const g = Math.round(green);
  const b = Math.round(blue);
  const alpha = Math.round(value.opacity * 1000) / 1000;
  return alpha >= 1
    ? `rgb(${String(r)}, ${String(g)}, ${String(b)})`
    : `rgba(${String(r)}, ${String(g)}, ${String(b)}, ${String(alpha)})`;
}

const sanitize = (key: string): string => key.replace(/[^A-Za-z0-9_.-]/g, "-");

function finite(value: number, fallback = 0): number {
  return Number.isFinite(value) ? value : fallback;
}

function requiredAt<T>(items: readonly T[], index: number, label: string): T {
  const item = items[index];
  if (item === undefined) throw new RangeError(`${label} ${String(index)} is missing`);
  return item;
}

/** A path's SVG path data: its curves, or its straight-edged rings. */
export function vectorPathData(node: Extract<VectorCanvasNode, { kind: "path" }>): string {
  if (node.rings) {
    return node.rings
      .filter((ring) => ring.length > 0)
      .map((ring) => {
        const first = requiredAt(ring, 0, "Path ring point");
        return `M ${String(first.x)} ${String(first.y)} ${ring
          .slice(1)
          .map((point) => `L ${String(point.x)} ${String(point.y)}`)
          .join(" ")} Z`;
      })
      .join(" ");
  }
  const points = node.points ?? [];
  if (!points.length) return "";
  const first = requiredAt(points, 0, "Path point");
  let result = `M ${String(first.x)} ${String(first.y)}`;
  const segments = node.closed ? points.length : points.length - 1;
  for (let index = 0; index < segments; index++) {
    const start = requiredAt(points, index, "Path point");
    const end = requiredAt(points, (index + 1) % points.length, "Path point");
    const c1 = start.handleOut ?? [start.x, start.y];
    const c2 = end.handleIn ?? [end.x, end.y];
    result += ` C ${String(c1[0])} ${String(c1[1])} ${String(c2[0])} ${String(c2[1])} ${String(end.x)} ${String(end.y)}`;
  }
  return node.closed ? `${result} Z` : result;
}

/** The values a cubic Bézier coordinate takes at its ends and its turning
 *  points (where its derivative is zero inside the segment). */
function cubicExtremes(p0: number, p1: number, p2: number, p3: number): number[] {
  const out = [p0, p3];
  // B'(t)/3 = a t² + b t + c
  const a = -p0 + 3 * p1 - 3 * p2 + p3;
  const b = 2 * (p0 - 2 * p1 + p2);
  const c = p1 - p0;
  const at = (t: number) => {
    const u = 1 - t;
    return u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3;
  };
  const roots =
    Math.abs(a) < 1e-12
      ? Math.abs(b) < 1e-12
        ? []
        : [-c / b]
      : (() => {
          const d = b * b - 4 * a * c;
          if (d < 0) return [];
          const r = Math.sqrt(d);
          return [(-b + r) / (2 * a), (-b - r) / (2 * a)];
        })();
  for (const t of roots) if (t > 0 && t < 1) out.push(at(t));
  return out;
}

/** The box a rectangle, ellipse or path covers: for a curved path, the
 *  curve's own extent (as SVG's getBBox and objectBoundingBox take it), not
 *  its handles'. */
export function vectorGeometryBounds(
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
  if (!node.rings) {
    const curve = node.points ?? [];
    const segments = node.closed ? curve.length : curve.length - 1;
    for (let index = 0; index < segments; index++) {
      const start = requiredAt(curve, index, "Path point");
      const end = requiredAt(curve, (index + 1) % curve.length, "Path point");
      const c1 = start.handleOut ?? [start.x, start.y];
      const c2 = end.handleIn ?? [end.x, end.y];
      xs.push(...cubicExtremes(start.x, c1[0], c2[0], end.x));
      ys.push(...cubicExtremes(start.y, c1[1], c2[1], end.y));
    }
  }
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

/** A linear gradient's direction as SVG's 0–1 bounding-box coordinates. */
export function vectorLinearGradientVector(angle: number): {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
} {
  const rad = (angle * Math.PI) / 180;
  const dx = Math.cos(rad) / 2;
  const dy = Math.sin(rad) / 2;
  return { x1: 0.5 - dx, y1: 0.5 - dy, x2: 0.5 + dx, y2: 0.5 + dy };
}

/** A text's lines, each with the styled ranges that fall in it (offsets
 *  relative to the line). */
export function vectorTextLines(node: VectorCanvasText): {
  readonly text: string;
  readonly ranges: readonly {
    readonly start: number;
    readonly end: number;
    readonly format: TextRangeFormat;
  }[];
}[] {
  const ranges = node.styled?.ranges ?? [];
  let offset = 0;
  return node.value.split("\n").map((text) => {
    const start = offset;
    const end = offset + text.length;
    offset = end + 1;
    return {
      text,
      ranges: ranges
        .filter((range) => range.end > start && range.start < end)
        .map((range) => ({
          start: Math.max(0, range.start - start),
          end: Math.min(text.length, range.end - start),
          format: range.format,
        })),
    };
  });
}

class SceneBuilder {
  readonly defs = new Element("defs");

  node(node: VectorCanvasNode): Element | null {
    const tag = node.kind === "group" ? "g" : node.kind === "rectangle" ? "rect" : node.kind;
    const element = new Element(tag);
    element.hit = node.hit ?? null;
    element.key = node.key ?? null;
    if (node.kind === "rectangle") {
      element.set("x", node.x);
      element.set("y", node.y);
      element.set("width", node.width);
      element.set("height", node.height);
      if (node.radius !== undefined) {
        element.set("rx", node.radius);
        element.set("ry", node.radius);
      }
    } else if (node.kind === "ellipse") {
      element.set("cx", node.cx);
      element.set("cy", node.cy);
      element.set("rx", node.radiusX);
      element.set("ry", node.radiusY);
    } else if (node.kind === "line") {
      element.set("x1", node.x1);
      element.set("y1", node.y1);
      element.set("x2", node.x2);
      element.set("y2", node.y2);
    } else if (node.kind === "path") {
      element.set("d", vectorPathData(node));
      if (node.evenOdd) element.set("fill-rule", "evenodd");
    } else if (node.kind === "image") {
      if (!isSafeVectorCanvasImageSource(node.source)) return null;
      element.set("x", node.x);
      element.set("y", node.y);
      element.set("width", node.width);
      element.set("height", node.height);
      element.set("xlink:href", node.source);
    } else if (node.kind === "text") {
      this.#text(element, node);
    }
    if (
      (node.kind === "rectangle" || node.kind === "ellipse" || node.kind === "path") &&
      node.stroke?.alignment &&
      node.stroke.alignment !== "center"
    ) {
      return this.#alignedStroke(element, node, node.stroke);
    }
    if (node.paint) this.#paint(element, node.paint, node.key ?? "node");
    if (node.stroke) this.#stroke(element, node.stroke, node.stroke.width);
    if (node.opacity !== undefined) element.set("opacity", node.opacity);
    if (node.transform) this.#transform(element, node.transform);
    if (node.effects?.length) this.#effects(element, node.effects, node.key ?? "node");
    if (node.kind === "group") {
      for (const child of node.children) {
        const childElement = this.node(child);
        if (childElement) element.children.push(childElement);
      }
    }
    return element;
  }

  #text(element: Element, node: VectorCanvasText): void {
    const lineTop = node.verticalOrigin === "line-top";
    element.set("x", node.x);
    element.set("y", lineTop ? node.y : node.y + node.fontSize);
    element.set("font-family", node.fontFamily);
    element.set("font-size", node.fontSize);
    if (node.fontWeight !== undefined) element.set("font-weight", node.fontWeight);
    // The font's ascent edge at y: the line's top, as getBBox reports it.
    if (lineTop) element.set("dominant-baseline", "text-before-edge");
    if (node.alignment)
      element.set(
        "text-anchor",
        node.alignment === "center" ? "middle" : node.alignment === "right" ? "end" : "start",
      );
    const lines = vectorTextLines(node);
    if (lines.length === 1) {
      const line = requiredAt(lines, 0, "Vector text line");
      element.children.push(...this.#runs(line, node.fontSize));
      return;
    }
    lines.forEach((line, index) => {
      const span = new Element("tspan");
      span.set("x", node.x);
      if (index > 0) span.set("dy", node.fontSize * (node.lineHeight ?? 1.2));
      span.children.push(...this.#runs(line, node.fontSize));
      element.children.push(span);
    });
  }

  /** A line's text: plain text, with a `tspan` for each styled range. */
  #runs(line: ReturnType<typeof vectorTextLines>[number], fontSize: number): (Element | string)[] {
    const out: (Element | string)[] = [];
    let at = 0;
    for (const range of line.ranges) {
      if (range.start > at) out.push(line.text.slice(at, range.start));
      const span = new Element("tspan");
      const format = range.format;
      const weight =
        format.weight === "bold" ? 700 : format.weight === "normal" ? 400 : format.weight;
      if (weight !== undefined) span.set("font-weight", weight);
      const slant =
        format.fontStyle ??
        (format.italic === undefined ? undefined : format.italic ? "italic" : "normal");
      if (slant) span.set("font-style", slant);
      const decoration = [format.underline && "underline", format.strike && "line-through"].filter(
        Boolean,
      );
      if (decoration.length) span.set("text-decoration", decoration.join(" "));
      if (format.scale !== undefined) span.set("font-size", fontSize * format.scale);
      // A tspan takes no `opacity`: fade its fill and its outline alike, as
      // the run's opacity fades the whole run elsewhere.
      if (format.opacity !== undefined) {
        span.set("fill-opacity", format.opacity);
        span.set("stroke-opacity", format.opacity);
      }
      if (format.foreground) span.paintColor("fill", format.foreground);
      span.children.push(line.text.slice(range.start, range.end));
      out.push(span);
      at = range.end;
    }
    if (at < line.text.length || out.length === 0) out.push(line.text.slice(at));
    return out;
  }

  #stroke(element: Element, stroke: VectorCanvasStroke, width: number): void {
    element.color("stroke", stroke.color);
    element.set("stroke-width", width);
    if (stroke.cap) element.set("stroke-linecap", stroke.cap);
    if (stroke.join) element.set("stroke-linejoin", stroke.join);
    if (stroke.dash?.length) element.set("stroke-dasharray", stroke.dash.join(" "));
  }

  #transform(element: Element, transform: VectorCanvasTransform): void {
    element.set(
      "transform",
      transform.type === "rotate"
        ? `rotate(${String(transform.degrees)} ${String(transform.cx)} ${String(transform.cy)})`
        : `translate(${String(transform.x)} ${String(transform.y)}) scale(${String(transform.sx)} ${String(transform.sy)})`,
    );
  }

  /** A stroke inside or outside the edge: the fill, then the outline at
   *  twice the width clipped to the shape (inside) or masked out of it
   *  (outside). */
  #alignedStroke(
    geometry: Element,
    node: Extract<VectorCanvasNode, { kind: "rectangle" | "ellipse" | "path" }>,
    stroke: VectorCanvasStroke,
  ): Element {
    const key = sanitize(node.key ?? "node");
    const group = new Element("g");
    group.hit = node.hit ?? null;
    group.key = node.key ?? null;
    geometry.hit = null;
    geometry.key = null;
    if (node.paint) this.#paint(geometry, node.paint, `${key}-fill`);
    group.children.push(geometry);

    const outline = geometry.clone();
    outline.set("fill", "none");
    this.#stroke(outline, stroke, stroke.width * 2);
    if (stroke.alignment === "inside") {
      const clip = new Element("clipPath");
      clip.set("id", `vector-stroke-clip-${key}`);
      clip.children.push(geometry.clone());
      this.defs.children.push(clip);
      outline.set("clip-path", `url(#vector-stroke-clip-${key})`);
    } else {
      const box = vectorGeometryBounds(node);
      const pad = stroke.width + 2;
      const mask = new Element("mask");
      mask.set("id", `vector-stroke-mask-${key}`);
      const backdrop = new Element("rect");
      backdrop.set("x", box.x - pad);
      backdrop.set("y", box.y - pad);
      backdrop.set("width", box.width + pad * 2);
      backdrop.set("height", box.height + pad * 2);
      backdrop.set("fill", "white");
      mask.children.push(backdrop);
      const hole = geometry.clone();
      hole.set("fill", "black");
      mask.children.push(hole);
      this.defs.children.push(mask);
      outline.set("mask", `url(#vector-stroke-mask-${key})`);
    }
    group.children.push(outline);

    if (node.opacity !== undefined) group.set("opacity", node.opacity);
    if (node.transform) this.#transform(group, node.transform);
    if (node.effects?.length) this.#effects(group, node.effects, key);
    return group;
  }

  #paint(element: Element, paint: VectorCanvasPaint, key: string): void {
    if (paint.type === "none") {
      element.colors.delete("fill");
      element.set("fill", "none");
      return;
    }
    if (paint.type === "solid") {
      element.color("fill", paint.color);
      return;
    }
    const id = `vector-paint-${sanitize(key)}`;
    const gradient = new Element(
      paint.type === "linear-gradient" ? "linearGradient" : "radialGradient",
    );
    gradient.set("id", id);
    if (paint.type === "linear-gradient") {
      const vector = vectorLinearGradientVector(paint.angle);
      gradient.set("x1", vector.x1);
      gradient.set("y1", vector.y1);
      gradient.set("x2", vector.x2);
      gradient.set("y2", vector.y2);
    }
    for (const stop of paint.stops) {
      const child = new Element("stop");
      child.set("offset", stop.offset);
      child.color("stop-color", stop.color);
      gradient.children.push(child);
    }
    this.defs.children.push(gradient);
    element.set("fill", `url(#${id})`);
  }

  #effects(element: Element, effects: readonly VectorCanvasEffect[], key: string): void {
    const filter = new Element("filter");
    filter.set("id", `vector-effect-${sanitize(key)}`);
    filter.set("x", "-50%");
    filter.set("y", "-50%");
    filter.set("width", "200%");
    filter.set("height", "200%");
    let previous = "SourceGraphic";
    effects.forEach((effect, index) => {
      const result = `effect-${String(index)}`;
      if (effect.type === "shadow" && effect.inner) {
        const blurred = `${result}-blur`;
        const blur = new Element("feGaussianBlur");
        blur.set("in", previous);
        blur.set("stdDeviation", Math.max(0, effect.blur));
        blur.set("result", blurred);
        filter.children.push(blur);

        const shifted = `${result}-offset`;
        const offset = new Element("feOffset");
        offset.set("in", blurred);
        offset.set("dx", effect.dx);
        offset.set("dy", effect.dy);
        offset.set("result", shifted);
        filter.children.push(offset);

        const cutout = `${result}-cutout`;
        const out = new Element("feComposite");
        out.set("in", previous);
        out.set("in2", shifted);
        out.set("operator", "out");
        out.set("result", cutout);
        filter.children.push(out);

        const floodId = `${result}-flood`;
        const flood = new Element("feFlood");
        flood.color("flood-color", effect.color);
        flood.set("result", floodId);
        filter.children.push(flood);

        const tinted = `${result}-tinted`;
        const tint = new Element("feComposite");
        tint.set("in", floodId);
        tint.set("in2", cutout);
        tint.set("operator", "in");
        tint.set("result", tinted);
        filter.children.push(tint);

        const merge = new Element("feComposite");
        merge.set("in", tinted);
        merge.set("in2", previous);
        merge.set("operator", "atop");
        merge.set("result", result);
        filter.children.push(merge);
      } else if (effect.type === "shadow" || effect.type === "glow") {
        const node = new Element("feDropShadow");
        node.set("in", previous);
        node.set("dx", effect.type === "glow" ? 0 : effect.dx);
        node.set("dy", effect.type === "glow" ? 0 : effect.dy);
        node.set("stdDeviation", effect.blur);
        node.color("flood-color", effect.color);
        node.set("result", result);
        filter.children.push(node);
      } else if (effect.type === "bevel") {
        const depth = Math.max(0, effect.depth);
        const soft = Math.max(0, effect.soft);
        const rad = ((effect.angle ?? 135) * Math.PI) / 180;
        const dx = Math.round(-Math.cos(rad) * depth * 100) / 100;
        const dy = Math.round(Math.sin(rad) * depth * 100) / 100;
        const mode = effect.mode ?? "inner";
        const hiColor = "rgba(255, 255, 255, 0.7)";
        const shColor = "rgba(0, 0, 0, 0.55)";

        if (mode === "outer") {
          const hiBlur = `${result}-hi-blur`;
          const shBlur = `${result}-sh-blur`;
          const hiOff = `${result}-hi-off`;
          const shOff = `${result}-sh-off`;
          const hiFlood = `${result}-hi-flood`;
          const shFlood = `${result}-sh-flood`;
          const hiRim = `${result}-hi-rim`;
          const shRim = `${result}-sh-rim`;

          const b = new Element("feGaussianBlur");
          b.set("in", previous);
          b.set("stdDeviation", soft);
          b.set("result", hiBlur);
          filter.children.push(b);

          const off1 = new Element("feOffset");
          off1.set("in", hiBlur);
          off1.set("dx", -dx);
          off1.set("dy", -dy);
          off1.set("result", hiOff);
          filter.children.push(off1);

          const f1 = new Element("feFlood");
          f1.set("flood-color", hiColor);
          f1.set("result", hiFlood);
          filter.children.push(f1);

          const c1 = new Element("feComposite");
          c1.set("in", hiFlood);
          c1.set("in2", hiOff);
          c1.set("operator", "in");
          c1.set("result", hiRim);
          filter.children.push(c1);

          const off2 = new Element("feOffset");
          off2.set("in", hiBlur);
          off2.set("dx", dx);
          off2.set("dy", dy);
          off2.set("result", shOff);
          filter.children.push(off2);

          const f2 = new Element("feFlood");
          f2.set("flood-color", shColor);
          f2.set("result", shFlood);
          filter.children.push(f2);

          const c2 = new Element("feComposite");
          c2.set("in", shFlood);
          c2.set("in2", shOff);
          c2.set("operator", "in");
          c2.set("result", shRim);
          filter.children.push(c2);

          void shBlur;
          const merge = new Element("feMerge");
          merge.set("result", result);
          for (const input of [shRim, hiRim, previous]) {
            const m = new Element("feMergeNode");
            m.set("in", input);
            merge.children.push(m);
          }
          filter.children.push(merge);
        } else {
          const inset = mode === "inset";
          const hiDx = inset ? -dx : dx;
          const hiDy = inset ? -dy : dy;
          const shDx = -hiDx;
          const shDy = -hiDy;

          const blurred = `${result}-blur`;
          const b = new Element("feGaussianBlur");
          b.set("in", previous);
          b.set("stdDeviation", soft);
          b.set("result", blurred);
          filter.children.push(b);

          const makeRim = (tag: string, odx: number, ody: number, fill: string): string => {
            const offId = `${result}-${tag}-off`;
            const off = new Element("feOffset");
            off.set("in", blurred);
            off.set("dx", odx);
            off.set("dy", ody);
            off.set("result", offId);
            filter.children.push(off);

            const cutId = `${result}-${tag}-cut`;
            const cut = new Element("feComposite");
            cut.set("in", previous);
            cut.set("in2", offId);
            cut.set("operator", "out");
            cut.set("result", cutId);
            filter.children.push(cut);

            const flId = `${result}-${tag}-flood`;
            const fl = new Element("feFlood");
            fl.set("flood-color", fill);
            fl.set("result", flId);
            filter.children.push(fl);

            const rimId = `${result}-${tag}-rim`;
            const rim = new Element("feComposite");
            rim.set("in", flId);
            rim.set("in2", cutId);
            rim.set("operator", "in");
            rim.set("result", rimId);
            filter.children.push(rim);
            return rimId;
          };

          const hiRim = makeRim("hi", hiDx, hiDy, hiColor);
          const shRim = makeRim("sh", shDx, shDy, shColor);

          const withHi = `${result}-with-hi`;
          const c1 = new Element("feComposite");
          c1.set("in", hiRim);
          c1.set("in2", previous);
          c1.set("operator", "atop");
          c1.set("result", withHi);
          filter.children.push(c1);

          const c2 = new Element("feComposite");
          c2.set("in", shRim);
          c2.set("in2", withHi);
          c2.set("operator", "atop");
          c2.set("result", result);
          filter.children.push(c2);
        }
      } else if (effect.type === "blur") {
        const node = new Element("feGaussianBlur");
        node.set("in", previous);
        node.set("stdDeviation", effect.amount);
        node.set("result", result);
        filter.children.push(node);
      } else {
        const saturation = new Element("feColorMatrix");
        const saturationResult = `${result}-saturation`;
        saturation.set("in", previous);
        saturation.set("type", "saturate");
        saturation.set("values", effect.saturation);
        saturation.set("result", saturationResult);
        filter.children.push(saturation);
        const brightness = new Element("feComponentTransfer");
        brightness.set("in", saturationResult);
        brightness.set("result", result);
        const contrast = effect.contrast ?? 1;
        const slope = Math.round(effect.brightness * contrast * 10000) / 10000;
        const intercept = Math.round(0.5 * (1 - contrast) * 10000) / 10000;
        for (const channel of ["R", "G", "B"] as const) {
          const transfer = new Element(`feFunc${channel}`);
          transfer.set("type", "linear");
          transfer.set("slope", slope);
          if (contrast !== 1) transfer.set("intercept", intercept);
          brightness.children.push(transfer);
        }
        filter.children.push(brightness);
      }
      previous = result;
    });
    this.defs.children.push(filter);
    element.set("filter", `url(#${String(filter.attributes.get("id"))})`);
  }
}

/**
 * One layer of a scene (its artwork or its overlay) as an `<svg>` element:
 * sized and given its viewBox from the scene, `<defs>` first, then the shapes.
 */
export function vectorSvgLayer(
  state: Pick<VectorCanvasState, "width" | "height" | "viewBox">,
  nodes: readonly VectorCanvasNode[],
): VectorSvgElement {
  const svg = new Element("svg");
  svg.set("tabindex", "-1");
  svg.set("width", String(Math.max(1, finite(state.width, 1))));
  svg.set("height", String(Math.max(1, finite(state.height, 1))));
  const viewBox = state.viewBox ?? { x: 0, y: 0, width: state.width, height: state.height };
  svg.set(
    "viewBox",
    `${String(finite(viewBox.x))} ${String(finite(viewBox.y))} ${String(Math.max(1, finite(viewBox.width, 1)))} ${String(Math.max(1, finite(viewBox.height, 1)))}`,
  );
  const builder = new SceneBuilder();
  svg.children.push(builder.defs);
  for (const node of nodes) {
    const element = builder.node(node);
    if (element) svg.children.push(element);
  }
  return svg;
}

const escapeText = (text: string): string =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const escapeAttribute = (text: string): string => escapeText(text).replace(/"/g, "&quot;");

function serializeElement(
  element: VectorSvgElement,
  resolve: (color: ThemeColor) => RgbColor,
): string {
  let attributes = "";
  for (const [name, value] of element.attributes)
    attributes += ` ${name}="${escapeAttribute(value)}"`;
  for (const name of VECTOR_COLOR_PROPERTIES) {
    const color = element.colors.get(name);
    if (color) attributes += ` ${name}="${resolvedColor(resolve(color))}"`;
  }
  if (!element.children.length) return `<${element.tag}${attributes}/>`;
  const body = element.children
    .map((child) =>
      typeof child === "string" ? escapeText(child) : serializeElement(child, resolve),
    )
    .join("");
  return `<${element.tag}${attributes}>${body}</${element.tag}>`;
}

/**
 * A scene's artwork as a standalone SVG document. Theme colours are written
 * as `resolve` says they paint now, so the file stands on its own. The
 * overlay is never written.
 */
export function vectorCanvasSvg(
  state: Pick<VectorCanvasState, "width" | "height" | "viewBox" | "content">,
  resolve: (color: ThemeColor) => RgbColor,
): string {
  const layer = vectorSvgLayer(state, state.content) as Element;
  layer.set("xmlns", SVG_NAMESPACE);
  layer.set("xmlns:xlink", XLINK_NAMESPACE);
  return `<?xml version="1.0" encoding="UTF-8"?>\n${serializeElement(layer, resolve)}`;
}

/** Styled text the scene can draw: the range formats SVG and Skia both
 *  carry. A link, an inline icon, a background or chip, a font role or a
 *  baseline shift is refused (they have no place in a drawing). */
export function vectorTextStyleIssue(styled: StyledTextState | undefined): string | null {
  if (!styled) return null;
  if (styled.links.length) return "links";
  for (const range of styled.ranges) {
    if (range.icon !== undefined) return "inline icons";
    const format = range.format;
    if (format.background !== undefined || format.chip) return "backgrounds";
    if (format.family !== undefined) return "font roles";
    if (format.baseline !== undefined) return "raised or lowered text";
    if (format.underlineStyle === "dotted") return "dotted underlines";
  }
  return null;
}
