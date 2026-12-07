// Burst document rendering into the renderer-neutral vector scene vocabulary.
// This module contains only Burst model values. The platform renderer owns the
// lowering to a concrete drawing implementation.

import { bbox, polygonVertices, unionBox } from "./model.ts";
import type {
  BurstBox,
  BurstDoc,
  BurstEffect,
  BurstFill,
  BurstFillStop,
  BurstObj,
  BurstPathPoint,
  BurstSlice,
  BurstSnapGuide,
  BurstStroke,
  BurstSymbol,
} from "./burst-types.ts";
import { Color } from "../../sdk/gui/toolkit.ts";
import type {
  VectorCanvasEffect,
  VectorCanvasNode,
  VectorCanvasPaint,
  VectorCanvasPathPoint,
  VectorCanvasStroke,
  VectorCanvasTransform,
} from "../../sdk/platform/renderer/vector-canvas-contract.ts";
import type { VectorSurfaceBuilder } from "./vector-surface.ts";

function requiredAt<T>(values: readonly T[], index: number, label: string): T {
  const value = values[index];
  if (value === undefined) throw new RangeError(`${label} index ${String(index)} is out of range`);
  return value;
}

/** A document colour as the scene paints it. Burst stores `Color` text
 *  (`accent`, `#336699`, `#336699/#88aadd`), so a theme colour stays live and
 *  follows the accent and mode; anything else (`none`) paints nothing. */
export function sceneColor(value: string): Color {
  return Color.parse(value) ?? Color.transparent;
}

function paint(fill: BurstFill | null | undefined): VectorCanvasPaint | undefined {
  if (!fill) return undefined;
  if (fill.type === "solid") return { type: "solid", color: sceneColor(fill.color) };
  if (fill.type === "linear") {
    return {
      type: "linear-gradient",
      angle: fill.angle ?? 90,
      stops: fill.stops.map((stop: BurstFillStop) => ({
        offset: stop.offset,
        color: sceneColor(stop.color),
      })),
    };
  }
  return {
    type: "radial-gradient",
    stops: fill.stops.map((stop: BurstFillStop) => ({
      offset: stop.offset,
      color: sceneColor(stop.color),
    })),
  };
}

function stroke(value: BurstStroke | null | undefined): VectorCanvasStroke | undefined {
  if (!value || value.width <= 0) return undefined;
  return {
    color: sceneColor(value.color),
    width: value.width,
    ...(value.align === undefined ? {} : { alignment: value.align }),
    ...(value.cap === undefined ? {} : { cap: value.cap }),
    ...(value.join === undefined ? {} : { join: value.join }),
    ...(value.dash?.length ? { dash: value.dash } : {}),
  };
}

function effects(values: BurstEffect[] | undefined): readonly VectorCanvasEffect[] | undefined {
  if (!values?.length) return undefined;
  const active = values.filter((fx) => fx.enabled !== false);
  if (!active.length) return undefined;
  return active.map((effect): VectorCanvasEffect => {
    if (effect.type === "shadow") {
      return {
        type: "shadow",
        color: sceneColor(effect.color),
        blur: effect.blur,
        dx: effect.dx,
        dy: effect.dy,
        ...(effect.inner ? { inner: true } : {}),
      };
    }
    if (effect.type === "glow") {
      return { type: "glow", color: sceneColor(effect.color), blur: effect.blur };
    }
    if (effect.type === "bevel") {
      return {
        type: "bevel",
        ...(effect.mode === undefined ? {} : { mode: effect.mode }),
        depth: effect.depth,
        soft: effect.soft,
        ...(effect.angle === undefined ? {} : { angle: effect.angle }),
      };
    }
    if (effect.type === "blur") {
      return { type: "blur", amount: effect.amount };
    }
    return {
      type: "adjust",
      brightness: effect.brightness,
      ...(effect.contrast === undefined ? {} : { contrast: effect.contrast }),
      saturation: effect.saturation,
    };
  });
}

function transform(obj: BurstObj): VectorCanvasTransform | undefined {
  if (!obj.rotation) return undefined;
  const box = bbox(obj);
  return {
    type: "rotate",
    degrees: obj.rotation,
    cx: box.x + box.w / 2,
    cy: box.y + box.h / 2,
  };
}

interface ObjectStyle {
  readonly key: string;
  readonly paint?: VectorCanvasPaint;
  readonly stroke?: VectorCanvasStroke;
  readonly effects?: readonly VectorCanvasEffect[];
  readonly opacity?: number;
  readonly transform?: VectorCanvasTransform;
}

