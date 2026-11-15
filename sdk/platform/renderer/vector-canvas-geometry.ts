// Renderer-neutral geometry of a vector scene: where the scene sits in its
// box and which overlay handle is under a point. Pure; the Skia renderer
// and the toolkit's text field use it, and `bun test` covers it.

import type {
  VectorCanvasHit,
  VectorCanvasNode,
  VectorCanvasScene,
  VectorCanvasTransform,
} from "./vector-canvas-contract.ts";
import { vectorGeometryBounds } from "./vector-canvas-svg.ts";

/** How scene units map to the box's pixels: `scale` and then an offset, the
 *  way SVG fits a viewBox into its viewport (uniformly, centred — "xMidYMid
 *  meet"). Without a viewBox a unit is a pixel. */
export interface VectorViewTransform {
  readonly scale: number;
  /** The pixel x of scene x 0 (after scaling). */
  readonly dx: number;
  /** The pixel y of scene y 0 (after scaling). */
  readonly dy: number;
}

const finite = (value: number, fallback: number) => (Number.isFinite(value) ? value : fallback);

export function vectorViewTransform(
  state: Pick<VectorCanvasScene, "width" | "height" | "viewBox">,
): VectorViewTransform {
  const width = Math.max(1, finite(state.width, 1));
  const height = Math.max(1, finite(state.height, 1));
  const box = state.viewBox ?? { x: 0, y: 0, width, height };
  const boxWidth = Math.max(1, finite(box.width, 1));
  const boxHeight = Math.max(1, finite(box.height, 1));
  const scale = Math.min(width / boxWidth, height / boxHeight);
  return {
    scale,
    dx: (width - boxWidth * scale) / 2 - finite(box.x, 0) * scale,
    dy: (height - boxHeight * scale) / 2 - finite(box.y, 0) * scale,
  };
}

/** A box-pixel point in scene units, kept inside the viewBox (as a pointer
 *  sample is). */
export function vectorScenePoint(
  state: Pick<VectorCanvasScene, "width" | "height" | "viewBox">,
  x: number,
  y: number,
): { readonly x: number; readonly y: number } {
  const view = vectorViewTransform(state);
  const box = state.viewBox ?? { x: 0, y: 0, width: state.width, height: state.height };
  const clamp = (value: number, low: number, size: number) =>
    Math.max(low, Math.min(low + size, value));
  return {
    x: clamp((x - view.dx) / view.scale, box.x, box.width),
    y: clamp((y - view.dy) / view.scale, box.y, box.height),
  };
}

type Point = { x: number; y: number };

function requiredAt<T>(items: readonly T[], index: number, label: string): T {
  const item = items[index];
  if (item === undefined) throw new RangeError(`${label} ${String(index)} is missing`);
  return item;
}

/** A point in a transformed node's own coordinates. */
function untransform(transform: VectorCanvasTransform | undefined, point: Point): Point | null {
  if (!transform) return point;
  if (transform.type === "scale") {
    if (!transform.sx || !transform.sy) return null;
    return {
      x: (point.x - transform.x) / transform.sx,
      y: (point.y - transform.y) / transform.sy,
    };
  }
  const radians = (-transform.degrees * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const x = point.x - transform.cx;
  const y = point.y - transform.cy;
  return { x: transform.cx + x * cos - y * sin, y: transform.cy + x * sin + y * cos };
}

/** A path's outline as straight segments (each curve in 16 steps). */
export function vectorPathPolygons(node: Extract<VectorCanvasNode, { kind: "path" }>): {
  readonly rings: readonly (readonly Point[])[];
  readonly closed: boolean;
} {
  if (node.rings)
    return {
      rings: node.rings.filter((ring) => ring.length > 0).map((ring) => [...ring]),
      closed: true,
    };
  const points = node.points ?? [];
  if (!points.length) return { rings: [], closed: false };
  const first = requiredAt(points, 0, "Path point");
  const out: Point[] = [{ x: first.x, y: first.y }];
  const segments = node.closed ? points.length : points.length - 1;
  for (let index = 0; index < segments; index++) {
    const start = requiredAt(points, index, "Path point");
    const end = requiredAt(points, (index + 1) % points.length, "Path point");
    const c1 = start.handleOut ?? [start.x, start.y];
    const c2 = end.handleIn ?? [end.x, end.y];
    for (let step = 1; step <= 16; step++) {
      const t = step / 16;
      const u = 1 - t;
      out.push({
        x: u * u * u * start.x + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t * t * t * end.x,
        y: u * u * u * start.y + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t * t * t * end.y,
      });
    }
  }
  return { rings: [out], closed: !!node.closed };
}

function segmentDistance(point: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = dx * dx + dy * dy;
  const t = length
    ? Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / length))
    : 0;
  return Math.hypot(point.x - (a.x + t * dx), point.y - (a.y + t * dy));
}

