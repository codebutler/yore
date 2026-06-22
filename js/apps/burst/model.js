// Burst — pure scene-graph core. NO DOM, storage, or network imports: this
// module must load cleanly headless so the geometry + document plumbing is
// unit-tested with `bun test` (see model.test.js). Everything that touches
// the SVG/canvas/VFS lives in the sibling DOM modules.
//
// The document is a plain JSON-able object (see SPEC.md §3). Phase 0 only
// needs the container: create a blank doc, allocate object ids, and compute
// an object's bounding box / pixel-snap. Shapes/tools land in later phases.

export const DOC_VERSION = 1;

export const DEFAULT_WIDTH = 480;
export const DEFAULT_HEIGHT = 360;

/**
 * A fresh, empty document with one default layer.
 * @param {number} [w]
 * @param {number} [h]
 */
export function newDoc(w = DEFAULT_WIDTH, h = DEFAULT_HEIGHT) {
  return {
    version: DOC_VERSION,
    width: Math.max(1, Math.round(w)),
    height: Math.max(1, Math.round(h)),
    bg: "#ffffff",
    layers: [{ id: 1, name: "Layer 1", visible: true, locked: false, objects: [] }],
    styles: [],
    nextId: 2, // ids 1.. ; layer took 1
  };
}

/** Allocate and reserve the next monotonic object id, mutating `doc`. */
export function allocId(doc) {
  const id = doc.nextId || 1;
  doc.nextId = id + 1;
  return id;
}

/** Every object across every layer, bottom-to-top. */
export function allObjects(doc) {
  const out = [];
  for (const layer of doc.layers) walk(layer.objects, out);
  return out;
}