function styleFor(obj: BurstObj): ObjectStyle {
  const fill = paint(obj.fill);
  return {
    key: String(obj.id),
    ...(fill === undefined
      ? obj.kind === "text" || obj.kind === "group" || obj.kind === "instance"
        ? {}
        : { paint: { type: "none" as const } }
      : { paint: fill }),
    ...(stroke(obj.stroke) === undefined ? {} : { stroke: stroke(obj.stroke) }),
    ...(effects(obj.effects) === undefined ? {} : { effects: effects(obj.effects) }),
    ...(obj.opacity == null || obj.opacity >= 1 ? {} : { opacity: obj.opacity }),
    ...(transform(obj) === undefined ? {} : { transform: transform(obj) }),
  };
}

function pathPoints(
  points: readonly BurstPathPoint[] | undefined,
): readonly VectorCanvasPathPoint[] | undefined {
  return points?.map((point) => ({
    x: point.x,
    y: point.y,
    ...(point.h1 ? { handleIn: [point.h1[0], point.h1[1]] as [number, number] } : {}),
    ...(point.h2 ? { handleOut: [point.h2[0], point.h2[1]] as [number, number] } : {}),
  }));
}

function base<T extends VectorCanvasNode>(node: T, style: ObjectStyle): T {
  return {
    ...node,
    key: style.key,
    ...(style.paint === undefined ? {} : { paint: style.paint }),
    ...(style.stroke === undefined ? {} : { stroke: style.stroke }),
    ...(style.effects === undefined ? {} : { effects: style.effects }),
    ...(style.opacity === undefined ? {} : { opacity: style.opacity }),
    ...(style.transform === undefined ? {} : { transform: style.transform }),
  } as T;
}

function geometry(obj: BurstObj): VectorCanvasNode | null {
  const common = styleFor(obj);
  if (obj.kind === "rect") {
    return base(
      {
        kind: "rectangle",
        x: obj.x,
        y: obj.y,
        width: obj.w,
        height: obj.h,
        ...(obj.rx ? { radius: obj.rx } : {}),
      },
      common,
    );
  }
  if (obj.kind === "ellipse") {
    return base(
      {
        kind: "ellipse",
        cx: obj.x + obj.w / 2,
        cy: obj.y + obj.h / 2,
        radiusX: obj.w / 2,
        radiusY: obj.h / 2,
      },
      common,
    );
  }
  if (obj.kind === "polygon") {
    return base(
      {
        kind: "path",
        rings: [polygonVertices(obj)],
        closed: true,
      },
      common,
    );
  }
  if (obj.kind === "line") {
    return base(
      { kind: "line", x1: obj.x, y1: obj.y, x2: obj.x2 ?? obj.x, y2: obj.y2 ?? obj.y },
      common,
    );
  }
  if (obj.kind === "path") {
    return base(
      {
        kind: "path",
        points: pathPoints(obj.points),
        ...(obj.subpaths ? { rings: obj.subpaths, evenOdd: true } : {}),
        ...(obj.closed === undefined ? {} : { closed: obj.closed }),
      },
      common,
    );
  }
  if (obj.kind === "bitmap" && obj.src) {
    return base(
      { kind: "image", x: obj.x, y: obj.y, width: obj.w, height: obj.h, source: obj.src },
      common,
    );
  }
  if (obj.kind === "text") {
    // A text object is its box (x, y, w, h — what the canvas measured when
    // it was last edited): it is drawn from the box's top, anchored at the
    // edge or centre its alignment names, so measuring it gives the box back.
    const anchor = obj.align === "center" ? obj.w / 2 : obj.align === "right" ? obj.w : 0;
    return base(
      {
        kind: "text",
        x: obj.x + anchor,
        y: obj.y,
        verticalOrigin: "line-top",
        value: obj.text ?? "",
        fontFamily: obj.font ?? "sans-serif",
        fontSize: obj.size ?? 16,
        ...(obj.weight === undefined ? {} : { fontWeight: obj.weight }),
        ...(obj.align === undefined ? {} : { alignment: obj.align }),
        ...(obj.lineHeight === undefined ? {} : { lineHeight: obj.lineHeight }),
      },
      common,
    );
  }
  return null;
}

/** Build one Burst object as a semantic scene node. */
export function renderObject(
  obj: BurstObj,
  symbols: BurstSymbol[] | null = null,
): VectorCanvasNode | null {
  if (obj.kind === "instance") {
    const master = symbols?.find((symbol) => symbol.id === obj.symbolId);
    const children = master
      ? master.children
          .map((child) => renderObject(child, symbols))
          .filter((child): child is VectorCanvasNode => child !== null)
      : [];
    const style = styleFor(obj);
    return base(
      {
        kind: "group",
        children: master
          ? [
              {
                kind: "group",
                transform: {
                  type: "scale",
                  x: obj.x,
                  y: obj.y,
                  sx: master.w ? obj.w / master.w : 1,
                  sy: master.h ? obj.h / master.h : 1,
                },
                children,
              },
            ]
          : [],
      },
      style,
    );
  }
  if (obj.kind === "group") {
    const style = styleFor(obj);
    return base(
      {
        kind: "group",
        children: (obj.children ?? [])
          .map((child) => renderObject(child, symbols))
          .filter((child): child is VectorCanvasNode => child !== null),
      },
      style,
    );
  }
  return geometry(obj);
}

