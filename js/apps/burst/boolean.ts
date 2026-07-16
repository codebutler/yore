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
} from "../../../vendor/polygon-clipping/polygon-clipping.mjs";
import { bbox, allocId, defaultFill, defaultStroke } from "./model.ts";

const ELLIPSE_SEGMENTS = 48; // samples around an ellipse

// Rotate a point about a center by `deg` degrees.
function rot(px: number, py: number, cx: number, cy: number, deg: number) {
  if (!deg) return [px, py];
  const r = (deg * Math.PI) / 180;
  const cos = Math.cos(r);
  const sin = Math.sin(r);
  const dx = px - cx;
  const dy = py - cy;
  return [cx + dx * cos - dy * sin, cy + dx * sin + dy * cos];
}

// Flatten an object to a polygon-clipping geometry (array of rings, each a
// list of [x,y]). Returns null for shapes booleans don't apply to.
export function flatten(obj: { rx?: number; id?: any; kind: any; name?: any; x: any; y: any; w: any; h: any; rotation: any; opacity?: number; fill?: { type: string; color: string; }; stroke?: { color: string; width: number; align: string; cap: string; join: string; dash: any; }; effects?: any[]; subpaths?: any; points?: any; }) {
  const b = bbox(obj);
  const cx = b.x + b.w / 2;
  const cy = b.y + b.h / 2;
  const r = obj.rotation || 0;
  const P = (x: any, y: any) => rot(x, y, cx, cy, r);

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
  if (obj.kind === "path") {
    if (obj.subpaths) {
      return obj.subpaths.map((ring: any[]) => {
        const out = ring.map((p: { x: any; y: any; }) => P(p.x, p.y));
        if (out.length) out.push(out[0]);
        return out;
      });
    }
    if (obj.points?.length >= 3) {
      const ring = obj.points.map((p: { x: any; y: any; }) => P(p.x, p.y));
      ring.push(ring[0]);
      return [ring];
    }
  }
  return null;
}

const OPS = { union, subtract: difference, intersect: intersection, exclude: xor };

/** Is this object eligible for a boolean op (a closed, fillable shape)? */
export function canBoolean(obj: { rx?: number; id?: any; kind: any; name?: any; x?: any; y?: any; w?: any; h?: any; rotation?: number; opacity?: number; fill?: { type: string; color: string; }; stroke?: { color: string; width: number; align: string; cap: string; join: string; dash: any; }; effects?: any[]; subpaths?: any; points?: any; }) {
  return (
    obj.kind === "rect" ||
    obj.kind === "ellipse" ||
    (obj.kind === "path" && (obj.subpaths || obj.points?.length >= 3))
  );
}

/**
 * Run a boolean op over `objs` (in z-order: first is the base for subtract).
 * Returns a new `subpaths` path object, or null if the inputs/result are
 * empty. Inherits the first object's fill/stroke/opacity.
 */
export function booleanOp(doc: { version: number; width: number; height: number; bg: string; layers: { id: number; name: string; visible: boolean; locked: boolean; objects: any[]; }[]; styles: any[]; slices: any[]; symbols: any[]; nextId: number; }, objs: any[], op: string) {
  const fn = OPS[op];
  if (!fn || objs.length < 2) return null;
  const geoms = objs.map(flatten);
  if (geoms.some((g: any) => !g)) return null;
  let result;
  try {
    result = fn(geoms[0], ...geoms.slice(1));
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