function walk(objects, out) {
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
export function bbox(obj) {
  if (obj.kind === "line") {
    const x = Math.min(obj.x, obj.x2);
    const y = Math.min(obj.y, obj.y2);
    return { x, y, w: Math.abs(obj.x2 - obj.x), h: Math.abs(obj.y2 - obj.y) };
  }
  if (obj.kind === "path" && obj.points?.length) {
    let x1 = Infinity;
    let y1 = Infinity;
    let x2 = -Infinity;
    let y2 = -Infinity;
    for (const p of obj.points) {
      if (p.x < x1) x1 = p.x;
      if (p.y < y1) y1 = p.y;
      if (p.x > x2) x2 = p.x;
      if (p.y > y2) y2 = p.y;
    }
    return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
  }
  return { x: obj.x, y: obj.y, w: obj.w, h: obj.h };
}

/** Union of several objects' boxes, or null for an empty list. */
export function unionBox(objs) {
  let box = null;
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
export function snapPx(v) {
  return Math.round(v);
}

/**
 * Point-in-box hit test in document coordinates. `pad` widens the box (e.g.
 * for fat-finger / stroke tolerance).
 */
export function hitBox(box, px, py, pad = 0) {
  return (
    px >= box.x - pad && px <= box.x + box.w + pad && py >= box.y - pad && py <= box.y + box.h + pad
  );
}

// ── Shape construction ────────────────────────────────────────────────
// Phase 1 ships rect / ellipse / line with a solid fill + stroke. Each
// factory allocates an id from `doc` and stamps the shared Base fields.

export function defaultFill() {
  return { type: "solid", color: "#4a90d9" };
}
export function defaultStroke() {
  return {
    color: "#1f3a5f",
    width: 1,
    align: "center",
    cap: "butt",
    join: "miter",
    dash: null,
  };
}

function base(doc, kind, x, y, w, h, name) {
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
export function createRect(doc, x, y, w, h, rx = 0) {
  return { ...base(doc, "rect", x, y, w, h, "Rectangle"), rx };
}

export function createEllipse(doc, x, y, w, h) {
  return base(doc, "ellipse", x, y, w, h, "Ellipse");
}

/** Line is stored by its two endpoints; x/y/w/h mirror the bbox for Base. */
export function createLine(doc, x1, y1, x2, y2) {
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
 * Bézier handles are a later refinement; v1 paths are straight segments.
 */
export function createPath(doc, points, closed = false) {
  const obj = base(doc, "path", 0, 0, 0, 0, "Path");
  obj.points = points.map((p) => ({ x: p.x, y: p.y }));
  obj.closed = closed;
  if (!closed) obj.fill = null;
  syncPathBox(obj);
  return obj;
}

// Keep the Base x/y/w/h fields in sync with a path's points so generic box
// consumers (status, layers) stay correct.
export function syncPathBox(obj) {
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
export function createText(doc, x, y, text, size = 18) {
  const obj = base(doc, "text", x, y, Math.max(20, text.length * size * 0.6), size * 1.3, "Text");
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
export function createBitmap(doc, x, y, w, h, src) {
  const obj = base(doc, "bitmap", x, y, w, h, "Image");
  obj.src = src;
  obj.fill = null;
  obj.stroke = null;
  return obj;
}

/** Normalize a drag (start → current) into a positive-extent box. */
export function normalizeBox(x0, y0, x1, y1) {
  return {
    x: Math.min(x0, x1),
    y: Math.min(y0, y1),
    w: Math.abs(x1 - x0),
    h: Math.abs(y1 - y0),
  };
}

// ── Layer / object mutation ───────────────────────────────────────────

/** Append an object to the top of the given layer (default: first layer). */
export function addObject(doc, obj, layerIndex = 0) {
  const layer = doc.layers[layerIndex] || doc.layers[0];
  layer.objects.push(obj);
  return obj;
}

/** Find an object (and its containing array + index) by id. */
export function findById(doc, id) {
  for (const layer of doc.layers) {
    const i = layer.objects.findIndex((o) => o.id === id);
    if (i >= 0) return { obj: layer.objects[i], list: layer.objects, index: i, layer };
  }
  return null;
}

/** Remove an object by id; returns true if removed. */
export function removeById(doc, id) {
  const found = findById(doc, id);
  if (!found) return false;
  found.list.splice(found.index, 1);
  return true;
}

/**
 * Topmost object whose bbox contains the point, searched front-to-back
 * across visible, unlocked layers. Returns the object or null.
 */
export function topmostAt(doc, px, py, pad = 0) {
  for (let li = doc.layers.length - 1; li >= 0; li--) {
    const layer = doc.layers[li];
    if (!layer.visible || layer.locked) continue;
    for (let i = layer.objects.length - 1; i >= 0; i--) {
      const obj = layer.objects[i];
      if (hitBox(bbox(obj), px, py, obj.kind === "line" ? Math.max(pad, 4) : pad)) return obj;
    }
  }
  return null;
}

/** Translate an object by (dx, dy), keeping line/path geometry in sync. */
export function moveObj(obj, dx, dy) {
  obj.x += dx;
  obj.y += dy;
  if (obj.kind === "line") {
    obj.x2 += dx;
    obj.y2 += dy;
  } else if (obj.kind === "path") {
    for (const p of obj.points) {
      p.x += dx;
      p.y += dy;
    }
  }
}

/**
 * Resize an object to a new box, mapping line endpoints proportionally so a
 * line tracks the box it was drawn in.
 */
export function setBox(obj, box) {
  if (obj.kind === "line") {
    const old = bbox(obj);
    const sx = old.w === 0 ? 1 : box.w / old.w;
    const sy = old.h === 0 ? 1 : box.h / old.h;
    obj.x = box.x + (obj.x - old.x) * sx;
    obj.y = box.y + (obj.y - old.y) * sy;
    obj.x2 = box.x + (obj.x2 - old.x) * sx;
    obj.y2 = box.y + (obj.y2 - old.y) * sy;
  } else if (obj.kind === "path") {
    const old = bbox(obj);
    const sx = old.w === 0 ? 1 : box.w / old.w;
    const sy = old.h === 0 ? 1 : box.h / old.h;
    for (const p of obj.points) {
      p.x = box.x + (p.x - old.x) * sx;
      p.y = box.y + (p.y - old.y) * sy;
    }
    syncPathBox(obj);
  } else {
    obj.x = box.x;
    obj.y = box.y;
    obj.w = box.w;
    obj.h = box.h;
  }
}

/** Z-order. `where` ∈ "front" | "back" | "up" | "down". */
export function reorder(doc, id, where) {
  const found = findById(doc, id);
  if (!found) return false;
  const { list, index } = found;
  const [obj] = list.splice(index, 1);
  if (where === "front") list.push(obj);
  else if (where === "back") list.unshift(obj);
  else if (where === "up") list.splice(Math.min(index + 1, list.length), 0, obj);
  else if (where === "down") list.splice(Math.max(index - 1, 0), 0, obj);
  else list.splice(index, 0, obj);
  return true;
}

/** Snap a box's position + size to the integer pixel grid. */
export function snapBox(box) {
  return { x: snapPx(box.x), y: snapPx(box.y), w: snapPx(box.w), h: snapPx(box.h) };
}