export interface BurstPathLike {
  readonly points?: readonly BurstPathPoint[];
  readonly subpaths?: readonly (readonly { readonly x: number; readonly y: number }[])[];
  readonly closed?: boolean;
}

/** Build path geometry for the pen preview without exposing renderer syntax. */
export function pathGeometry(obj: BurstPathLike): VectorCanvasNode {
  return {
    kind: "path",
    points: pathPoints(obj.points),
    ...(obj.subpaths ? { rings: obj.subpaths, evenOdd: true } : {}),
    ...(obj.closed === undefined ? {} : { closed: obj.closed }),
  };
}

export function renderDoc(surface: VectorSurfaceBuilder, doc: BurstDoc): void {
  const nodes: VectorCanvasNode[] = [];
  if (doc.bg)
    nodes.push({
      kind: "rectangle",
      x: 0,
      y: 0,
      width: doc.width,
      height: doc.height,
      paint: { type: "solid", color: sceneColor(doc.bg) },
    });
  for (const layer of doc.layers) {
    if (!layer.visible) continue;
    for (const obj of layer.objects) {
      const node = renderObject(obj, doc.symbols ?? null);
      if (node) nodes.push(node);
    }
  }
  surface.setContent(nodes, doc.width, doc.height);
}

export const HANDLES = ["nw", "n", "ne", "e", "se", "s", "sw", "w"] as const;
type HandleName = (typeof HANDLES)[number];

export function handlePoints(box: BurstBox): Record<HandleName, [number, number]> {
  const { x, y, w, h } = box;
  const mx = x + w / 2;
  const my = y + h / 2;
  return {
    nw: [x, y],
    n: [mx, y],
    ne: [x + w, y],
    e: [x + w, my],
    se: [x + w, y + h],
    s: [mx, y + h],
    sw: [x, y + h],
    w: [x, my],
  };
}

function outline(box: BurstBox, zoom: number, dashed: boolean): VectorCanvasNode {
  return {
    kind: "rectangle",
    x: box.x,
    y: box.y,
    width: box.w,
    height: box.h,
    paint: { type: "none" },
    stroke: {
      color: Color.hex("#1e90ff"),
      width: 1 / zoom,
      ...(dashed ? { dash: [3 / zoom, 2 / zoom] } : {}),
    },
  };
}

function appendPixelGrid(
  nodes: VectorCanvasNode[],
  doc: BurstDoc,
  zoom: number,
  showGrid: boolean,
): void {
  if (!showGrid) return;
  const step = zoom >= 4 ? 1 : zoom >= 2 ? 8 : 16;
  const maxLines = 260;
  if (doc.width / step + doc.height / step > maxLines) return;
  const color = Color.rgb(120, 140, 170).withOpacity(step === 1 ? 0.22 : 0.18);
  const width = 1 / zoom;
  for (let x = step; x < doc.width; x += step) {
    nodes.push({ kind: "line", x1: x, y1: 0, x2: x, y2: doc.height, stroke: { color, width } });
  }
  for (let y = step; y < doc.height; y += step) {
    nodes.push({ kind: "line", x1: 0, y1: y, x2: doc.width, y2: y, stroke: { color, width } });
  }
}

function appendGuides(
  nodes: VectorCanvasNode[],
  guides: readonly BurstSnapGuide[] | null | undefined,
  zoom: number,
): void {
  if (!guides?.length) return;
  const color = Color.hex("#ff2e93");
  const width = 1 / zoom;
  for (const g of guides) {
    nodes.push(
      g.axis === "x"
        ? { kind: "line", x1: g.at, y1: g.from, x2: g.at, y2: g.to, stroke: { color, width } }
        : { kind: "line", x1: g.from, y1: g.at, x2: g.to, y2: g.at, stroke: { color, width } },
    );
  }
}

