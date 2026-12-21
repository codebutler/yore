// Native glyph realization for the renderer-owned Glyph widget. The layers
// and the corner badge are placed with the geometry the Skia painter uses
// (glyph-layout.ts), as inline styles, so the two renderers cannot place a
// glyph differently.

import { cachedDataUrlFromPixels } from "../../canvas.ts";
import {
  GLYPH_BADGE_CHROME,
  lagoonFolder,
  lagoonFolderInset,
  LAGOON_SHARED_BADGE,
  GLYPH_DEFAULTS,
  GLYPH_SYNC_PERIOD_MS,
  glyphBadge,
  glyphIconLayers,
  glyphMetrics,
} from "../glyph-layout.ts";
import type { GlyphState, Rect } from "../types.ts";
import { cssColor as color } from "./css-color.ts";
import { spinKeyframes } from "./paint-css.ts";
import { paintIconMask } from "./icon-mask.ts";

// glyph-layout's geometry is laid out on a nominal box; Skia runs it on the
// glyph's laid-out box. A layer keeps the edge or centre it hangs from (an
// anchor, 0 = left/top, 1 = right/bottom) so it lands where Skia puts it
// whatever size the box is laid out at.
function place(element: HTMLElement, rect: Rect, box: number, x: number, y: number): void {
  const at = (anchor: number, offset: number) =>
    `calc(${String(anchor * 100)}% + ${String(offset - anchor * box)}px)`;
  Object.assign(element.style, {
    position: "absolute",
    left: at(x, rect.left),
    top: at(y, rect.top),
    width: `${String(rect.width)}px`,
    height: `${String(rect.height)}px`,
  });
}

const LAYER_ANCHOR = {
  base: [0.5, 0.5],
  inside: [0.5, GLYPH_DEFAULTS.insideTop],
  overlay: [1, 1],
} as const;

function haloFilter(halo: string, distance: number): string {
  return [
    [distance, 0],
    [-distance, 0],
    [0, distance],
    [0, -distance],
  ]
    .map(([x, y]) => `drop-shadow(${String(x)}px ${String(y)}px 0 ${halo})`)
    .join(" ");
}

// The inline values glyphBoxStyle last wrote, per element. An authored
// layout value (the widget's own width, position…) is never overwritten, as
// scene-layout lets the widget's layout win over the glyph's box.
const owned = new WeakMap<CSSStyleDeclaration, Map<string, string>>();

/** The glyph box itself: its size, and the accent its base layer takes. */
export function glyphBoxStyle(style: CSSStyleDeclaration, glyph: GlyphState | undefined): void {
  let mine = owned.get(style);
  if (!mine) owned.set(style, (mine = new Map<string, string>()));
  const box = glyph ? `${String(glyph.metrics.box)}px` : "";
  const values: [string, string][] = [
    ["position", glyph ? "relative" : ""],
    ["width", box],
    ["height", box],
    ["flex-grow", glyph ? "0" : ""],
    ["flex-shrink", glyph ? "0" : ""],
    [
      "color",
      !glyph
        ? ""
        : glyph.inheritForeground
          ? "inherit"
          : color({ token: "accent", opacity: glyphMetrics(glyph).accent }),
    ],
  ];
  for (const [property, value] of values) {
    const current = style.getPropertyValue(property);
    if (current !== "" && current !== mine.get(property)) continue;
    if (value) style.setProperty(property, value);
    else style.removeProperty(property);
    mine.set(property, style.getPropertyValue(property));
  }
}

