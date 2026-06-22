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
