// Burst — boolean path operations (union / subtract / intersect / exclude).
// Built on the vendored `polygon-clipping` library, which is robust but works
// on POLYGONS, not bézier curves — so each shape is flattened to a polygon
// (rects exact, ellipses/curved paths sampled), the op runs, and the result
// rings become a single `subpaths` path. Pure + headless-testable.

import {
  union,
  intersection,
  difference,
  xor,
} from "../../vendor/polygon-clipping/polygon-clipping.mjs";
import { bbox, allocId, defaultFill, defaultStroke, polygonVertices } from "./model.ts";
import type { BurstObj, BurstDoc } from "./burst-types.ts";
import type { Geometry } from "../../vendor/polygon-clipping/polygon-clipping.mjs";

const ELLIPSE_SEGMENTS = 48; // samples around an ellipse

// Rotate a point about a center by `deg` degrees.
function rot(px: number, py: number, cx: number, cy: number, deg: number): [number, number] {
  if (!deg) return [px, py];
  const r = (deg * Math.PI) / 180;
  const cos = Math.cos(r);
  const sin = Math.sin(r);
  const dx = px - cx;
  const dy = py - cy;
  return [cx + dx * cos - dy * sin, cy + dx * sin + dy * cos];
}

export type Ring = [number, number][];

// Flatten an object to a polygon-clipping geometry (array of rings, each a
// list of [x,y]). Returns null for shapes booleans don't apply to.
export function flatten(obj: BurstObj): Ring[] | null {
  const b = bbox(obj);
  const cx = b.x + b.w / 2;
  const cy = b.y + b.h / 2;
  const r = obj.rotation || 0;
  const P = (x: number, y: number) => rot(x, y, cx, cy, r);

  if (obj.kind === "rect") {
    return [
      [
        P(obj.x, obj.y),
        P(obj.x + obj.w, obj.y),
        P(obj.x + obj.w, obj.y + obj.h),
        P(obj.x, obj.y + obj.h),
        P(obj.x, obj.y),
      ],
    ];
  }
  if (obj.kind === "ellipse") {
    const rx = obj.w / 2;
    const ry = obj.h / 2;
    const ring = [];
    for (let i = 0; i <= ELLIPSE_SEGMENTS; i++) {
      const t = (i / ELLIPSE_SEGMENTS) * Math.PI * 2;
      ring.push(P(cx + Math.cos(t) * rx, cy + Math.sin(t) * ry));
    }
    return [ring];
  }
  if (obj.kind === "polygon") {
    const verts = polygonVertices(obj).map((p) => P(p.x, p.y));
    const first = verts[0];
    if (first) verts.push(first);
    return verts.length >= 4 ? [verts] : null;
  }
  if (obj.kind === "path") {
    if (obj.subpaths) {
      return obj.subpaths.map((ring: { x: number; y: number }[]) => {
        const out = ring.map((p) => P(p.x, p.y));
        const first = out[0];
        if (first) out.push(first);
        return out;
      });
    }
    if (obj.points && obj.points.length >= 3) {
      const ring = obj.points.map((p) => P(p.x, p.y));
      const first = ring[0];
      if (!first) throw new Error("Path with three points has no first point");
      ring.push(first);
      return [ring];
    }
  }
  return null;
}

const OPS: Record<string, typeof union | undefined> = {
  union,
  subtract: difference,
  intersect: intersection,
  exclude: xor,
};

/** Is this object eligible for a boolean op (a closed, fillable shape)? */
export function canBoolean(obj: BurstObj) {
  return (
    obj.kind === "rect" ||
    obj.kind === "ellipse" ||
    obj.kind === "polygon" ||
    (obj.kind === "path" && (obj.subpaths || (obj.points && obj.points.length >= 3)))
  );
}

/**
 * Run a boolean op over `objs` (in z-order: first is the base for subtract).
 * Returns a new `subpaths` path object, or null if the inputs/result are
 * empty. Inherits the first object's fill/stroke/opacity.
 */
export function booleanOp(doc: BurstDoc, objs: BurstObj[], op: string) {
  const fn = OPS[op];
  if (!fn || objs.length < 2) return null;
  const geoms: Geometry[] = [];
  for (const obj of objs) {
    const geom = flatten(obj);
    if (geom === null) return null;
    geoms.push(geom);
  }
  const base = geoms[0];
  if (base === undefined) return null;
  let result;
  try {
    result = fn(base, ...geoms.slice(1));
  } catch {
    return null;
  }
  // result: MultiPolygon = [ Polygon[] ]; Polygon = ring[]; ring = [x,y][].
  const subpaths = [];
  for (const poly of result) {
    for (const ring of poly) {
      // Drop the duplicate closing vertex; need ≥3 distinct points.
      const pts = ring.slice(0, -1).map(([x, y]) => ({ x, y }));
      if (pts.length >= 3) subpaths.push(pts);
    }
  }
  if (!subpaths.length) return null;
  const src = objs[0];
  if (!src) throw new Error("Compound path requires at least one source object");
  return {
    id: allocId(doc),
    kind: "path",
    name: "Compound",
    x: 0,
    y: 0,
    w: 0,
    h: 0,
    rotation: 0,
    opacity: src.opacity ?? 1,
    fill: src.fill ? structuredClone(src.fill) : defaultFill(),
    stroke: src.stroke ? structuredClone(src.stroke) : defaultStroke(),
    effects: [],
    closed: true,
    subpaths,
  };
}
