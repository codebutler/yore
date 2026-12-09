// Burst — pure scene-graph core. NO DOM, storage, or network imports: this
// module must load cleanly headless so the geometry + document plumbing is
// unit-tested with `bun test` (see model.test.js). Everything that touches
// the SVG/canvas/VFS lives in the sibling DOM modules.
//
// The document is a plain JSON-able object (see SPEC.md §3). Phase 0 only
// needs the container: create a blank doc, allocate object ids, and compute
// an object's bounding box / pixel-snap. Shapes/tools land in later phases.
//
import type {
  BurstBox,
  BurstDoc,
  BurstEffect,
  BurstFill,
  BurstId,
  BurstObj,
  BurstPathPoint,
  BurstSlice,
  BurstSnapGuide,
  BurstStroke,
  BurstStyle,
  BurstLayer,
  BurstSymbol,
} from "./burst-types.ts";

export type {
  BurstBox,
  BurstDoc,
  BurstEffect,
  BurstFill,
  BurstId,
  BurstObj,
  BurstPathPoint,
  BurstSlice,
  BurstSnapGuide,
  BurstStroke,
  BurstStyle,
  BurstLayer,
  BurstSymbol,
};

export const DOC_VERSION = 1;

export const DEFAULT_WIDTH = 480;
/** The document size the Artboard's handles and the Width/Height rows allow. */
export const DOC_MIN_SIZE = 16;
export const DOC_MAX_SIZE = 8192;

function requiredAt<T>(values: readonly T[], index: number, label: string): T {
  const value = values[index];
  if (value === undefined) throw new RangeError(`${label} index ${String(index)} is out of range`);
  return value;
}

export function clampDocSize(n: number): number {
  return Math.max(DOC_MIN_SIZE, Math.min(DOC_MAX_SIZE, Math.round(n)));
}
export const DEFAULT_HEIGHT = 360;

/**
 * A fresh, empty document with one default layer.
 * @param {number} [w]
 * @param {number} [h]
 */
export function newDoc(w: number = DEFAULT_WIDTH, h: number = DEFAULT_HEIGHT): BurstDoc {
  return {
    version: DOC_VERSION,
    width: Math.max(1, Math.round(w)),
    height: Math.max(1, Math.round(h)),
    bg: "#ffffff",
    layers: [{ id: 1, name: "Layer 1", visible: true, locked: false, objects: [] }],
    styles: [],
    slices: [], // named export regions (web-graphics slices)
    symbols: [], // reusable master definitions (instances reference these)
    nextId: 2, // ids 1.. ; layer took 1
  };
}

// ── Symbols ───────────────────────────────────────────────────────────
// A symbol is a master { id, name, w, h, children } in symbol-local coords
// (origin 0,0). An instance object references it by symbolId and renders the
// master scaled into its box — so editing the master updates every instance.

/**
 * Turn the given top-level objects into a symbol master + a single instance
 * that replaces them. Returns { symbol, instance }; the caller removes the
 * originals and adds the instance.
 */
export function createSymbolFromSelection(doc: BurstDoc, objs: BurstObj[], name: string) {
  if (!objs.length) return null;
  const box = unionBox(objs);
  if (!box) return null;
  const children = objs.map((o: BurstObj) => {
    const clone = structuredClone(o);
    moveObj(clone, -box.x, -box.y); // normalize to the symbol's origin
    return clone;
  });
  if (!Array.isArray(doc.symbols)) doc.symbols = [];
  const symbol: BurstSymbol = {
    id: allocId(doc),
    name: name || `Symbol ${String(doc.symbols.length + 1)}`,
    w: box.w,
    h: box.h,
    children,
  };
  doc.symbols.push(symbol);
  const instance = createInstance(doc, symbol.id, box.x, box.y, box.w, box.h);
  instance.name = symbol.name;
  return { symbol, instance };
}

/** A placed instance of a symbol (behaves like a box for move/resize). */
export function createInstance(
  doc: BurstDoc,
  symbolId: BurstId,
  x: number,
  y: number,
  w: number,
  h: number,
): BurstObj {
  return {
    id: allocId(doc),
    kind: "instance",
    name: "Instance",
    symbolId,
    x,
    y,
    w,
    h,
    rotation: 0,
    opacity: 1,
    fill: null,
    stroke: null,
    effects: [],
  };
}

export function findSymbol(doc: BurstDoc, symbolId: BurstId): BurstSymbol | null {
  return (doc.symbols || []).find((s: BurstSymbol) => s.id === symbolId) || null;
}

/** Recompute a symbol's box from its children (after a master edit). */
export function syncSymbolBox(symbol: BurstSymbol) {
  const b = unionBox(symbol.children);
  symbol.w = b ? b.x + b.w : 0; // children are origin-anchored; extent from 0
  symbol.h = b ? b.y + b.h : 0;
}

// ── Slices ────────────────────────────────────────────────────────────
// Named export rectangles (Fireworks slices). They are NOT part of the
// rendered document — they're guides + per-region PNG export targets.

export function addSlice(doc: BurstDoc, rect: BurstBox, name: string): BurstSlice {
  if (!Array.isArray(doc.slices)) doc.slices = [];
  const id = allocId(doc);
  const slice: BurstSlice = {
    id,
    name: name || `Slice ${String(doc.slices.length + 1)}`,
    x: Math.round(rect.x),
    y: Math.round(rect.y),
    w: Math.round(rect.w),
    h: Math.round(rect.h),
  };
  doc.slices.push(slice);
  return slice;
}

