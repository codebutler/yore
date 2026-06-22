// Burst — scene graph → SVG. Renders the document tree into the document
// <svg> and draws selection chrome (bounding box + 8 resize handles) into
// the separate overlay <svg> so handles never appear in exports. DOM-bound;
// not part of the bun-tested core.

import { bbox } from "./model.js";

const SVGNS = "http://www.w3.org/2000/svg";

function el(name, attrs) {
  const node = document.createElementNS(SVGNS, name);
  for (const k in attrs) node.setAttribute(k, String(attrs[k]));
  return node;
}

function applyPaint(node, obj) {
  if (obj.fill && obj.fill.type === "solid") node.setAttribute("fill", obj.fill.color);
  else node.setAttribute("fill", "none");
  if (obj.stroke && obj.stroke.width > 0) {
    node.setAttribute("stroke", obj.stroke.color);
    node.setAttribute("stroke-width", String(obj.stroke.width));
    if (obj.stroke.cap) node.setAttribute("stroke-linecap", obj.stroke.cap);
    if (obj.stroke.join) node.setAttribute("stroke-linejoin", obj.stroke.join);
  }
  if (obj.opacity != null && obj.opacity < 1) node.setAttribute("opacity", String(obj.opacity));
}

/** Build the SVG element for a single object (Phase 1: rect/ellipse/line). */
export function renderObject(obj) {
  let node;
  if (obj.kind === "rect") {
    node = el("rect", { x: obj.x, y: obj.y, width: obj.w, height: obj.h });
    if (obj.rx) {
      node.setAttribute("rx", String(obj.rx));
      node.setAttribute("ry", String(obj.rx));
    }
  } else if (obj.kind === "ellipse") {
    node = el("ellipse", {
      cx: obj.x + obj.w / 2,
      cy: obj.y + obj.h / 2,
      rx: obj.w / 2,
      ry: obj.h / 2,
    });
  } else if (obj.kind === "line") {
    node = el("line", { x1: obj.x, y1: obj.y, x2: obj.x2, y2: obj.y2 });
  } else if (obj.kind === "path") {
    node = el("path", { d: pathData(obj) });
  } else if (obj.kind === "bitmap") {
    node = el("image", { x: obj.x, y: obj.y, width: obj.w, height: obj.h, href: obj.src });
    node.setAttributeNS("http://www.w3.org/1999/xlink", "href", obj.src);
    if (obj.opacity != null && obj.opacity < 1) node.setAttribute("opacity", String(obj.opacity));
    node.dataset.id = String(obj.id);
    return node;
  } else if (obj.kind === "text") {
    node = renderText(obj);
    node.dataset.id = String(obj.id);
    return node;
  } else {
    return null;
  }
  applyPaint(node, obj);
  node.dataset.id = String(obj.id);
  return node;
}

/** SVG path `d` for a polyline/closed path. */
export function pathData(obj) {
  if (!obj.points?.length) return "";
  const [first, ...rest] = obj.points;
  let d = `M ${first.x} ${first.y}`;
  for (const p of rest) d += ` L ${p.x} ${p.y}`;
  if (obj.closed) d += " Z";
  return d;
}

function renderText(obj) {
  const t = el("text", {
    x: obj.x,
    y: obj.y + obj.size, // baseline ≈ top + size
    "font-family": obj.font,
    "font-size": obj.size,
    "font-weight": obj.weight || 400,
    "text-anchor": obj.align === "center" ? "middle" : obj.align === "right" ? "end" : "start",
  });
  if (obj.fill && obj.fill.type === "solid") t.setAttribute("fill", obj.fill.color);
  if (obj.opacity != null && obj.opacity < 1) t.setAttribute("opacity", String(obj.opacity));
  const lines = String(obj.text ?? "").split("\n");
  if (lines.length === 1) {
    t.textContent = lines[0];
  } else {
    lines.forEach((line, i) => {
      const span = el("tspan", { x: obj.x, dy: i === 0 ? 0 : obj.size * obj.lineHeight });
      span.textContent = line;
      t.appendChild(span);
    });
  }
  return t;
}

/** Render the whole document into the document <svg>. */
export function renderDoc(svg, doc) {
  const { width, height } = doc;
  svg.setAttribute("width", String(width));
  svg.setAttribute("height", String(height));
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  const frag = document.createDocumentFragment();
  if (doc.bg) frag.appendChild(el("rect", { x: 0, y: 0, width, height, fill: doc.bg }));
  for (const layer of doc.layers) {
    if (!layer.visible) continue;
    for (const obj of layer.objects) {
      const node = renderObject(obj);
      if (node) frag.appendChild(node);
    }
  }
  svg.replaceChildren(frag);
}

// 8 resize handles, named by compass edge/corner.
export const HANDLES = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

/** Handle centers in document coordinates for a given box. */
export function handlePoints(box) {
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

/**
 * Draw the selection bounding box + handles into the overlay <svg>. `zoom`
 * scales handle size so they stay a constant on-screen size. Pass a null/
 * empty `obj` to clear.
 */
export function drawSelection(overlay, doc, obj, zoom = 1) {
  overlay.setAttribute("width", String(doc.width));
  overlay.setAttribute("height", String(doc.height));
  overlay.setAttribute("viewBox", `0 0 ${doc.width} ${doc.height}`);
  if (!obj) {
    overlay.replaceChildren();
    return;
  }
  const box = bbox(obj);
  const frag = document.createDocumentFragment();
  const outline = el("rect", {
    x: box.x,
    y: box.y,
    width: box.w,
    height: box.h,
    fill: "none",
    stroke: "#1e90ff",
    "stroke-width": 1 / zoom,
    "stroke-dasharray": `${3 / zoom} ${2 / zoom}`,
  });
  frag.appendChild(outline);
  const hs = 6 / zoom; // handle size in doc units
  const pts = handlePoints(box);
  for (const name of HANDLES) {
    const [hx, hy] = pts[name];
    const h = el("rect", {
      x: hx - hs / 2,
      y: hy - hs / 2,
      width: hs,
      height: hs,
      fill: "#ffffff",
      stroke: "#1e90ff",
      "stroke-width": 1 / zoom,
    });
    h.dataset.handle = name;
    frag.appendChild(h);
  }
  overlay.replaceChildren(frag);
}
