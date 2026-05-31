// Render a card into a target div. Used by author + present modes.
//
// Layers (bottom-to-top): bg paint, bg objects, card paint, card objects.
// Bg-layer DOM is stamped with data-layer="bg"; card-layer with
// data-layer="card". Click handlers and the author's selection logic
// use that attribute to resolve the right objects array.
//
// Every element's visual styling lives inline (Phase 2 — no shared
// style.css). Author/paint/play modules layer on top: the resize handle
// flips to display:block when its parent object is selected, paint mode
// toggles pointer-events on objects, etc.

import { hasFormatting, renderRich } from "./rich.js";

export function renderCard(targetEl, card, background, opts = {}) {
  const mode = opts.mode || "author";
  const width = opts.width || 640;
  const height = opts.height || 400;

  targetEl.replaceChildren();
  targetEl.style.width = width + "px";
  targetEl.style.height = height + "px";
  // .slide-card was { position: relative; overflow: hidden; } — needed for
  // absolute-positioned object children + the canvas paint layers.
  targetEl.style.position = "relative";
  targetEl.style.overflow = "hidden";

  appendPaintCanvas(targetEl, background?.paint || "", width, height, "bg");
  if (background) {
    for (const obj of background.objects) {
      targetEl.appendChild(buildObjectEl(obj, mode, "bg"));
    }
  }

  appendPaintCanvas(targetEl, card.paint || "", width, height, "card");
  for (const obj of card.objects) {
    targetEl.appendChild(buildObjectEl(obj, mode, "card"));
  }

  // Apply current layer dim. Author mode dims the inactive layer; present
  // mode has no notion of an edit layer and gets full opacity throughout.
  if (mode === "author") applyLayerDim(targetEl);
}

// Re-apply layer-dim opacity on every object/canvas in `cardEl` based on
// the host's data-edit-layer attribute. Called after renderCard() (which
// rebuilds children) and from author.js's syncLayerUI() when the user
// toggles the bg-edit chip.
//
// The host (cb-body, shadow root host) carries `data-edit-layer="bg"` while
// the bg layer is being edited — author.js sets/clears it. When the
// attribute is absent (or anything other than "bg"), the card layer is the
// active one. We resolve the host via cardEl.getRootNode().host because
// the card lives inside the per-window shadow.
export function applyLayerDim(cardEl) {
  const root = /** @type {any} */ (cardEl.getRootNode?.());
  const host = /** @type {HTMLElement | null} */ (root?.host || null);
  const editLayer = host?.dataset?.editLayer === "bg" ? "bg" : "card";
  for (const node of cardEl.children) {
    const layer = /** @type {HTMLElement} */ (node).dataset.layer;
    if (!layer) continue;
    const isActive = layer === editLayer;
    // Editing card → bg dims to 0.55. Editing bg → card dims to 0.35.
    const inactiveAlpha = editLayer === "bg" ? "0.35" : "0.55";
    /** @type {HTMLElement} */ (node).style.opacity = isActive ? "1" : inactiveAlpha;
  }
}

function appendPaintCanvas(targetEl, dataURL, width, height, layer) {
  const canvas = document.createElement("canvas");
  // Marker so paint-tool.js can locate the right canvas via [data-paint]
  // (replaces the former `.slide-paint` class).
  canvas.dataset.paint = "1";
  canvas.dataset.layer = layer;
  canvas.width = width;
  canvas.height = height;
  // Former .slide-card canvas.slide-paint rule.
  canvas.style.position = "absolute";
  canvas.style.inset = "0";
  canvas.style.imageRendering = "pixelated";
  if (dataURL) {
    const img = new Image();
    img.onload = () => canvas.getContext("2d").drawImage(img, 0, 0);
    img.src = dataURL;
  }
  targetEl.appendChild(canvas);
}