export function removeSlice(doc: BurstDoc, sliceId: BurstId): boolean {
  if (!Array.isArray(doc.slices)) return false;
  const i = doc.slices.findIndex((s: BurstSlice) => s.id === sliceId);
  if (i < 0) return false;
  doc.slices.splice(i, 1);
  return true;
}

/** Allocate and reserve the next monotonic object id, mutating `doc`. */
export function allocId(doc: BurstDoc): number {
  const id = doc.nextId || 1;
  doc.nextId = id + 1;
  return id;
}

/** Every object across every layer, bottom-to-top. */
export function allObjects(doc: BurstDoc): BurstObj[] {
  const out: BurstObj[] = [];
  for (const layer of doc.layers) walk(layer.objects, out);
  return out;
}

function walk(objects: BurstObj[], out: BurstObj[]) {
  for (const obj of objects) {
    out.push(obj);
    if (obj.kind === "group" && Array.isArray(obj.children)) walk(obj.children, out);
  }
}

/**
 * Axis-aligned bounding box of an object in document coordinates, ignoring
 * rotation (a rotation-aware box is a later-phase concern). Returns
 * { x, y, w, h }.
 */
export function bbox(obj: BurstObj): BurstBox {
  if (obj.kind === "line") {
    const x2 = obj.x2 ?? obj.x;
    const y2 = obj.y2 ?? obj.y;
    const x = Math.min(obj.x, x2);
    const y = Math.min(obj.y, y2);
    return { x, y, w: Math.abs(x2 - obj.x), h: Math.abs(y2 - obj.y) };
  }
  if (obj.kind === "path") {
    const pts = obj.subpaths ? obj.subpaths.flat() : obj.points;
    if (pts?.length) {
      let x1 = Infinity;
      let y1 = Infinity;
      let x2 = -Infinity;
      let y2 = -Infinity;
      for (const p of pts) {
        if (p.x < x1) x1 = p.x;
        if (p.y < y1) y1 = p.y;
        if (p.x > x2) x2 = p.x;
        if (p.y > y2) y2 = p.y;
      }
      return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
    }
  }
  if (obj.kind === "group" && obj.children?.length) {
    return unionBox(obj.children) || { x: obj.x, y: obj.y, w: 0, h: 0 };
  }
  return { x: obj.x, y: obj.y, w: obj.w, h: obj.h };
}

