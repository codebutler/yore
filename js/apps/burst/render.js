// Burst — scene graph → SVG. Renders the document tree into the document
// <svg> (gradients + live-effect filters live in a shared <defs>), and draws
// selection chrome (bounding box + 8 resize handles) into the separate
// overlay <svg> so handles never appear in exports. DOM-bound; not part of
// the bun-tested core.

import { bbox, unionBox } from "./model.js";

const SVGNS = "http://www.w3.org/2000/svg";

function el(name, attrs) {
  const node = document.createElementNS(SVGNS, name);
  for (const k in attrs) node.setAttribute(k, String(attrs[k]));
  return node;
}

// ── Fills ─────────────────────────────────────────────────────────────
// Returns a paint value (color or url(#id)), registering a gradient into
// `defs` for the non-solid cases.
function fillValue(obj, defs) {
  const fill = obj.fill;
  if (!fill) return "none";
  if (fill.type === "solid") return fill.color;
  if (!defs) return fill.stops?.[0]?.color || "none";
  const id = `bf-grad-${obj.id}`;
  defs.appendChild(buildGradient(fill, id));
  return `url(#${id})`;
}

function buildGradient(fill, id) {
  let grad;
  if (fill.type === "linear") {
    const rad = ((fill.angle ?? 90) * Math.PI) / 180;
    const dx = Math.cos(rad) / 2;
    const dy = Math.sin(rad) / 2;
    grad = el("linearGradient", {
      id,
      x1: 0.5 - dx,
      y1: 0.5 - dy,
      x2: 0.5 + dx,
      y2: 0.5 + dy,
    });
  } else {
    grad = el("radialGradient", { id });
  }
  for (const s of fill.stops || []) {
    grad.appendChild(el("stop", { offset: s.offset, "stop-color": s.color }));
  }
  return grad;
}

function applyPaint(node, obj, defs) {
  node.setAttribute("fill", fillValue(obj, defs));
  if (obj.stroke && obj.stroke.width > 0) {
    node.setAttribute("stroke", obj.stroke.color);
    node.setAttribute("stroke-width", String(obj.stroke.width));
    if (obj.stroke.cap) node.setAttribute("stroke-linecap", obj.stroke.cap);
    if (obj.stroke.join) node.setAttribute("stroke-linejoin", obj.stroke.join);
    if (obj.stroke.dash?.length) node.setAttribute("stroke-dasharray", obj.stroke.dash.join(" "));
  }
  if (obj.opacity != null && obj.opacity < 1) node.setAttribute("opacity", String(obj.opacity));
}

// ── Live effects → SVG <filter> ───────────────────────────────────────
// The effect stack maps to a chain of filter primitives, applied in order.
function applyEffects(node, obj, defs) {
  if (!defs || !obj.effects?.length) return;
  const id = `bf-filt-${obj.id}`;
  defs.appendChild(buildFilter(obj.effects, id));
  node.setAttribute("filter", `url(#${id})`);
}

export function buildFilter(effects, id) {
  // Generous region so shadows/blurs aren't clipped.
  const filter = el("filter", {
    id,
    x: "-50%",
    y: "-50%",
    width: "200%",
    height: "200%",
  });
  let prev = "SourceGraphic";
  let n = 0;
  const next = () => `bfr${n++}`;
  for (const fx of effects) {
    if (fx.type === "shadow" || fx.type === "glow") {
      const result = next();
      filter.appendChild(
        el("feDropShadow", {
          in: prev,
          dx: fx.type === "glow" ? 0 : fx.dx,
          dy: fx.type === "glow" ? 0 : fx.dy,
          stdDeviation: fx.blur,
          "flood-color": fx.color,
          "flood-opacity": 1,
          result,
        }),
      );
      prev = result;
    } else if (fx.type === "blur") {
      const result = next();
      filter.appendChild(el("feGaussianBlur", { in: prev, stdDeviation: fx.amount, result }));
      prev = result;
    } else if (fx.type === "adjust") {
      const sat = next();
      filter.appendChild(
        el("feColorMatrix", {
          in: prev,
          type: "saturate",
          values: fx.saturation ?? 1,
          result: sat,
        }),
      );
      const bri = next();
      const ct = el("feComponentTransfer", { in: sat, result: bri });
      for (const ch of ["R", "G", "B"]) {
        ct.appendChild(el(`feFunc${ch}`, { type: "linear", slope: fx.brightness ?? 1 }));
      }
      filter.appendChild(ct);
      prev = bri;
    }
  }
  return filter;
}