function buildObjectEl(obj, mode, layer) {
  const el = document.createElement("div");
  // Marker hooks formerly carried by .slide-obj + .slide-obj-<kind>.
  // Author/paint/play modules query via [data-obj] / [data-kind].
  el.dataset.obj = "1";
  el.dataset.kind = obj.kind;
  el.dataset.id = obj.id;
  el.dataset.layer = layer;
  // Former .slide-obj rule.
  el.style.position = "absolute";
  el.style.boxSizing = "border-box";
  el.style.left = obj.x + "px";
  el.style.top = obj.y + "px";
  el.style.width = obj.w + "px";
  el.style.height = obj.h + "px";

  if (obj.kind === "text") {
    // Former .slide-obj-text rule.
    el.style.padding = "4px 6px";
    el.style.font = "14px/1.3 'VT323', monospace";
    el.style.color = "rgb(var(--c-fg))";
    el.style.overflow = "hidden";
    if (hasFormatting(obj.rich)) renderRich(el, obj.rich);
    else el.textContent = obj.content || "";
  } else if (obj.kind === "button") {
    // Former .slide-obj-button rule.
    el.style.display = "flex";
    el.style.alignItems = "center";
    el.style.justifyContent = "center";
    el.style.background = "var(--bg-button)";
    el.style.border = "1px solid rgb(var(--c-fg) / 0.4)";
    el.style.borderRadius = "4px";
    el.style.font = "14px/1 'VT323', monospace";
    el.style.color = "rgb(var(--c-fg))";
    el.style.userSelect = "none";
    if (mode === "present") el.style.cursor = "var(--cursor-pointer)";
    el.textContent = obj.label || "Button";
  } else if (obj.kind === "image" && obj.src) {
    const img = document.createElement("img");
    img.src = obj.src;
    img.style.width = "100%";
    img.style.height = "100%";
    img.style.objectFit = "fill";
    img.draggable = false;
    el.appendChild(img);
  } else if (obj.kind === "shape") {
    el.appendChild(buildShapeSvg(obj));
  }

  if (mode === "author") {
    const handle = document.createElement("div");
    handle.dataset.resize = "1";
    // Former .slide-obj .slide-resize rule.
    handle.style.position = "absolute";
    handle.style.right = "-4px";
    handle.style.bottom = "-4px";
    handle.style.width = "8px";
    handle.style.height = "8px";
    handle.style.background = "rgb(var(--c-accent))";
    handle.style.cursor = "var(--cursor-nwse-resize)";
    // Hidden until the parent object is selected — author.js's select()
    // toggles display:block on the handle of the selected object.
    handle.style.display = "none";
    el.appendChild(handle);
  }
  return el;
}

const SVG_NS = "http://www.w3.org/2000/svg";

// Vector shape (rect / ellipse / line) drawn as an inline SVG that fills
// the object box. viewBox matches the object's pixel size so stroke-width
// reads in real pixels after a render; preserveAspectRatio="none" lets it
// stretch with the box during a live resize until the next full render.
function buildShapeSvg(obj) {
  const w = Math.max(1, obj.w),
    h = Math.max(1, obj.h);
  const sw = Number.isFinite(obj.strokeWidth) ? obj.strokeWidth : 2;
  const stroke = obj.stroke || "#000000";
  const fill = obj.fill && obj.fill !== "none" ? obj.fill : "none";
  const inset = sw / 2;

  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", "100%");
  svg.setAttribute("height", "100%");
  svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
  svg.setAttribute("preserveAspectRatio", "none");
  // Former .slide-obj-shape > svg rule.
  svg.style.display = "block";
  svg.style.width = "100%";
  svg.style.height = "100%";
  svg.style.overflow = "visible";

  let shape;
  if (obj.shape === "ellipse") {
    shape = document.createElementNS(SVG_NS, "ellipse");
    shape.setAttribute("cx", String(w / 2));
    shape.setAttribute("cy", String(h / 2));
    shape.setAttribute("rx", String(Math.max(0, w / 2 - inset)));
    shape.setAttribute("ry", String(Math.max(0, h / 2 - inset)));
  } else if (obj.shape === "line") {
    shape = document.createElementNS(SVG_NS, "line");
    shape.setAttribute("x1", String(inset));
    shape.setAttribute("y1", String(inset));
    shape.setAttribute("x2", String(w - inset));
    shape.setAttribute("y2", String(h - inset));
  } else {
    shape = document.createElementNS(SVG_NS, "rect");
    shape.setAttribute("x", String(inset));
    shape.setAttribute("y", String(inset));
    shape.setAttribute("width", String(Math.max(0, w - sw)));
    shape.setAttribute("height", String(Math.max(0, h - sw)));
  }
  shape.setAttribute("stroke", stroke);
  shape.setAttribute("stroke-width", String(sw));
  shape.setAttribute("fill", obj.shape === "line" ? "none" : fill);
  shape.setAttribute("stroke-linecap", "round");
  svg.appendChild(shape);
  return svg;
}