/** Union of several objects' boxes, or null for an empty list. */
export function unionBox(objs: BurstObj[]): BurstBox | null {
  let box: BurstBox | null = null;
  for (const obj of objs) {
    const b = bbox(obj);
    if (!box) {
      box = { ...b };
      continue;
    }
    const x1 = Math.min(box.x, b.x);
    const y1 = Math.min(box.y, b.y);
    const x2 = Math.max(box.x + box.w, b.x + b.w);
    const y2 = Math.max(box.y + box.h, b.y + b.h);
    box = { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
  }
  return box;
}

/** Snap a coordinate to the integer pixel grid (the Fireworks crisp look). */
export function snapPx(v: number) {
  return Math.round(v);
}

/**
 * Point-in-box hit test in document coordinates. `pad` widens the box (e.g.
 * for fat-finger / stroke tolerance).
 */
export function hitBox(box: BurstBox, px: number, py: number, pad = 0) {
  return (
    px >= box.x - pad && px <= box.x + box.w + pad && py >= box.y - pad && py <= box.y + box.h + pad
  );
}

// ── Shape construction ────────────────────────────────────────────────
// Phase 1 ships rect / ellipse / line with a solid fill + stroke. Each
// factory allocates an id from `doc` and stamps the shared Base fields.

export function defaultFill(): BurstFill {
  return { type: "solid", color: "#4a90d9" };
}
export function defaultStroke(): BurstStroke {
  return {
    color: "#1f3a5f",
    width: 1,
    align: "center",
    cap: "butt",
    join: "miter",
    dash: null,
  };
}

function base(
  doc: BurstDoc,
  kind: string,
  x: number,
  y: number,
  w: number,
  h: number,
  name: string,
): BurstObj & { id: number } {
  return {
    id: allocId(doc),
    kind,
    name: name || kind,
    x,
    y,
    w,
    h,
    rotation: 0,
    opacity: 1,
    fill: defaultFill(),
    stroke: defaultStroke(),
    effects: [],
  };
}

/** Rect from a normalized box (rx = corner radius). */
export function createRect(doc: BurstDoc, x: number, y: number, w: number, h: number, rx = 0) {
  return { ...base(doc, "rect", x, y, w, h, "Rectangle"), rx };
}

export function createEllipse(doc: BurstDoc, x: number, y: number, w: number, h: number) {
  return base(doc, "ellipse", x, y, w, h, "Ellipse");
}

/** Regular polygon or star (Fireworks Auto Shape). Non-destructively editable
 *  via `sides` (3..24), `star` (boolean), and `innerRatio` (0.1..0.95). */
export function createPolygon(
  doc: BurstDoc,
  x: number,
  y: number,
  w: number,
  h: number,
  sides = 5,
  star = true,
  innerRatio = 0.45,
) {
  const clampedSides = Math.max(3, Math.min(24, Math.round(sides)));
  const obj = base(doc, "polygon", x, y, w, h, star ? "Star" : "Polygon");
  obj.sides = clampedSides;
  obj.star = star;
  obj.innerRatio = Math.max(0.1, Math.min(0.95, innerRatio));
  return obj;
}

/** Compute the closed vertex ring for a `polygon` (regular polygon or star)
 *  in document coordinates. */
export function polygonVertices(obj: BurstObj): { x: number; y: number }[] {
  const sides = Math.max(3, Math.min(24, Math.round(obj.sides ?? 5)));
  const star = obj.star ?? false;
  const inner = Math.max(0.1, Math.min(0.95, obj.innerRatio ?? 0.45));
  const cx = obj.x + obj.w / 2;
  const cy = obj.y + obj.h / 2;
  const rx = obj.w / 2;
  const ry = obj.h / 2;
  const count = star ? sides * 2 : sides;
  const pts: { x: number; y: number }[] = [];
  for (let i = 0; i < count; i++) {
    const angle = -Math.PI / 2 + (i * Math.PI * 2) / count;
    const scale = star && i % 2 === 1 ? inner : 1;
    pts.push({
      x: cx + Math.cos(angle) * rx * scale,
      y: cy + Math.sin(angle) * ry * scale,
    });
  }
  return pts;
}

/** Line is stored by its two endpoints; x/y/w/h mirror the bbox for Base. */
export function createLine(doc: BurstDoc, x1: number, y1: number, x2: number, y2: number) {
  const x = Math.min(x1, x2);
  const y = Math.min(y1, y2);
  const obj = base(doc, "line", x, y, Math.abs(x2 - x1), Math.abs(y2 - y1), "Line");
  obj.x = x1;
  obj.y = y1;
  obj.x2 = x2;
  obj.y2 = y2;
  obj.fill = null; // lines have no fill
  return obj;
}

/**
 * Polyline/closed path from a list of {x,y} anchor points (the pen tool).
 * Each anchor is { x, y, h1?: [x,y], h2?: [x,y] } where h1 is the incoming
 * control point and h2 the outgoing one (absolute coords). Anchors with no
 * handles render as straight segments; with handles, as cubic béziers.
 */
export function createPath(doc: BurstDoc, points: BurstPathPoint[], closed = false) {
  const obj = base(doc, "path", 0, 0, 0, 0, "Path");
  obj.points = points.map((p: BurstPathPoint) => {
    const a: BurstPathPoint = { x: p.x, y: p.y };
    if (p.h1) {
      const [x, y] = p.h1;
      a.h1 = [x, y];
    }
    if (p.h2) {
      const [x, y] = p.h2;
      a.h2 = [x, y];
    }
    return a;
  });
  obj.closed = closed;
  if (!closed) obj.fill = null;
  syncPathBox(obj);
  return obj;
}

// Keep the Base x/y/w/h fields in sync with a path's points so generic box
// consumers (status, layers) stay correct.
export function syncPathBox(obj: BurstObj) {
  const b = bbox(obj);
  obj.x = b.x;
  obj.y = b.y;
  obj.w = b.w;
  obj.h = b.h;
}

/**
 * Text object. `w`/`h` are an initial estimate; the editor measures the
 * rendered box and writes back the real extent.
 */
export function createText(doc: BurstDoc, x: number, y: number, text: string, size = 18) {
  const len = text.length;
  const obj = base(doc, "text", x, y, Math.max(20, len * size * 0.6), size * 1.3, "Text");
  obj.text = text;
  obj.font = "VT323, monospace";
  obj.size = size;
  obj.weight = 400;
  obj.align = "left";
  obj.lineHeight = 1.3;
  obj.fill = { type: "solid", color: "#1f3a5f" };
  obj.stroke = null;
  return obj;
}

/** Embedded bitmap (data: URL src). The only raster citizen in Burst. */
export function createBitmap(
  doc: BurstDoc,
  x: number,
  y: number,
  w: number,
  h: number,
  src: string,
) {
  const obj = base(doc, "bitmap", x, y, w, h, "Image");
  obj.src = src;
  obj.fill = null;
  obj.stroke = null;
  return obj;
}

/** Normalize a drag (start → current) into a positive-extent box. */
export function normalizeBox(x0: number, y0: number, x1: number, y1: number): BurstBox {
  return {
    x: Math.min(x0, x1),
    y: Math.min(y0, y1),
    w: Math.abs(x1 - x0),
    h: Math.abs(y1 - y0),
  };
}

// ── Layer / object mutation ───────────────────────────────────────────

/** Append an object to the top of the given layer (default: first layer). */
export function addObject(doc: BurstDoc, obj: BurstObj, layerIndex = 0) {
  const layer = doc.layers[layerIndex] || doc.layers[0];
  if (!layer) throw new RangeError("A Burst document must contain a layer before adding objects");
  layer.objects.push(obj);
  return obj;
}

/** Find an object (and its containing array + index) by id. Searches inside
 *  groups too so Subselect can inspect/edit group members while keeping the
 *  parent chain available for `syncAncestors`. */
export function findById(doc: BurstDoc, id: BurstId) {
  for (const layer of doc.layers) {
    const found = findInList(layer.objects, id, layer, []);
    if (found) return found;
  }
  return null;
}

function findInList(
  list: BurstObj[],
  id: BurstId,
  layer: BurstLayer,
  parents: BurstObj[],
): {
  obj: BurstObj;
  list: BurstObj[];
  index: number;
  layer: BurstLayer;
  parents: BurstObj[];
} | null {
  for (let i = 0; i < list.length; i++) {
    const obj = list[i];
    if (!obj) continue;
    if (obj.id === id) return { obj, list, index: i, layer, parents };
    if (obj.kind === "group" && obj.children?.length) {
      const nested = findInList(obj.children, id, layer, [...parents, obj]);
      if (nested) return nested;
    }
  }
  return null;
}

/** Recompute bounding boxes of every enclosing group (innermost outward). */
export function syncAncestors(parents: readonly BurstObj[]): void {
  for (let i = parents.length - 1; i >= 0; i--) {
    const parent = parents[i];
    if (parent?.kind === "group") syncGroupBox(parent);
  }
}

/** Remove an object by id; returns true if removed (syncs parent group boxes). */
export function removeById(doc: BurstDoc, id: BurstId) {
  const found = findById(doc, id);
  if (!found) return false;
  found.list.splice(found.index, 1);
  syncAncestors(found.parents);
  return true;
}

/**
 * Topmost object whose bbox contains the point, searched front-to-back
 * across visible, unlocked layers. Returns the object or null.
 */
export function topmostAt(doc: BurstDoc, px: number, py: number, pad = 0) {
  for (let li = doc.layers.length - 1; li >= 0; li--) {
    const layer = requiredAt(doc.layers, li, "Burst layer");
    if (!layer.visible || layer.locked) continue;
    for (let i = layer.objects.length - 1; i >= 0; i--) {
      const obj = requiredAt(layer.objects, i, "Burst object");
      if (hitBox(bbox(obj), px, py, obj.kind === "line" ? Math.max(pad, 4) : pad)) return obj;
    }
  }
  return null;
}

/** Deepest hit at `(px, py)` (descends into groups for Subselect and Eyedropper).
 *  When `includeLocked` is true (Eyedropper), locked visible layers are sampled too. */
export function topmostDeepAt(
  doc: BurstDoc,
  px: number,
  py: number,
  pad = 0,
  includeLocked = false,
): BurstObj | null {
  const hitList = (list: BurstObj[]): BurstObj | null => {
    for (let i = list.length - 1; i >= 0; i--) {
      const obj = list[i];
      if (!obj) continue;
      if (obj.kind === "group" && obj.children?.length) {
        const inner = hitList(obj.children);
        if (inner) return inner;
      } else if (hitBox(bbox(obj), px, py, obj.kind === "line" ? Math.max(pad, 4) : pad)) {
        return obj;
      }
    }
    return null;
  };
  for (let li = doc.layers.length - 1; li >= 0; li--) {
    const layer = requiredAt(doc.layers, li, "Burst layer");
    if (!layer.visible || (!includeLocked && layer.locked)) continue;
    const hit = hitList(layer.objects);
    if (hit) return hit;
  }
  return null;
}

/** Extract a representative colour from an object (solid fill, first gradient stop,
 *  or stroke colour when unfilled). */
export function objectRepresentativeColor(obj: BurstObj): string | null {
  if (obj.fill) {
    if (obj.fill.type === "solid") return obj.fill.color;
    const first = obj.fill.stops[0]?.color;
    if (first) return first;
  }
  if (obj.stroke && obj.stroke.width > 0) return obj.stroke.color;
  return null;
}

/** Sample a colour at document coordinates `(px, py)` for the Eyedropper tool.
 *  Checks the topmost visible object (descending into groups and symbol masters),
 *  falling back to the document background colour. */
export function sampleColorAt(
  doc: BurstDoc,
  px: number,
  py: number,
): { color: string; source: string } | null {
  const hit = topmostDeepAt(doc, px, py, 2, true);
  if (hit) {
    if (hit.kind === "instance" && hit.symbolId != null) {
      const sym = findSymbol(doc, hit.symbolId);
      if (sym) {
        for (let i = sym.children.length - 1; i >= 0; i--) {
          const child = sym.children[i];
          const color = child ? objectRepresentativeColor(child) : null;
          if (color) return { color, source: objectStepName(hit) };
        }
      }
    }
    const color = objectRepresentativeColor(hit);
    if (color) return { color, source: objectStepName(hit) };
  }
  if (doc.bg) return { color: doc.bg, source: "Canvas" };
  return null;
}

/** Deep-clone an object (and any nested group children) with fresh ids from `doc`,
 *  shifted by `(dx, dy)`. */
export function cloneObject(doc: BurstDoc, obj: BurstObj, dx = 0, dy = 0): BurstObj {
  const clone = structuredClone(obj);
  const reid = (node: BurstObj) => {
    node.id = allocId(doc);
    if (node.kind === "group" && node.children) {
      for (const child of node.children) reid(child);
    }
  };
  reid(clone);
  if (dx || dy) moveObj(clone, dx, dy);
  return clone;
}

/** Flip objects horizontally (`"h"`) or vertically (`"v"`) about their shared union centre. */
export function flipObjects(objs: BurstObj[], axis: "h" | "v"): void {
  const u = unionBox(objs);
  if (!u) return;
  const cx = u.x + u.w / 2;
  const cy = u.y + u.h / 2;
  const flipX = (x: number) => 2 * cx - x;
  const flipY = (y: number) => 2 * cy - y;
  const flipOne = (obj: BurstObj) => {
    if (obj.kind === "line") {
      if (axis === "h") {
        obj.x = flipX(obj.x);
        obj.x2 = flipX(obj.x2 ?? obj.x);
      } else {
        obj.y = flipY(obj.y);
        obj.y2 = flipY(obj.y2 ?? obj.y);
      }
      return;
    }
    if (obj.kind === "path") {
      if (obj.subpaths) {
        for (const ring of obj.subpaths)
          for (const p of ring) {
            if (axis === "h") p.x = flipX(p.x);
            else p.y = flipY(p.y);
          }
      } else {
        for (const p of obj.points || []) {
          if (axis === "h") {
            p.x = flipX(p.x);
            if (p.h1) p.h1 = [flipX(p.h1[0]), p.h1[1]];
            if (p.h2) p.h2 = [flipX(p.h2[0]), p.h2[1]];
          } else {
            p.y = flipY(p.y);
            if (p.h1) p.h1 = [p.h1[0], flipY(p.h1[1])];
            if (p.h2) p.h2 = [p.h2[0], flipY(p.h2[1])];
          }
        }
      }
      syncPathBox(obj);
      return;
    }
    if (obj.kind === "group") {
      for (const c of obj.children || []) flipOne(c);
      syncGroupBox(obj);
      return;
    }
    if (axis === "h") obj.x = flipX(obj.x + obj.w);
    else obj.y = flipY(obj.y + obj.h);
    if (obj.rotation) obj.rotation = (360 - (obj.rotation % 360)) % 360;
  };
  for (const obj of objs) flipOne(obj);
}

/** Shift-constrained box from `(originX, originY)` to `(x, y)` (square / circle). */
export function constrainBox(originX: number, originY: number, x: number, y: number): BurstBox {
  const dx = x - originX;
  const dy = y - originY;
  const side = Math.max(Math.abs(dx), Math.abs(dy));
  const sx = dx < 0 ? -side : side;
  const sy = dy < 0 ? -side : side;
  return normalizeBox(originX, originY, originX + sx, originY + sy);
}

/** Shift-constrained line endpoint snapped to 45-degree increments. */
export function constrainLineAngle(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): { x: number; y: number } {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = Math.hypot(dx, dy);
  if (!len) return { x: x0, y: y0 };
  const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
  return { x: x0 + Math.cos(angle) * len, y: y0 + Math.sin(angle) * len };
}

/** Preserve `startBox`'s aspect ratio while dragging a corner resize handle. */
export function constrainResizeBox(startBox: BurstBox, handle: string, box: BurstBox): BurstBox {
  if (handle.length < 2 || startBox.w <= 0 || startBox.h <= 0) return box;
  const ratio = startBox.w / startBox.h;
  let w = box.w;
  let h = box.h;
  if (w / Math.max(1e-6, h) > ratio) h = w / ratio;
  else w = h * ratio;
  const x = handle.includes("w") ? startBox.x + startBox.w - w : startBox.x;
  const y = handle.includes("n") ? startBox.y + startBox.h - h : startBox.y;
  return { x, y, w, h };
}

/** Smart alignment guides when moving objects: snaps the moving selection's
 *  edges and centre to the canvas edges/centre and to visible sibling objects'
 *  edges/centres within `threshold` scene units. */
export function computeSnapGuides(
  doc: BurstDoc,
  movingIds: ReadonlySet<BurstId>,
  box: BurstBox,
  threshold = 5,
): { dx: number; dy: number; guides: BurstSnapGuide[] } {
  const xTargets: { pos: number; from: number; to: number }[] = [
    { pos: 0, from: 0, to: doc.height },
    { pos: doc.width / 2, from: 0, to: doc.height },
    { pos: doc.width, from: 0, to: doc.height },
  ];
  const yTargets: { pos: number; from: number; to: number }[] = [
    { pos: 0, from: 0, to: doc.width },
    { pos: doc.height / 2, from: 0, to: doc.width },
    { pos: doc.height, from: 0, to: doc.width },
  ];
  for (const layer of doc.layers) {
    if (!layer.visible) continue;
    for (const obj of layer.objects) {
      if (movingIds.has(obj.id)) continue;
      const b = bbox(obj);
      const yFrom = Math.min(b.y, box.y);
      const yTo = Math.max(b.y + b.h, box.y + box.h);
      xTargets.push(
        { pos: b.x, from: yFrom, to: yTo },
        { pos: b.x + b.w / 2, from: yFrom, to: yTo },
        { pos: b.x + b.w, from: yFrom, to: yTo },
      );
      const xFrom = Math.min(b.x, box.x);
      const xTo = Math.max(b.x + b.w, box.x + box.w);
      yTargets.push(
        { pos: b.y, from: xFrom, to: xTo },
        { pos: b.y + b.h / 2, from: xFrom, to: xTo },
        { pos: b.y + b.h, from: xFrom, to: xTo },
      );
    }
  }

  const pickBest = (
    edges: readonly number[],
    targets: readonly { pos: number; from: number; to: number }[],
    axis: "x" | "y",
  ): { delta: number; guide: BurstSnapGuide | null } => {
    let bestDist = threshold + 0.001;
    let bestDelta = 0;
    let bestGuide: BurstSnapGuide | null = null;
    for (const edge of edges) {
      for (const target of targets) {
        const diff = target.pos - edge;
        const dist = Math.abs(diff);
        if (dist < bestDist) {
          bestDist = dist;
          bestDelta = diff;
          bestGuide = { axis, at: target.pos, from: target.from, to: target.to };
        }
      }
    }
    return { delta: bestDelta, guide: bestGuide };
  };

  const bx = pickBest([box.x, box.x + box.w / 2, box.x + box.w], xTargets, "x");
  const by = pickBest([box.y, box.y + box.h / 2, box.y + box.h], yTargets, "y");
  const guides: BurstSnapGuide[] = [];
  if (bx.guide) guides.push(bx.guide);
  if (by.guide) guides.push(by.guide);
  return { dx: bx.delta, dy: by.delta, guides };
}

/** Translate an object by (dx, dy), keeping line/path geometry in sync. */
export function moveObj(obj: BurstObj, dx: number, dy: number) {
  obj.x += dx;
  obj.y += dy;
  if (obj.kind === "line") {
    obj.x2 = (obj.x2 ?? obj.x) + dx;
    obj.y2 = (obj.y2 ?? obj.y) + dy;
  } else if (obj.kind === "path") {
    if (obj.subpaths) {
      for (const ring of obj.subpaths)
        for (const p of ring) {
          p.x += dx;
          p.y += dy;
        }
    } else {
      for (const p of obj.points || []) {
        p.x += dx;
        p.y += dy;
        if (p.h1) {
          const [x, y] = p.h1;
          p.h1 = [x + dx, y + dy];
        }
        if (p.h2) {
          const [x, y] = p.h2;
          p.h2 = [x + dx, y + dy];
        }
      }
    }
  } else if (obj.kind === "group") {
    for (const c of obj.children || []) moveObj(c, dx, dy);
  }
}

/**
 * Resize an object to a new box, mapping line endpoints proportionally so a
 * line tracks the box it was drawn in.
 */
export function setBox(obj: BurstObj, box: BurstBox) {
  if (obj.kind === "line") {
    const old = bbox(obj);
    const sx = old.w === 0 ? 1 : box.w / old.w;
    const sy = old.h === 0 ? 1 : box.h / old.h;
    const oldX2 = obj.x2 ?? obj.x;
    const oldY2 = obj.y2 ?? obj.y;
    const x = obj.x;
    const y = obj.y;
    obj.x = box.x + (x - old.x) * sx;
    obj.y = box.y + (y - old.y) * sy;
    obj.x2 = box.x + (oldX2 - old.x) * sx;
    obj.y2 = box.y + (oldY2 - old.y) * sy;
  } else if (obj.kind === "path") {
    const old = bbox(obj);
    const sx = old.w === 0 ? 1 : box.w / old.w;
    const sy = old.h === 0 ? 1 : box.h / old.h;
    const mapX = (vx: number) => box.x + (vx - old.x) * sx;
    const mapY = (vy: number) => box.y + (vy - old.y) * sy;
    if (obj.subpaths) {
      for (const ring of obj.subpaths)
        for (const p of ring) {
          p.x = mapX(p.x);
          p.y = mapY(p.y);
        }
    } else {
      for (const p of obj.points || []) {
        p.x = mapX(p.x);
        p.y = mapY(p.y);
        if (p.h1) {
          const [x, y] = p.h1;
          p.h1 = [mapX(x), mapY(y)];
        }
        if (p.h2) {
          const [x, y] = p.h2;
          p.h2 = [mapX(x), mapY(y)];
        }
      }
    }
    syncPathBox(obj);
  } else if (obj.kind === "group") {
    const old = bbox(obj);
    const sx = old.w === 0 ? 1 : box.w / old.w;
    const sy = old.h === 0 ? 1 : box.h / old.h;
    for (const c of obj.children || []) {
      const cb = bbox(c);
      setBox(c, {
        x: box.x + (cb.x - old.x) * sx,
        y: box.y + (cb.y - old.y) * sy,
        w: cb.w * sx,
        h: cb.h * sy,
      });
    }
    syncGroupBox(obj);
  } else {
    obj.x = box.x;
    obj.y = box.y;
    obj.w = box.w;
    obj.h = box.h;
  }
}

/** Z-order. `where` ∈ "front" | "back" | "up" | "down". */
export function reorder(doc: BurstDoc, id: BurstId, where: string) {
  const found = findById(doc, id);
  if (!found) return false;
  const { list, index } = found;
  const [obj] = list.splice(index, 1);
  if (!obj) throw new RangeError(`Burst object index ${String(index)} is out of range`);
  if (where === "front") list.push(obj);
  else if (where === "back") list.unshift(obj);
  else if (where === "up") list.splice(Math.min(index + 1, list.length), 0, obj);
  else if (where === "down") list.splice(Math.max(index - 1, 0), 0, obj);
  else list.splice(index, 0, obj);
  return true;
}

/** Snap a box's position + size to the integer pixel grid. */
export function snapBox(box: BurstBox): BurstBox {
  return { x: snapPx(box.x), y: snapPx(box.y), w: snapPx(box.w), h: snapPx(box.h) };
}

// ── Grouping ──────────────────────────────────────────────────────────
// Groups nest their children (stored in absolute document coords); the
// group's box is the union of its children. Subselect (editing a child
// inside a group) is a later refinement — for now a group moves/resizes as
// one unit.

export function syncGroupBox(obj: BurstObj) {
  const b = unionBox(obj.children || []) || { x: 0, y: 0, w: 0, h: 0 };
  obj.x = b.x;
  obj.y = b.y;
  obj.w = b.w;
  obj.h = b.h;
}

/**
 * Group several top-level objects (all in one layer) into a GroupObj that
 * replaces them at the position of the front-most member. Returns the new
 * group, or null if the objects span layers / there are fewer than two.
 */
export function groupObjects(doc: BurstDoc, objs: BurstObj[]) {
  if (objs.length < 2) return null;
  const ids = new Set(objs.map((o: BurstObj) => o.id));
  for (const layer of doc.layers) {
    const ordered = layer.objects.filter((o: BurstObj) => ids.has(o.id));
    if (ordered.length !== objs.length) continue; // must all live in this layer
    const insertAt = layer.objects.findIndex((o: BurstObj) => ids.has(o.id));
    layer.objects = layer.objects.filter((o: BurstObj) => !ids.has(o.id));
    const group: BurstObj = {
      id: allocId(doc),
      kind: "group",
      name: "Group",
      x: 0,
      y: 0,
      w: 0,
      h: 0,
      rotation: 0,
      opacity: 1,
      fill: null,
      stroke: null,
      effects: [],
      children: ordered,
    };
    syncGroupBox(group);
    layer.objects.splice(insertAt, 0, group);
    return group;
  }
  return null;
}

// ── Layers ────────────────────────────────────────────────────────────

/** Append a new empty layer on top; returns it. */
export function addLayer(doc: BurstDoc, name?: string): BurstLayer {
  const id = allocId(doc);
  const layer: BurstLayer = {
    id,
    name: name || `Layer ${String(doc.layers.length + 1)}`,
    visible: true,
    locked: false,
    objects: [],
  };
  doc.layers.push(layer);
  return layer;
}

/** Remove a layer by id (never the last one). Returns true if removed. */
export function removeLayer(doc: BurstDoc, layerId: BurstId) {
  if (doc.layers.length <= 1) return false;
  const i = doc.layers.findIndex((l: BurstLayer) => l.id === layerId);
  if (i < 0) return false;
  doc.layers.splice(i, 1);
  return true;
}

/** Index of a layer by id (or -1). */
export function layerIndex(doc: BurstDoc, layerId: BurstId) {
  return doc.layers.findIndex((l: BurstLayer) => l.id === layerId);
}

/** Move a layer up (dir +1, toward front) or down (dir -1) in the stack. */
export function moveLayer(doc: BurstDoc, layerId: BurstId, dir: number) {
  const i = layerIndex(doc, layerId);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= doc.layers.length) return false;
  const first = requiredAt(doc.layers, i, "Burst layer");
  const second = requiredAt(doc.layers, j, "Burst layer");
  doc.layers[i] = second;
  doc.layers[j] = first;
  return true;
}

