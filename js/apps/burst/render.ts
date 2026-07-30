// Burst — scene graph → SVG. Renders the document tree into the document
// <svg> (gradients + live-effect filters live in a shared <defs>), and draws
// selection chrome (bounding box + 8 resize handles) into the separate
// overlay <svg> so handles never appear in exports. DOM-free: accepts opaque
// SVG creation capabilities from burst-window.ts (the DOM driver), so render.ts
// never names DOM types. The document shapes are the structural types burst-window.ts
// already defines (BurstDoc/BurstObj/BurstBox/BurstPathPoint/BurstSymbol), imported
// type-only so there's no runtime cycle. model.ts stays untyped JS.

import { bbox, unionBox } from "./model.ts";
import type {
  BurstDoc,
  BurstObj,
  BurstBox,
  BurstPathPoint,
  BurstSymbol,
  BurstStroke,
  BurstEffect,
  BurstSlice,
} from "./burst-window.ts";
import type { BurstFillStop } from "./panels.ts";

type AttrValue = string | number;

// Opaque SVG element handle from the burst-window driver
interface SvgEl {
  appendChild(child: SvgEl | unknown): void;
  setAttribute(name: string, value: string): void;
  setAttributeNS(ns: string, name: string, value: string): void;
  replaceChildren(...children: (SvgEl | unknown)[]): void;
  textContent: string | null;
  dataset: Record<string, string | undefined>;
}

// Opaque SVG surface capability provided by burst-window.ts
export interface SvgSurface {
  el(name: string, attrs: Record<string, AttrValue>): SvgEl;
  createFragment(): unknown;
}

// ── Fills ─────────────────────────────────────────────────────────────
// Returns a paint value (color or url(#id)), registering a gradient into
// `defs` for the non-solid cases.
function fillValue(obj: BurstObj, defs: SvgEl | null, svg: SvgSurface): string {
  const fill = obj.fill;
  if (!fill) return "none";
  if (fill.type === "solid") return fill.color;
  if (!defs) return fill.stops?.[0]?.color || "none";
  const id = `bf-grad-${obj.id}`;
  defs.appendChild(buildGradient(fill, id, svg));
  return `url(#${id})`;
}

function buildGradient(
  fill:
    | { type: "linear"; angle?: number; stops: BurstFillStop[] }
    | { type: "radial"; stops: BurstFillStop[] },
  id: string,
  svg: SvgSurface,
): SvgEl {
  let grad: SvgEl;
  if (fill.type === "linear") {
    const rad = ((fill.angle ?? 90) * Math.PI) / 180;
    const dx = Math.cos(rad) / 2;
    const dy = Math.sin(rad) / 2;
    grad = svg.el("linearGradient", {
      id,
      x1: 0.5 - dx,
      y1: 0.5 - dy,
      x2: 0.5 + dx,
      y2: 0.5 + dy,
    });
  } else {
    grad = svg.el("radialGradient", { id });
  }
  for (const s of fill.stops || []) {
    grad.appendChild(svg.el("stop", { offset: s.offset, "stop-color": s.color }));
  }
  return grad;
}