function insideRings(
  rings: readonly (readonly Point[])[],
  point: Point,
  evenOdd: boolean,
): boolean {
  let winding = 0;
  let crossings = 0;
  for (const ring of rings) {
    for (let index = 0; index < ring.length; index++) {
      const a = requiredAt(ring, index, "Path ring point");
      const b = requiredAt(ring, (index + 1) % ring.length, "Path ring point");
      if (a.y <= point.y !== b.y <= point.y) {
        const x = a.x + ((point.y - a.y) * (b.x - a.x)) / (b.y - a.y);
        if (x > point.x) {
          crossings++;
          winding += b.y > a.y ? 1 : -1;
        }
      }
    }
  }
  return evenOdd ? crossings % 2 === 1 : winding !== 0;
}

/** Whether a shape's painted area (fill and stroke, as an SVG pointer target
 *  is hit) covers the point, in the shape's own coordinates. A shape with no
 *  paint is filled, as SVG fills it. */
function covers(node: VectorCanvasNode, point: Point): boolean {
  const filled = node.paint?.type !== "none";
  const half = (node.stroke?.width ?? 0) / 2;
  if (node.kind === "line") {
    return (
      !!node.stroke &&
      segmentDistance(point, { x: node.x1, y: node.y1 }, { x: node.x2, y: node.y2 }) <= half
    );
  }
  if (node.kind === "rectangle" || node.kind === "image") {
    const inset = node.kind === "image" ? 0 : half;
    const outside =
      point.x < node.x - inset ||
      point.y < node.y - inset ||
      point.x > node.x + node.width + inset ||
      point.y > node.y + node.height + inset;
    if (outside) return false;
    if (node.kind === "image" || filled) return true;
    return (
      point.x <= node.x + half ||
      point.y <= node.y + half ||
      point.x >= node.x + node.width - half ||
      point.y >= node.y + node.height - half
    );
  }
  if (node.kind === "ellipse") {
    const distance = (rx: number, ry: number) =>
      rx > 0 && ry > 0
        ? ((point.x - node.cx) / rx) ** 2 + ((point.y - node.cy) / ry) ** 2
        : Infinity;
    if (distance(node.radiusX + half, node.radiusY + half) > 1) return false;
    return filled || distance(node.radiusX - half, node.radiusY - half) >= 1;
  }
  if (node.kind === "path") {
    const { rings, closed } = vectorPathPolygons(node);
    if (filled && insideRings(rings, point, !!node.evenOdd)) return true;
    if (!half) return false;
    return rings.some((ring) =>
      ring.some(
        (a, index) =>
          (closed || index < ring.length - 1) &&
          segmentDistance(
            point,
            a,
            requiredAt(ring, (index + 1) % ring.length, "Path ring point"),
          ) <= half,
      ),
    );
  }
  return false;
}

/**
 * The overlay handle under a scene point: the topmost shape whose painted
 * area covers it decides, and its own `hit` (or the nearest group's around
 * it) is the answer — null when that shape stands for nothing, as when no
 * shape is there. Text is not a target.
 */
export function vectorHitAt(
  nodes: readonly VectorCanvasNode[],
  x: number,
  y: number,
): VectorCanvasHit | null {
  const visit = (
    list: readonly VectorCanvasNode[],
    point: Point,
    inherited: VectorCanvasHit | null,
  ): { hit: VectorCanvasHit | null } | null => {
    for (let index = list.length - 1; index >= 0; index--) {
      const node = requiredAt(list, index, "Vector node");
      const local = untransform(node.transform, point);
      if (!local) continue;
      const hit = node.hit ?? inherited;
      if (node.kind === "group") {
        const found = visit(node.children, local, hit);
        if (found) return found;
      } else if (node.kind !== "text" && covers(node, local)) return { hit };
    }
    return null;
  };
  return visit(nodes, { x, y }, null)?.hit ?? null;
}

/** The box of a shape that has no text, in its parent's coordinates before
 *  its own transform (what SVG's getBBox reports). Null for text and for an
 *  empty group. */
export function vectorShapeBounds(
  node: VectorCanvasNode,
): { x: number; y: number; width: number; height: number } | null {
  if (node.kind === "rectangle" || node.kind === "ellipse" || node.kind === "path")
    return vectorGeometryBounds(node);
  if (node.kind === "image")
    return { x: node.x, y: node.y, width: node.width, height: node.height };
  if (node.kind === "line") {
    const x = Math.min(node.x1, node.x2);
    const y = Math.min(node.y1, node.y2);
    return { x, y, width: Math.abs(node.x2 - node.x1), height: Math.abs(node.y2 - node.y1) };
  }
  return null;
}

/** The checkerboard behind a `checker` scene, in both renderers: squares of
 *  `square` px, `light` at the origin, alternating with `dark`. */
export const VECTOR_CANVAS_CHECKER = {
  square: 8,
  light: [255, 255, 255],
  dark: [221, 221, 221],
} as const;