/** Dissolve a group, splicing its children back in place. Returns child ids. */
export function ungroupObject(doc: BurstDoc, groupId: BurstId): BurstId[] {
  for (const layer of doc.layers) {
    const i = layer.objects.findIndex((o: BurstObj) => o.id === groupId && o.kind === "group");
    if (i >= 0) {
      const group = requiredAt(layer.objects, i, "Burst group");
      const children = group.children || [];
      layer.objects.splice(i, 1, ...children);
      return children.map((c: BurstObj) => c.id);
    }
  }
  return [];
}

/**
 * Align an object within the document bounds. `where` ∈ left | hcenter |
 * right | top | vcenter | bottom. Moves by a delta so line/path geometry
 * stays intact.
 */
export function alignInDoc(obj: BurstObj, doc: BurstDoc, where: string) {
  const b = bbox(obj);
  let dx = 0;
  let dy = 0;
  if (where === "left") dx = -b.x;
  else if (where === "hcenter") dx = (doc.width - b.w) / 2 - b.x;
  else if (where === "right") dx = doc.width - b.w - b.x;
  else if (where === "top") dy = -b.y;
  else if (where === "vcenter") dy = (doc.height - b.h) / 2 - b.y;
  else if (where === "bottom") dy = doc.height - b.h - b.y;
  if (dx || dy) moveObj(obj, dx, dy);
}