export function paintGlyph(container: HTMLElement, glyph: GlyphState): void {
  const spec = glyph.spec;
  if (!spec) return;
  container.style.filter = glyph.shadow
    ? `drop-shadow(${String(GLYPH_DEFAULTS.shadowOffset)}px ${String(GLYPH_DEFAULTS.shadowOffset)}px ${String(GLYPH_DEFAULTS.shadowBlur)}px ${color(glyph.shadow)})`
    : "";
  const bounds: Rect = {
    left: 0,
    top: 0,
    right: glyph.metrics.box,
    bottom: glyph.metrics.box,
    width: glyph.metrics.box,
    height: glyph.metrics.box,
  };
  const image =
    typeof spec === "string"
      ? ""
      : spec.img ||
        spec.avatarImg ||
        spec.fileImg ||
        (spec.pixels ? cachedDataUrlFromPixels(spec.pixels) : "");
  if (image && typeof spec !== "string") {
    const element = document.createElement("img");
    // The root's generated theme variable follows the colour scheme.
    if (spec.img) {
      element.className = "yore-blueprint-img";
      element.style.filter = "var(--blueprint-filter)";
    }
    Object.assign(element.style, {
      position: "absolute",
      inset: "0",
      width: "100%",
      height: "100%",
    });
    element.style.objectFit = "contain";
    element.style.imageRendering = "pixelated";
    element.src = image;
    element.alt = "";
    container.appendChild(element);
  }
  const folder = lagoonFolder(glyph);
  for (const layer of glyphIconLayers(glyph, bounds)) {
    const name = layer.icon.replace(/^px-/, "");
    const icon = document.createElement("span");
    // The role class is a marker for probes; nothing styles it.
    const role = layer.role === "base" ? "" : ` yore-glyph-${layer.role}`;
    icon.className = `px-icon px-${name}${role}`;
    const [x, y] = LAYER_ANCHOR[layer.role];
    place(icon, layer.rect, glyph.metrics.box, x, y);
    paintIconMask(
      icon,
      name,
      { display: false, align: false },
      layer.role === "base" ? folder?.asset : undefined,
    );
    if (layer.role === "inside" && folder && layer.rect.width > 0) {
      if (folder.integrated) icon.style.opacity = "var(--lagoon-original, 1)";
      else {
        const inset = lagoonFolderInset(glyph.metrics.icon, layer.rect);
        icon.style.transformOrigin = "top left";
        icon.style.transform = `var(--lagoon-transform, translate(${String(inset.left - layer.rect.left)}px, ${String(inset.top - layer.rect.top)}px) scale(${String(inset.width / layer.rect.width)}))`;
      }
    }
    if (layer.role !== "base") icon.style.color = color({ token: "accent", opacity: 1 });
    if (layer.role === "overlay")
      icon.style.filter = haloFilter(color({ token: "window" }), GLYPH_DEFAULTS.overlayHalo);
    container.appendChild(icon);
  }
  const badge = glyphBadge(glyph, bounds);
  if (badge) {
    const { background, border, symbol } = GLYPH_BADGE_CHROME;
    const box = document.createElement("span");
    place(box, badge.box, glyph.metrics.box, 0, 1);
    Object.assign(box.style, {
      boxSizing: "border-box",
      background: color(background),
      border: `${String(border.width)}px ${border.pattern} ${color(border.color)}`,
    });
    const mark = document.createElement("span");
    place(mark, badge.symbol, glyph.metrics.box, 0, 1);
    const mask = `url("${new URL(`../../../../${badge.asset}`, import.meta.url).href}") center/contain no-repeat`;
    Object.assign(mark.style, {
      backgroundColor: color(symbol),
      mask,
      webkitMask: mask,
    });
    if (badge.kind === "syncing")
      mark.style.animation = `${spinKeyframes("z")} ${String(GLYPH_SYNC_PERIOD_MS)}ms linear infinite`;
    if (badge.kind === "shared") {
      box.style.opacity = mark.style.opacity = "var(--lagoon-original, 1)";
      const sharedArt = document.createElement("span");
      place(sharedArt, badge.box, glyph.metrics.box, 0, 1);
      sharedArt.style.background = `url("${new URL(`../../../../${LAGOON_SHARED_BADGE}`, import.meta.url).href}") center/contain no-repeat`;
      sharedArt.style.opacity = "var(--lagoon-art, 0)";
      container.appendChild(sharedArt);
    }
    container.append(box, mark);
  }
}