export function drawPathEdit(
  surface: VectorSurfaceBuilder,
  doc: BurstDoc,
  path: BurstObj,
  zoom = 1,
  showGrid = false,
): void {
  const nodes: VectorCanvasNode[] = [];
  appendPixelGrid(nodes, doc, zoom, showGrid);
  const as = 7 / zoom;
  const hr = 4 / zoom;
  const points = path.points ?? [];
  for (let i = 0; i < points.length; i++) {
    const p = requiredAt(points, i, "Burst path point");
    for (const [which, handle] of [
      [1, p.h1],
      [2, p.h2],
    ] as const) {
      if (!handle) continue;
      nodes.push({
        kind: "line",
        x1: p.x,
        y1: p.y,
        x2: handle[0],
        y2: handle[1],
        stroke: { color: Color.hex("#1e90ff"), width: 1 / zoom },
      });
      nodes.push({
        kind: "ellipse",
        cx: handle[0],
        cy: handle[1],
        radiusX: hr,
        radiusY: hr,
        paint: { type: "solid", color: Color.hex("#1e90ff") },
        hit: { key: `${String(i)}:${String(which)}`, kind: "control", hpt: { index: i, which } },
      });
    }
    nodes.push({
      kind: "rectangle",
      x: p.x - as / 2,
      y: p.y - as / 2,
      width: as,
      height: as,
      paint: { type: "solid", color: Color.hex("#ffffff") },
      stroke: { color: Color.hex("#1e90ff"), width: 1 / zoom },
      hit: { key: String(i), kind: "anchor", anchor: i },
    });
  }
  surface.setOverlay(nodes, doc.width, doc.height);
}

export function drawSelection(
  surface: VectorSurfaceBuilder,
  doc: BurstDoc,
  objs: BurstObj[] | BurstObj | null,
  marquee: BurstBox | null = null,
  zoom = 1,
  slices: BurstSlice[] | null = null,
  guides: readonly BurstSnapGuide[] | null = null,
  showGrid = false,
): void {
  const nodes: VectorCanvasNode[] = [];
  appendPixelGrid(nodes, doc, zoom, showGrid);
  for (const s of slices ?? []) {
    nodes.push({
      kind: "rectangle",
      x: s.x,
      y: s.y,
      width: s.w,
      height: s.h,
      paint: { type: "solid", color: Color.rgb(120, 180, 90).withOpacity(0.08) },
      stroke: { color: Color.hex("#5a9e3a"), width: 1 / zoom, dash: [4 / zoom, 3 / zoom] },
    });
    nodes.push({
      kind: "text",
      x: s.x + 3 / zoom,
      y: s.y,
      value: s.name,
      fontFamily: "VT323, monospace",
      fontSize: 12 / zoom,
      paint: { type: "solid", color: Color.hex("#3f7a26") },
    });
  }
  const list = Array.isArray(objs) ? objs : objs ? [objs] : [];
  if (list.length === 1) {
    const obj = requiredAt(list, 0, "Selected Burst object");
    const box = bbox(obj);
    const children: VectorCanvasNode[] = [outline(box, zoom, true)];
    if (!obj.rotation) {
      const hs = 6 / zoom;
      for (const name of HANDLES) {
        const [x, y] = handlePoints(box)[name];
        children.push({
          kind: "rectangle",
          x: x - hs / 2,
          y: y - hs / 2,
          width: hs,
          height: hs,
          paint: { type: "solid", color: Color.hex("#ffffff") },
          stroke: { color: Color.hex("#1e90ff"), width: 1 / zoom },
          hit: { key: name, kind: "handle" },
        });
      }
    }
    const knobY = box.y - 16 / zoom;
    children.push({
      kind: "line",
      x1: box.x + box.w / 2,
      y1: box.y,
      x2: box.x + box.w / 2,
      y2: knobY,
      stroke: { color: Color.hex("#1e90ff"), width: 1 / zoom },
    });
    children.push({
      kind: "ellipse",
      cx: box.x + box.w / 2,
      cy: knobY,
      radiusX: 5 / zoom,
      radiusY: 5 / zoom,
      paint: { type: "solid", color: Color.hex("#ffffff") },
      stroke: { color: Color.hex("#1e90ff"), width: 1 / zoom },
      hit: { key: "rotate", kind: "rotate" },
    });
    nodes.push({
      kind: "group",
      children,
      ...(obj.rotation
        ? {
            transform: {
              type: "rotate",
              degrees: obj.rotation,
              cx: box.x + box.w / 2,
              cy: box.y + box.h / 2,
            },
          }
        : {}),
    });
  } else if (list.length > 1) {
    for (const obj of list) nodes.push(outline(bbox(obj), zoom, false));
    const union = unionBox(list);
    if (union) nodes.push(outline(union, zoom, true));
  }
  appendGuides(nodes, guides, zoom);
  if (marquee)
    nodes.push({
      kind: "rectangle",
      x: marquee.x,
      y: marquee.y,
      width: marquee.w,
      height: marquee.h,
      paint: { type: "solid", color: Color.rgb(30, 144, 255).withOpacity(0.12) },
      stroke: { color: Color.hex("#1e90ff"), width: 1 / zoom, dash: [2 / zoom, 2 / zoom] },
    });
  surface.setOverlay(nodes, doc.width, doc.height);
}