/** Do two boxes overlap (used for marquee rubber-band selection)? */
export function boxesIntersect(a: BurstBox, b: BurstBox) {
  return !(a.x + a.w < b.x || b.x + b.w < a.x || a.y + a.h < b.y || b.y + b.h < a.y);
}

/** Objects whose bbox intersects `rect`, across visible/unlocked layers. */
export function objectsInRect(doc: BurstDoc, rect: BurstBox): BurstObj[] {
  const out: BurstObj[] = [];
  for (const layer of doc.layers) {
    if (!layer.visible || layer.locked) continue;
    for (const obj of layer.objects) {
      if (boxesIntersect(bbox(obj), rect)) out.push(obj);
    }
  }
  return out;
}

/**
 * Align several objects relative to their shared union box. `where` ∈ left |
 * hcenter | right | top | vcenter | bottom. Delta-based so geometry survives.
 */
export function alignObjects(objs: BurstObj[], where: string) {
  if (objs.length < 2) return;
  const u = unionBox(objs);
  if (!u) return;
  for (const obj of objs) {
    const b = bbox(obj);
    let dx = 0;
    let dy = 0;
    if (where === "left") dx = u.x - b.x;
    else if (where === "hcenter") dx = u.x + (u.w - b.w) / 2 - b.x;
    else if (where === "right") dx = u.x + u.w - b.w - b.x;
    else if (where === "top") dy = u.y - b.y;
    else if (where === "vcenter") dy = u.y + (u.h - b.h) / 2 - b.y;
    else if (where === "bottom") dy = u.y + u.h - b.h - b.y;
    if (dx || dy) moveObj(obj, dx, dy);
  }
}

