// Render a card into a target div. Used by author + present modes.
//
// Layers (bottom-to-top): bg paint, bg objects, card paint, card objects.
// Bg-layer DOM is stamped with data-layer="bg"; card-layer with
// data-layer="card". Click handlers and the author's selection logic
// use that attribute to resolve the right objects array.
//
// DOM-typed driver (a companion module of slide-window.ts's `.hostEl()`
// stage — stamps card DOM into a target element): checked with the real
// `dom` lib by tsconfig.drivers.json (whose `files` list also exempts it
// from the no-DOM gate), zero `any`. Card/background/object shapes are
// the structural types slide-window.ts already exports (`import type`
// only, so this doesn't create a runtime import cycle with its caller).

import { hasFormatting, renderRich } from "./rich.ts";
import type { SlideCard, SlideBackground, SlideObj } from "./slide-window.ts";

export interface RenderOpts {
  mode?: "author" | "present";
  width?: number;
  height?: number;
}

export function renderCard(
  targetEl: HTMLElement,
  card: SlideCard,
  background: SlideBackground | null | undefined,
  opts: RenderOpts = {},
): void {
  const mode = opts.mode || "author";
  const width = opts.width || 640;
  const height = opts.height || 400;

  targetEl.replaceChildren();
  targetEl.style.width = width + "px";
  targetEl.style.height = height + "px";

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
}

function appendPaintCanvas(
  targetEl: HTMLElement,
  dataURL: string,
  width: number,
  height: number,
  layer: string,
): void {
  const canvas = document.createElement("canvas");
  canvas.className = "slide-paint";
  canvas.dataset.layer = layer;
  canvas.width = width;
  canvas.height = height;
  if (dataURL) {
    const img = new Image();
    img.onload = () => canvas.getContext("2d")?.drawImage(img, 0, 0);
    img.src = dataURL;
  }
  targetEl.appendChild(canvas);
}

function buildObjectEl(obj: SlideObj, mode: "author" | "present", layer: string): HTMLElement {
  const el = document.createElement("div");
  el.className = "slide-obj slide-obj-" + obj.kind;
  el.dataset.id = obj.id;
  el.dataset.layer = layer;
  el.style.left = obj.x + "px";
  el.style.top = obj.y + "px";
  el.style.width = obj.w + "px";
  el.style.height = obj.h + "px";

  if (obj.kind === "text") {
    if (hasFormatting(obj.rich)) renderRich(el, obj.rich);
    else el.textContent = obj.content || "";
  } else if (obj.kind === "button") {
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
    handle.className = "slide-resize";
    el.appendChild(handle);
  }
  return el;
}

const SVG_NS = "http://www.w3.org/2000/svg";

// Vector shape (rect / ellipse / line) drawn as an inline SVG that fills
// the object box. viewBox matches the object's pixel size so stroke-width
// reads in real pixels after a render; preserveAspectRatio="none" lets it
// stretch with the box during a live resize until the next full render.
function buildShapeSvg(obj: SlideObj): SVGElement {
  const w = Math.max(1, obj.w),
    h = Math.max(1, obj.h);
  const sw = Number.isFinite(obj.strokeWidth) ? obj.strokeWidth! : 2;
  const stroke = obj.stroke || "#000000";
  const fill = obj.fill && obj.fill !== "none" ? obj.fill : "none";
  const inset = sw / 2;

  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", "100%");
  svg.setAttribute("height", "100%");
  svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
  svg.setAttribute("preserveAspectRatio", "none");

  let shape: SVGElement;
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