// Bare geometry element (no paint) for rect/ellipse/path — used for the
// node itself and for clip/mask copies when stroke alignment isn't centered.
function geomEl(obj) {
  if (obj.kind === "rect") {
    const r = el("rect", { x: obj.x, y: obj.y, width: obj.w, height: obj.h });
    if (obj.rx) {
      r.setAttribute("rx", String(obj.rx));
      r.setAttribute("ry", String(obj.rx));
    }
    return r;
  }
  if (obj.kind === "ellipse") {
    return el("ellipse", {
      cx: obj.x + obj.w / 2,
      cy: obj.y + obj.h / 2,
      rx: obj.w / 2,
      ry: obj.h / 2,
    });
  }
  if (obj.kind === "path") {
    const p = el("path", { d: pathData(obj) });
    if (obj.subpaths) p.setAttribute("fill-rule", "evenodd");
    return p;
  }
  return null;
}

function strokeAttrs(node, stroke, width) {
  node.setAttribute("stroke", stroke.color);
  node.setAttribute("stroke-width", String(width));
  if (stroke.cap) node.setAttribute("stroke-linecap", stroke.cap);
  if (stroke.join) node.setAttribute("stroke-linejoin", stroke.join);
  if (stroke.dash?.length) node.setAttribute("stroke-dasharray", stroke.dash.join(" "));
}

// Inside/outside stroke alignment: SVG centers strokes, so split into a fill
// layer plus a double-width stroke layer that's clipped to the shape
// (inside) or masked out of its interior (outside).
function strokeAlignedNode(obj, defs) {
  const g = el("g", {});
  const id = obj.id;
  const fillEl = geomEl(obj);
  fillEl.setAttribute("fill", fillValue(obj, defs));
  g.appendChild(fillEl);

  const strokeEl = geomEl(obj);
  strokeEl.setAttribute("fill", "none");
  strokeAttrs(strokeEl, obj.stroke, obj.stroke.width * 2);
  if (obj.stroke.align === "inside") {
    const clip = el("clipPath", { id: `bf-sclip-${id}` });
    clip.appendChild(geomEl(obj));
    defs.appendChild(clip);
    strokeEl.setAttribute("clip-path", `url(#bf-sclip-${id})`);
  } else {
    const b = bbox(obj);
    const pad = obj.stroke.width + 2;
    const mask = el("mask", { id: `bf-smask-${id}` });
    mask.appendChild(
      el("rect", {
        x: b.x - pad,
        y: b.y - pad,
        width: b.w + 2 * pad,
        height: b.h + 2 * pad,
        fill: "white",
      }),
    );
    const black = geomEl(obj);
    black.setAttribute("fill", "black");
    mask.appendChild(black);
    defs.appendChild(mask);
    strokeEl.setAttribute("mask", `url(#bf-smask-${id})`);
  }
  g.appendChild(strokeEl);
  if (obj.opacity != null && obj.opacity < 1) g.setAttribute("opacity", String(obj.opacity));
  return g;
}

function isAlignedStroke(obj) {
  return (
    obj.stroke &&
    obj.stroke.width > 0 &&
    obj.stroke.align &&
    obj.stroke.align !== "center" &&
    (obj.kind === "rect" || obj.kind === "ellipse" || obj.kind === "path")
  );
}