/**
 * Evenly distribute objects so the gaps between them are equal along `axis`
 * ("h" or "v"). Needs ≥3 objects; the outermost two stay put.
 */
export function distributeObjects(objs: BurstObj[], axis: string) {
  if (objs.length < 3) return;
  const horiz = axis === "h";
  const sorted = [...objs].sort((a, b) => center(a, horiz) - center(b, horiz));
  const first = bbox(requiredAt(sorted, 0, "First distributed object"));
  const last = bbox(requiredAt(sorted, sorted.length - 1, "Last distributed object"));
  const lo = horiz ? first.x + first.w : first.y + first.h;
  const hi = horiz ? last.x : last.y;
  let totalSize = 0;
  for (let i = 1; i < sorted.length - 1; i++) {
    const b = bbox(requiredAt(sorted, i, "Distributed object"));
    totalSize += horiz ? b.w : b.h;
  }
  const gap = (hi - lo - totalSize) / (sorted.length - 1);
  let cursor = lo + gap;
  for (let i = 1; i < sorted.length - 1; i++) {
    const obj = requiredAt(sorted, i, "Distributed object");
    const b = bbox(obj);
    if (horiz) moveObj(obj, cursor - b.x, 0);
    else moveObj(obj, 0, cursor - b.y);
    cursor += (horiz ? b.w : b.h) + gap;
  }
}

