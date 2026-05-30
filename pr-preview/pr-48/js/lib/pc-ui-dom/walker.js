// Primitive-tree walker for the DOM backend. Consumes the
// {kind:"box"|"text"|"image", style, ...} trees from js/lib/pc-ui/
// and produces a DOM subtree under a parent container.
//
// Reactivity: any prop whose value is a FUNCTION becomes a tracked
// Solid effect — read inside the effect, patch the corresponding
// element/attribute. Children that are functions returning an array
// re-reconcile on change (destroy/recreate the slot — same shape as
// the canvas walker).
//
// Style → className via the per-window emotion `css()` instance
// (activeCss.current). The recipe + state branches the recipes
// emit (`&:hover`, `&.is-active`) are handed straight to emotion,
// which generates the matching CSS once per unique style object.

import { createRoot, createEffect } from "solid-js";
import { activeCss } from "./active-emotion.js";
import { resolveIconUrl } from "../pc-ui-recipes/icon.js";
import { tracksToCss, placementToCss, normalizeGap } from "../pc-ui-recipes/grid.js";

function build(prim) {
  if (prim.kind === "text") return buildText(prim);
  if (prim.kind === "image") return buildImage(prim);
  if (prim.kind === "canvas") return buildCanvas(prim);
  return buildBox(prim);
}

function buildCanvas(prim) {
  const el = document.createElement("canvas");
  el.dataset.pcui = "canvas";
  if (prim.width != null) el.width = prim.width;
  if (prim.height != null) el.height = prim.height;
  if (prim.className) el.className = prim.className;
  // Reactive draw — re-runs whenever any signal `draw` reads changes.
  if (typeof prim.draw === "function") {
    createEffect(() => prim.draw(el.getContext("2d")));
  }
  return el;
}

function buildBox(prim) {
  const el = document.createElement("div");
  el.dataset.pcui = "box";
  applyStyle(el, prim.style);
  // Attach children — same reactive-children handling as the
  // canvas walker.
  for (const c of prim.children) {
    if (typeof c === "function") {
      installReactiveChildren(el, c);
    } else {
      el.appendChild(build(c));
    }
  }
  return el;
}

function buildText(prim) {
  const el = document.createElement("span");
  el.dataset.pcui = "text";
  applyStyle(el, prim.style);
  applyText(el, prim.value);
  return el;
}

function buildImage(prim) {
  // Image renders as a span with mask-image / background-color so
  // the icon recolors from `currentColor`. Same trick the old
  // pc-ui-dom/icon used; the only difference is the URL is already
  // resolved (no class-based registry lookup).
  const el = document.createElement("span");
  el.dataset.pcui = "image";
  applyStyle(el, prim.style);
  applyImageSrc(el, prim.src);
  return el;
}

function applyStyle(el, style) {
  if (typeof style === "function") {
    createEffect(() => writeStyle(el, style()));
  } else {
    writeStyle(el, style);
  }
}

function writeStyle(el, style) {
  if (!style) {
    el.className = "";
    return;
  }
  // Pull off non-CSS hints we own at this layer.
  const {
    onClick,
    state,
    gridColumn,
    gridRow,
    className,
    gridTemplateColumns,
    gridTemplateRows,
    gap,
    ...rest
  } = style;
  // Stringify the grid + gap shapes that the universal widgets pass
  // through as raw values (track-helper arrays, numeric col counts,
  // {x,y} gap objects). emotion css() consumes plain CSS strings.
  if (gridTemplateColumns != null) rest.gridTemplateColumns = tracksToCss(gridTemplateColumns);
  if (gridTemplateRows != null) rest.gridTemplateRows = tracksToCss(gridTemplateRows);
  if (gap != null) {
    const g = normalizeGap(gap);
    if (g) rest.gap = `${g.row}px ${g.column}px`;
  }

  // Wire `onClick` as a DOM event listener (idempotent: detach prev).
  if (onClick != null) {
    if (el._pcuiClick) el.removeEventListener("click", el._pcuiClick);
    el.addEventListener("click", onClick);
    el._pcuiClick = onClick;
  }

  // Recipe state branches arrive flattened into rest (e.g. "&:hover");
  // emotion css() consumes them directly. We only need to push the
  // `state: "active"` hint into a class.
  const css = activeCss.current;
  const cls = [];
  if (css) cls.push(css(rest));
  if (state === "active") cls.push("is-active");
  if (className) cls.push(className);
  el.className = cls.join(" ");

  // grid-column / grid-row don't go through emotion (they're
  // per-instance, not per-style-config). Inline-style them.
  if (gridColumn != null) {
    el.style.gridColumn = placementToCss(gridColumn) || "";
  } else {
    el.style.removeProperty("grid-column");
  }
  if (gridRow != null) {
    el.style.gridRow = placementToCss(gridRow) || "";
  } else {
    el.style.removeProperty("grid-row");
  }
}

function applyText(el, value) {
  if (typeof value === "function") {
    createEffect(() => {
      el.textContent = String(value() ?? "");
    });
  } else {
    el.textContent = String(value ?? "");
  }
}

function applyImageSrc(el, src) {
  if (typeof src === "function") {
    createEffect(() => writeImageSrc(el, src()));
  } else {
    writeImageSrc(el, src);
  }
}

function writeImageSrc(el, src) {
  if (!src) {
    el.style.maskImage = "";
    el.style.webkitMaskImage = "";
    el.style.backgroundColor = "";
    return;
  }
  el.style.maskImage = `url(${src})`;
  el.style.webkitMaskImage = `url(${src})`;
  el.style.backgroundColor = "currentColor";
  el.style.display = "inline-block";
  el.style.maskSize = "contain";
  el.style.webkitMaskSize = "contain";
  el.style.maskRepeat = "no-repeat";
  el.style.webkitMaskRepeat = "no-repeat";
}

function installReactiveChildren(parent, getter) {
  let prev = [];
  createEffect(() => {
    const result = getter();
    for (const n of prev) n.remove();
    prev = [];
    const list = Array.isArray(result) ? result : result ? [result] : [];
    for (const prim of list) {
      if (prim == null || prim === false) continue;
      const child = build(prim);
      parent.appendChild(child);
      prev.push(child);
    }
  });
}

// Render a widget function into a container element. Returns dispose.
export function render(componentFn, container) {
  let dispose = () => {};
  createRoot((d) => {
    dispose = d;
    const tree = componentFn();
    const node = build(tree);
    container.appendChild(node);
  });
  return () => {
    dispose();
    while (container.firstChild) container.removeChild(container.firstChild);
  };
}

// Re-exported so define-app.js can still resolve icon URLs at the
// app layer for chrome (titlebars, etc.) without importing recipes.
export { resolveIconUrl };