/** Build the SVG element for a single object. `symbols` resolves instances. */
export function renderObject(obj, defs = null, symbols = null) {
  let node;
  if (obj.kind === "instance") {
    node = el("g", {});
    const master = (symbols || []).find((s) => s.id === obj.symbolId);
    if (master) {
      const sx = master.w ? obj.w / master.w : 1;
      const sy = master.h ? obj.h / master.h : 1;
      const inner = el("g", { transform: `translate(${obj.x} ${obj.y}) scale(${sx} ${sy})` });
      for (const child of master.children || []) {
        const c = renderObject(child, defs, symbols);
        if (c) inner.appendChild(c);
      }
      node.appendChild(inner);
    }
    if (obj.opacity != null && obj.opacity < 1) node.setAttribute("opacity", String(obj.opacity));
    applyEffects(node, obj, defs);
    if (obj.rotation) {
      const b = bbox(obj);
      node.setAttribute("transform", `rotate(${obj.rotation} ${b.x + b.w / 2} ${b.y + b.h / 2})`);
    }
    node.dataset.id = String(obj.id);
    return node;
  }
  if (defs && isAlignedStroke(obj)) {
    node = strokeAlignedNode(obj, defs);
  } else if (obj.kind === "rect") {
    node = el("rect", { x: obj.x, y: obj.y, width: obj.w, height: obj.h });
    if (obj.rx) {
      node.setAttribute("rx", String(obj.rx));
      node.setAttribute("ry", String(obj.rx));
    }
    applyPaint(node, obj, defs);
  } else if (obj.kind === "ellipse") {
    node = el("ellipse", {
      cx: obj.x + obj.w / 2,
      cy: obj.y + obj.h / 2,
      rx: obj.w / 2,
      ry: obj.h / 2,
    });
    applyPaint(node, obj, defs);
  } else if (obj.kind === "line") {
    node = el("line", { x1: obj.x, y1: obj.y, x2: obj.x2, y2: obj.y2 });
    applyPaint(node, obj, defs);
  } else if (obj.kind === "path") {
    node = el("path", { d: pathData(obj) });
    if (obj.subpaths) node.setAttribute("fill-rule", "evenodd");
    applyPaint(node, obj, defs);
  } else if (obj.kind === "bitmap") {
    node = el("image", { x: obj.x, y: obj.y, width: obj.w, height: obj.h, href: obj.src });
    node.setAttributeNS("http://www.w3.org/1999/xlink", "href", obj.src);
    if (obj.opacity != null && obj.opacity < 1) node.setAttribute("opacity", String(obj.opacity));
  } else if (obj.kind === "text") {
    node = renderText(obj);
  } else if (obj.kind === "group") {
    node = el("g", {});
    for (const child of obj.children || []) {
      const c = renderObject(child, defs, symbols);
      if (c) node.appendChild(c);
    }
    if (obj.opacity != null && obj.opacity < 1) node.setAttribute("opacity", String(obj.opacity));
  } else {
    return null;
  }
  applyEffects(node, obj, defs);
  if (obj.rotation) {
    const bb = bbox(obj);
    node.setAttribute("transform", `rotate(${obj.rotation} ${bb.x + bb.w / 2} ${bb.y + bb.h / 2})`);
  }
  node.dataset.id = String(obj.id);
  return node;
}

/**
 * SVG path `d`. Each segment is emitted as a cubic — control points come
 * from the anchors' handles (h2 of the start, h1 of the end), defaulting to
 * the anchor itself, so a handle-less segment is a straight line.
 */