function center(obj: BurstObj, horiz: boolean) {
  const b = bbox(obj);
  return horiz ? b.x + b.w / 2 : b.y + b.h / 2;
}

// ── Fills ─────────────────────────────────────────────────────────────
// Solid is the createRect/Ellipse default; these build the gradient fills.

export function makeLinearFill(c0 = "#4a90d9", c1 = "#1f3a5f", angle = 90): BurstFill {
  return {
    type: "linear",
    angle,
    stops: [
      { offset: 0, color: c0 },
      { offset: 1, color: c1 },
    ],
  };
}

export function makeRadialFill(c0 = "#ffffff", c1 = "#4a90d9"): BurstFill {
  return {
    type: "radial",
    stops: [
      { offset: 0, color: c0 },
      { offset: 1, color: c1 },
    ],
  };
}

/**
 * Switch a fill between solid/linear/radial, preserving a representative
 * color so toggling type doesn't lose the user's hue.
 */
export function convertFill(fill: BurstFill | null | undefined, type: string): BurstFill {
  // Only linear/radial fills carry `.stops` — narrow once so both usages
  // below stay type-safe without repeating the `fill.type !== "solid"` check.
  const stops = fill && fill.type !== "solid" ? fill.stops : undefined;
  const color = fill?.type === "solid" ? fill.color : stops?.[0]?.color || "#4a90d9";
  if (type === "solid") return { type: "solid", color };
  if (type === "linear") return makeLinearFill(color, stops?.[1]?.color || "#1f3a5f");
  return makeRadialFill(color, stops?.[1]?.color || "#1f3a5f");
}