function applyPaint(node: SvgEl, obj: BurstObj, defs: SvgEl | null, svg: SvgSurface): void {
  node.setAttribute("fill", fillValue(obj, defs, svg));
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
function applyEffects(node: SvgEl, obj: BurstObj, defs: SvgEl | null, svg: SvgSurface): void {
  if (!defs || !obj.effects?.length) return;
  const id = `bf-filt-${obj.id}`;
  defs.appendChild(buildFilter(obj.effects, id, svg));
  node.setAttribute("filter", `url(#${id})`);
}

export function buildFilter(effects: BurstEffect[], id: string, svg: SvgSurface): SvgEl {
  // Generous region so shadows/blurs aren't clipped.
  const filter = svg.el("filter", {
    id,
    x: "-50%",
    y: "-50%",
    width: "200%",
    height: "200%",
  });
  let prev = "SourceGraphic";
  let n = 0;
  const next = (): string => `bfr${n++}`;
  for (const fx of effects) {
    if (fx.type === "shadow" || fx.type === "glow") {
      const result = next();
      filter.appendChild(
        svg.el("feDropShadow", {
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
      filter.appendChild(svg.el("feGaussianBlur", { in: prev, stdDeviation: fx.amount, result }));
      prev = result;
    } else if (fx.type === "adjust") {
      const sat = next();
      filter.appendChild(
        svg.el("feColorMatrix", {
          in: prev,
          type: "saturate",
          values: fx.saturation ?? 1,
          result: sat,
        }),
      );
      const bri = next();
      const ct = svg.el("feComponentTransfer", { in: sat, result: bri });
      for (const ch of ["R", "G", "B"] as const) {
        ct.appendChild(svg.el(`feFunc${ch}`, { type: "linear", slope: fx.brightness ?? 1 }));
      }
      filter.appendChild(ct);
      prev = bri;
    }
  }
  return filter;
}

// Bare geometry element (no paint) for rect/ellipse/path — used for the
// node itself and for clip/mask copies when stroke alignment isn't centered.
function geomEl(obj: BurstObj, svg: SvgSurface): SvgEl | null {
  if (obj.kind === "rect") {
    const r = svg.el("rect", { x: obj.x, y: obj.y, width: obj.w, height: obj.h });
    if (obj.rx) {
      r.setAttribute("rx", String(obj.rx));
      r.setAttribute("ry", String(obj.rx));
    }
    return r;
  }
  if (obj.kind === "ellipse") {
    return svg.el("ellipse", {
      cx: obj.x + obj.w / 2,
      cy: obj.y + obj.h / 2,
      rx: obj.w / 2,
      ry: obj.h / 2,
    });
  }
  if (obj.kind === "path") {
    const p = svg.el("path", { d: pathData(obj) });
    if (obj.subpaths) p.setAttribute("fill-rule", "evenodd");
    return p;
  }
  return null;
}

function strokeAttrs(node: SvgEl, stroke: BurstStroke, width: number): void {
  node.setAttribute("stroke", stroke.color);
  node.setAttribute("stroke-width", String(width));
  if (stroke.cap) node.setAttribute("stroke-linecap", stroke.cap);
  if (stroke.join) node.setAttribute("stroke-linejoin", stroke.join);
  if (stroke.dash?.length) node.setAttribute("stroke-dasharray", stroke.dash.join(" "));
}

// Inside/outside stroke alignment: SVG centers strokes, so split into a fill
// layer plus a double-width stroke layer that's clipped to the shape
// (inside) or masked out of its interior (outside).
function strokeAlignedNode(obj: BurstObj, defs: SvgEl, svg: SvgSurface): SvgEl {
  const g = svg.el("g", {});
  const id = obj.id;
  const stroke = obj.stroke!; // isAlignedStroke() already guaranteed a stroke
  const fillEl = geomEl(obj, svg)!; // ...and a rect/ellipse/path kind
  fillEl.setAttribute("fill", fillValue(obj, defs, svg));
  g.appendChild(fillEl);

  const strokeEl = geomEl(obj, svg)!;
  strokeEl.setAttribute("fill", "none");
  strokeAttrs(strokeEl, stroke, stroke.width * 2);
  if (stroke.align === "inside") {
    const clip = svg.el("clipPath", { id: `bf-sclip-${id}` });
    clip.appendChild(geomEl(obj, svg)!);
    defs.appendChild(clip);
    strokeEl.setAttribute("clip-path", `url(#bf-sclip-${id})`);
  } else {
    const b: BurstBox = bbox(obj);
    const pad = stroke.width + 2;
    const mask = svg.el("mask", { id: `bf-smask-${id}` });
    mask.appendChild(
      svg.el("rect", {
        x: b.x - pad,
        y: b.y - pad,
        width: b.w + 2 * pad,
        height: b.h + 2 * pad,
        fill: "white",
      }),
    );
    const black = geomEl(obj, svg)!;
    black.setAttribute("fill", "black");
    mask.appendChild(black);
    defs.appendChild(mask);
    strokeEl.setAttribute("mask", `url(#bf-smask-${id})`);
  }
  g.appendChild(strokeEl);
  if (obj.opacity != null && obj.opacity < 1) g.setAttribute("opacity", String(obj.opacity));
  return g;
}

function isAlignedStroke(obj: BurstObj): boolean {
  return !!(
    obj.stroke &&
    obj.stroke.width > 0 &&
    obj.stroke.align &&
    obj.stroke.align !== "center" &&
    (obj.kind === "rect" || obj.kind === "ellipse" || obj.kind === "path")
  );
}

/** Build the SVG element for a single object. `symbols` resolves instances. */
export function renderObject(
  obj: BurstObj,
  defs: SvgEl | null = null,
  symbols: BurstSymbol[] | null = null,
  svg: SvgSurface | null = null,
): SvgEl | null {
  const _svg = svg!; // Will be provided by caller
  let node: SvgEl;
  if (obj.kind === "instance") {
    node = _svg.el("g", {});
    const master = (symbols || []).find((s) => s.id === obj.symbolId);
    if (master) {
      const sx = master.w ? obj.w / master.w : 1;
      const sy = master.h ? obj.h / master.h : 1;
      const inner = _svg.el("g", { transform: `translate(${obj.x} ${obj.y}) scale(${sx} ${sy})` });
      for (const child of master.children || []) {
        const c = renderObject(child, defs, symbols, _svg);
        if (c) inner.appendChild(c);
      }
      node.appendChild(inner);
    }
    if (obj.opacity != null && obj.opacity < 1) node.setAttribute("opacity", String(obj.opacity));
    applyEffects(node, obj, defs, _svg);
    if (obj.rotation) {
      const b: BurstBox = bbox(obj);
      node.setAttribute("transform", `rotate(${obj.rotation} ${b.x + b.w / 2} ${b.y + b.h / 2})`);
    }
    node.dataset.id = String(obj.id);
    return node;
  }
  if (defs && isAlignedStroke(obj)) {
    node = strokeAlignedNode(obj, defs, _svg);
  } else if (obj.kind === "rect") {
    node = _svg.el("rect", { x: obj.x, y: obj.y, width: obj.w, height: obj.h });
    if (obj.rx) {
      node.setAttribute("rx", String(obj.rx));
      node.setAttribute("ry", String(obj.rx));
    }
    applyPaint(node, obj, defs, _svg);
  } else if (obj.kind === "ellipse") {
    node = _svg.el("ellipse", {
      cx: obj.x + obj.w / 2,
      cy: obj.y + obj.h / 2,
      rx: obj.w / 2,
      ry: obj.h / 2,
    });
    applyPaint(node, obj, defs, _svg);
  } else if (obj.kind === "line") {
    node = _svg.el("line", { x1: obj.x, y1: obj.y, x2: obj.x2!, y2: obj.y2! });
    applyPaint(node, obj, defs, _svg);
  } else if (obj.kind === "path") {
    node = _svg.el("path", { d: pathData(obj) });
    if (obj.subpaths) node.setAttribute("fill-rule", "evenodd");
    applyPaint(node, obj, defs, _svg);
  } else if (obj.kind === "bitmap") {
    node = _svg.el("image", { x: obj.x, y: obj.y, width: obj.w, height: obj.h, href: obj.src! });
    node.setAttributeNS("http://www.w3.org/1999/xlink", "href", obj.src!);
    if (obj.opacity != null && obj.opacity < 1) node.setAttribute("opacity", String(obj.opacity));
  } else if (obj.kind === "text") {
    node = renderText(obj, _svg);
  } else if (obj.kind === "group") {
    node = _svg.el("g", {});
    for (const child of obj.children || []) {
      const c = renderObject(child, defs, symbols, _svg);
      if (c) node.appendChild(c);
    }
    if (obj.opacity != null && obj.opacity < 1) node.setAttribute("opacity", String(obj.opacity));
  } else {
    return null;
  }
  applyEffects(node, obj, defs, _svg);
  if (obj.rotation) {
    const bb: BurstBox = bbox(obj);
    node.setAttribute("transform", `rotate(${obj.rotation} ${bb.x + bb.w / 2} ${bb.y + bb.h / 2})`);
  }
  node.dataset.id = String(obj.id);
  return node;
}

// The minimal shape `pathData` needs — any BurstObj satisfies it structurally,
// but callers may also hand it a bare {points, closed} literal (see
// burst-window.ts's pen-tool preview) without the rest of BurstObj's fields.
export interface BurstPathLike {
  points?: BurstPathPoint[];
  subpaths?: { x: number; y: number }[][];
  closed?: boolean;
}

/**
 * SVG path `d`. Each segment is emitted as a cubic — control points come
 * from the anchors' handles (h2 of the start, h1 of the end), defaulting to
 * the anchor itself, so a handle-less segment is a straight line.
 */
export function pathData(obj: BurstPathLike): string {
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

function renderText(obj: BurstObj, svg: SvgSurface): SvgEl {
  const t = svg.el("text", {
    x: obj.x,
    y: obj.y + obj.size!,
    "font-family": obj.font!,
    "font-size": obj.size!,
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
      const span = svg.el("tspan", { x: obj.x, dy: i === 0 ? 0 : obj.size! * obj.lineHeight! });
      span.textContent = line;
      t.appendChild(span);
    });
  }
  return t;
}

/** Render the whole document into the document <svg>. */
export function renderDoc(svgElement: unknown, doc: BurstDoc, surface: SvgSurface): void {
  const svg = svgElement as SvgEl;
  const { width, height } = doc;
  svg.setAttribute("width", String(width));
  svg.setAttribute("height", String(height));
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  const frag = surface.createFragment();
  const defs = surface.el("defs", {});
  (frag as unknown as SvgEl).appendChild(defs);
  if (doc.bg)
    (frag as unknown as SvgEl).appendChild(
      surface.el("rect", { x: 0, y: 0, width, height, fill: doc.bg }),
    );
  for (const layer of doc.layers) {
    if (!layer.visible) continue;
    for (const obj of layer.objects) {
      const node = renderObject(obj, defs, doc.symbols ?? null, surface);
      if (node) (frag as unknown as SvgEl).appendChild(node);
    }
  }
  svg.replaceChildren(frag);
}

// 8 resize handles, named by compass edge/corner.
export const HANDLES = ["nw", "n", "ne", "e", "se", "s", "sw", "w"] as const;
type HandleName = (typeof HANDLES)[number];

/** Handle centers in document coordinates for a given box. */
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

function outlineRect(box: BurstBox, zoom: number, dashed: boolean, svg: SvgSurface): SvgEl {
  const attrs: Record<string, AttrValue> = {
    x: box.x,
    y: box.y,
    width: box.w,
    height: box.h,
    fill: "none",
    stroke: "#1e90ff",
    "stroke-width": 1 / zoom,
  };
  if (dashed) attrs["stroke-dasharray"] = `${3 / zoom} ${2 / zoom}`;
  return svg.el("rect", attrs);
}

/**
 * Anchor-editing overlay for a path: draws each anchor as a square
 * (data-anchor=i) and its handles as circles (data-hpt="i:1|2") with arms,
 * for the subselect tool.
 */
export function drawPathEdit(
  overlay: unknown,
  doc: BurstDoc,
  path: BurstObj,
  zoom = 1,
  svg: SvgSurface | null = null,
): void {
  const _svg = svg!;
  const _overlay = overlay as SvgEl;
  _overlay.setAttribute("width", String(doc.width));
  _overlay.setAttribute("height", String(doc.height));
  _overlay.setAttribute("viewBox", `0 0 ${doc.width} ${doc.height}`);
  const frag = _svg.createFragment();
  const as = 7 / zoom;
  const hr = 4 / zoom;
  const points = path.points ?? [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const handles: [number, number[] | null | undefined][] = [
      [1, p.h1],
      [2, p.h2],
    ];
    for (const [which, h] of handles) {
      if (!h) continue;
      const arm = _svg.el("line", {
        x1: p.x,
        y1: p.y,
        x2: h[0],
        y2: h[1],
        stroke: "#1e90ff",
        "stroke-width": 1 / zoom,
      });
      (frag as unknown as SvgEl).appendChild(arm);
      const dot = _svg.el("circle", { cx: h[0], cy: h[1], r: hr, fill: "#1e90ff" });
      dot.dataset.hpt = `${i}:${which}`;
      (frag as unknown as SvgEl).appendChild(dot);
    }
    const sq = _svg.el("rect", {
      x: p.x - as / 2,
      y: p.y - as / 2,
      width: as,
      height: as,
      fill: "#ffffff",
      stroke: "#1e90ff",
      "stroke-width": 1 / zoom,
    });
    sq.dataset.anchor = String(i);
    (frag as unknown as SvgEl).appendChild(sq);
  }
  _overlay.replaceChildren(frag);
}

/**
 * Draw selection chrome into the overlay <svg>. `objs` is the selected set:
 *   0 → nothing (plus an optional marquee rect)
 *   1 → bounding box + 8 resize handles
 *  >1 → per-object outlines + the union box (no handles — move only)
 * `marquee` is an optional {x,y,w,h} rubber-band rectangle. `zoom` keeps
 * handle/line sizes constant on screen.
 */
export function drawSelection(
  overlay: unknown,
  doc: BurstDoc,
  objs: BurstObj[] | BurstObj | null,
  marquee: BurstBox | null = null,
  zoom = 1,
  slices: BurstSlice[] | null = null,
  svg: SvgSurface | null = null,
): void {
  const _svg = svg!;
  const _overlay = overlay as SvgEl;
  _overlay.setAttribute("width", String(doc.width));
  _overlay.setAttribute("height", String(doc.height));
  _overlay.setAttribute("viewBox", `0 0 ${doc.width} ${doc.height}`);
  const list: BurstObj[] = Array.isArray(objs) ? objs : objs ? [objs] : [];
  const frag = _svg.createFragment();

  // Slice guides (web-export regions) sit under the selection chrome.
  for (const s of slices || []) {
    (frag as unknown as SvgEl).appendChild(
      _svg.el("rect", {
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
    const label = _svg.el("text", {
      x: s.x + 3 / zoom,
      y: s.y + 12 / zoom,
      "font-family": "VT323, monospace",
      "font-size": 12 / zoom,
      fill: "#3f7a26",
    });
    label.textContent = s.name;
    (frag as unknown as SvgEl).appendChild(label);
  }

  if (list.length === 1) {
    const obj = list[0];
    const box: BurstBox = bbox(obj);
    // Selection chrome rotates with the object so the box wraps it visually.
    const g = _svg.el("g", {});
    if (obj.rotation) {
      g.setAttribute(
        "transform",
        `rotate(${obj.rotation} ${box.x + box.w / 2} ${box.y + box.h / 2})`,
      );
    }
    g.appendChild(outlineRect(box, zoom, true, _svg));
    const hs = 6 / zoom;
    // Resize handles only when un-rotated (rotated resize math is deferred).
    if (!obj.rotation) {
      const pts = handlePoints(box);
      for (const name of HANDLES) {
        const [hx, hy] = pts[name];
        const h = _svg.el("rect", {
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
    const stem = _svg.el("line", {
      x1: box.x + box.w / 2,
      y1: box.y,
      x2: box.x + box.w / 2,
      y2: knobY,
      stroke: "#1e90ff",
      "stroke-width": 1 / zoom,
    });
    g.appendChild(stem);
    const knob = _svg.el("circle", {
      cx: box.x + box.w / 2,
      cy: knobY,
      r: 5 / zoom,
      fill: "#ffffff",
      stroke: "#1e90ff",
      "stroke-width": 1 / zoom,
    });
    knob.dataset.rotate = "1";
    g.appendChild(knob);
    (frag as unknown as SvgEl).appendChild(g);
  } else if (list.length > 1) {
    for (const o of list)
      (frag as unknown as SvgEl).appendChild(outlineRect(bbox(o), zoom, false, _svg));
    const u: BurstBox | null = unionBox(list);
    if (u) (frag as unknown as SvgEl).appendChild(outlineRect(u, zoom, true, _svg));
  }

  if (marquee) {
    const m = _svg.el("rect", {
      x: marquee.x,
      y: marquee.y,
      width: marquee.w,
      height: marquee.h,
      fill: "rgb(30 144 255 / 0.12)",
      stroke: "#1e90ff",
      "stroke-width": 1 / zoom,
      "stroke-dasharray": `${2 / zoom} ${2 / zoom}`,
    });
    (frag as unknown as SvgEl).appendChild(m);
  }

  _overlay.replaceChildren(frag);
}