export function pathData(obj) {
  // Multi-ring path (boolean result): one closed subpath per ring; even-odd
  // fill (set on the node) turns inner rings into holes.
  if (obj.subpaths) {
    let d = "";
    for (const ring of obj.subpaths) {
      if (!ring.length) continue;
      d += `M ${ring[0].x} ${ring[0].y}`;
      for (const p of ring.slice(1)) d += ` L ${p.x} ${p.y}`;
      d += " Z ";
    }
    return d.trim();
  }
  const pts = obj.points;
  if (!pts?.length) return "";
  let d = `M ${pts[0].x} ${pts[0].y}`;
  const n = pts.length;
  const segs = obj.closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    const c1 = a.h2 || [a.x, a.y];
    const c2 = b.h1 || [b.x, b.y];
    d += ` C ${c1[0]} ${c1[1]} ${c2[0]} ${c2[1]} ${b.x} ${b.y}`;
  }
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
  const defs = el("defs", {});
  frag.appendChild(defs);
  if (doc.bg) frag.appendChild(el("rect", { x: 0, y: 0, width, height, fill: doc.bg }));
  for (const layer of doc.layers) {
    if (!layer.visible) continue;
    for (const obj of layer.objects) {
      const node = renderObject(obj, defs, doc.symbols);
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

function outlineRect(box, zoom, dashed) {
  const attrs = {
    x: box.x,
    y: box.y,
    width: box.w,
    height: box.h,
    fill: "none",
    stroke: "#1e90ff",
    "stroke-width": 1 / zoom,
  };
  if (dashed) attrs["stroke-dasharray"] = `${3 / zoom} ${2 / zoom}`;
  return el("rect", attrs);
}

/**
 * Anchor-editing overlay for a path: draws each anchor as a square
 * (data-anchor=i) and its handles as circles (data-hpt="i:1|2") with arms,
 * for the subselect tool.
 */
export function drawPathEdit(overlay, doc, path, zoom = 1) {
  overlay.setAttribute("width", String(doc.width));
  overlay.setAttribute("height", String(doc.height));
  overlay.setAttribute("viewBox", `0 0 ${doc.width} ${doc.height}`);
  const frag = document.createDocumentFragment();
  const as = 7 / zoom;
  const hr = 4 / zoom;
  for (let i = 0; i < path.points.length; i++) {
    const p = path.points[i];
    for (const [which, h] of [
      [1, p.h1],
      [2, p.h2],
    ]) {
      if (!h) continue;
      const arm = el("line", {
        x1: p.x,
        y1: p.y,
        x2: h[0],
        y2: h[1],
        stroke: "#1e90ff",
        "stroke-width": 1 / zoom,
      });
      frag.appendChild(arm);
      const dot = el("circle", { cx: h[0], cy: h[1], r: hr, fill: "#1e90ff" });
      dot.dataset.hpt = `${i}:${which}`;
      frag.appendChild(dot);
    }
    const sq = el("rect", {
      x: p.x - as / 2,
      y: p.y - as / 2,
      width: as,
      height: as,
      fill: "#ffffff",
      stroke: "#1e90ff",
      "stroke-width": 1 / zoom,
    });
    sq.dataset.anchor = String(i);
    frag.appendChild(sq);
  }
  overlay.replaceChildren(frag);
}

/**
 * Draw selection chrome into the overlay <svg>. `objs` is the selected set:
 *   0 → nothing (plus an optional marquee rect)
 *   1 → bounding box + 8 resize handles
 *  >1 → per-object outlines + the union box (no handles — move only)
 * `marquee` is an optional {x,y,w,h} rubber-band rectangle. `zoom` keeps
 * handle/line sizes constant on screen.
 */
export function drawSelection(overlay, doc, objs, marquee = null, zoom = 1, slices = null) {
  overlay.setAttribute("width", String(doc.width));
  overlay.setAttribute("height", String(doc.height));
  overlay.setAttribute("viewBox", `0 0 ${doc.width} ${doc.height}`);
  const list = Array.isArray(objs) ? objs : objs ? [objs] : [];
  const frag = document.createDocumentFragment();

  // Slice guides (web-export regions) sit under the selection chrome.
  for (const s of slices || []) {
    frag.appendChild(
      el("rect", {
        x: s.x,
        y: s.y,
        width: s.w,
        height: s.h,
        fill: "rgb(120 180 90 / 0.08)",
        stroke: "#5a9e3a",
        "stroke-width": 1 / zoom,
        "stroke-dasharray": `${4 / zoom} ${3 / zoom}`,
      }),
    );
    const label = el("text", {
      x: s.x + 3 / zoom,
      y: s.y + 12 / zoom,
      "font-family": "VT323, monospace",
      "font-size": 12 / zoom,
      fill: "#3f7a26",
    });
    label.textContent = s.name;
    frag.appendChild(label);
  }

  if (list.length === 1) {
    const obj = list[0];
    const box = bbox(obj);
    // Selection chrome rotates with the object so the box wraps it visually.
    const g = el("g", {});
    if (obj.rotation) {
      g.setAttribute(
        "transform",
        `rotate(${obj.rotation} ${box.x + box.w / 2} ${box.y + box.h / 2})`,
      );
    }
    g.appendChild(outlineRect(box, zoom, true));
    const hs = 6 / zoom;
    // Resize handles only when un-rotated (rotated resize math is deferred).
    if (!obj.rotation) {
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
        g.appendChild(h);
      }
    }
    // Rotation knob above the top-center edge.
    const knobY = box.y - 16 / zoom;
    const stem = el("line", {
      x1: box.x + box.w / 2,
      y1: box.y,
      x2: box.x + box.w / 2,
      y2: knobY,
      stroke: "#1e90ff",
      "stroke-width": 1 / zoom,
    });
    g.appendChild(stem);
    const knob = el("circle", {
      cx: box.x + box.w / 2,
      cy: knobY,
      r: 5 / zoom,
      fill: "#ffffff",
      stroke: "#1e90ff",
      "stroke-width": 1 / zoom,
    });
    knob.dataset.rotate = "1";
    g.appendChild(knob);
    frag.appendChild(g);
  } else if (list.length > 1) {
    for (const o of list) frag.appendChild(outlineRect(bbox(o), zoom, false));
    const u = unionBox(list);
    if (u) frag.appendChild(outlineRect(u, zoom, true));
  }

  if (marquee) {
    const m = el("rect", {
      x: marquee.x,
      y: marquee.y,
      width: marquee.w,
      height: marquee.h,
      fill: "rgb(30 144 255 / 0.12)",
      stroke: "#1e90ff",
      "stroke-width": 1 / zoom,
      "stroke-dasharray": `${2 / zoom} ${2 / zoom}`,
    });
    frag.appendChild(m);
  }

  overlay.replaceChildren(frag);
}