// ── Live effects ──────────────────────────────────────────────────────
// A per-object, re-orderable, non-destructive filter stack (Fireworks Live
// Filters). Each factory returns a fresh effect with sane defaults.

export function makeEffect(type: string): BurstEffect {
  switch (type) {
    case "shadow":
      return { type: "shadow", dx: 3, dy: 3, blur: 3, color: "#000000" };
    case "inner-shadow":
      return { type: "shadow", dx: 2, dy: 2, blur: 3, color: "#000000", inner: true };
    case "glow":
      return { type: "glow", blur: 4, color: "#ffd000" };
    case "bevel":
      return { type: "bevel", mode: "inner", depth: 4, soft: 2, angle: 135 };
    case "blur":
      return { type: "blur", amount: 2 };
    case "adjust":
      return { type: "adjust", brightness: 1, contrast: 1, saturation: 1 };
    default:
      throw new Error("unknown effect: " + type);
  }
}

export function addEffect(obj: BurstObj, type: string) {
  if (!Array.isArray(obj.effects)) obj.effects = [];
  const fx = makeEffect(type);
  obj.effects.push(fx);
  return fx;
}

export function removeEffect(obj: BurstObj, index: number) {
  if (Array.isArray(obj.effects)) obj.effects.splice(index, 1);
}

/** Move an effect up (dir -1) or down (dir +1) in the stack. */
export function moveEffect(obj: BurstObj, index: number, dir: number) {
  const fx = obj.effects;
  const j = index + dir;
  if (!fx || j < 0 || j >= fx.length) return;
  const first = requiredAt(fx, index, "Burst effect");
  const second = requiredAt(fx, j, "Burst effect");
  fx[index] = second;
  fx[j] = first;
}

// ── Styles (reusable fill+stroke+effects bundles) ─────────────────────

/** Capture the selection's look as a named style (deep-cloned). */
export function styleFromObject(name: string, obj: BurstObj): BurstStyle {
  return {
    name,
    fill: obj.fill ? structuredClone(obj.fill) : null,
    stroke: obj.stroke ? structuredClone(obj.stroke) : null,
    effects: Array.isArray(obj.effects) ? structuredClone(obj.effects) : [],
  };
}

/** Apply a saved style's look onto an object (deep-cloned, by name ref). */
export function applyStyle(obj: BurstObj, style: BurstStyle) {
  obj.fill = style.fill ? structuredClone(style.fill) : null;
  obj.stroke = style.stroke ? structuredClone(style.stroke) : null;
  obj.effects = Array.isArray(style.effects) ? structuredClone(style.effects) : [];
  obj.styleRef = style.name;
}

export function addStyle(doc: BurstDoc, style: BurstStyle): BurstStyle {
  if (!Array.isArray(doc.styles)) doc.styles = [];
  const i = doc.styles.findIndex((s: BurstStyle) => s.name === style.name);
  if (i >= 0) doc.styles[i] = style;
  else doc.styles.push(style);
  return style;
}

// ── History panel step names ──

const KIND_NAMES: Record<string, string> = {
  rect: "Rectangle",
  ellipse: "Ellipse",
  polygon: "Polygon",
  line: "Line",
  path: "Path",
  text: "Text",
  bitmap: "Image",
  group: "Group",
  instance: "Symbol",
};

/** An object's name in a history step: its own name, else its kind. */
export function objectStepName(obj: { kind: string; name?: string | null }): string {
  return obj.name || KIND_NAMES[obj.kind] || "Object";
}

/** …for a selection: the one object's name, or "3 objects". */
export function objectsStepName(objs: readonly { kind: string; name?: string | null }[]): string {
  if (objs.length === 1) {
    const only = objs[0];
    if (only === undefined) throw new Error("Single object selection is empty");
    return objectStepName(only);
  }
  return `${String(objs.length)} objects`;
}

const REORDER_NAMES: Record<string, string> = {
  front: "Bring to Front",
  back: "Send to Back",
  up: "Bring Forward",
  down: "Send Backward",
};

/** Step name for a z-order change (`reorder`'s `where`). */
export function reorderStepName(where: string): string {
  return REORDER_NAMES[where] ?? "Reorder";
}
