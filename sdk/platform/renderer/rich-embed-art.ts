import { propertyAt } from "../../std/record.ts";
import { RICH_PICTURE_SOURCE } from "./rich-text-embeds.ts";
// A document's embedded art — a FancyText `svg` and a Clipart `img` — as a
// host without a browser draws it: SVG source for Skia's SVG module, written
// so it draws what Chromium draws inline in Page, and the box the art takes
// in the line. Pure: no host, no fonts loaded, no DOM.

import type { RichTextTreeNode } from "./rich-text-contract.ts";
import { parseRichStyle, richSpecifiedValue } from "./rich-text-style.ts";

const SVG = "http://www.w3.org/2000/svg";
const XLINK = "http://www.w3.org/1999/xlink";

const escapeText = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escapeAttr = (value: string) => escapeText(value).replace(/"/g, "&quot;");

/** Where an embed's art comes from: SVG source, or a file the host reads. */
export type RichEmbedSource =
  | { readonly kind: "svg"; readonly source: string }
  | { readonly kind: "file"; readonly path: string };

/** How an embed flows: in the line, or floated to a side (Page's object
 * layout), with the margins it keeps from the text. */
export interface RichEmbedPlacement {
  readonly float: "none" | "left" | "right";
  readonly margin: {
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
    readonly left: number;
  };
}

/** A FancyText `svg` as Skia's SVG module must be given it to draw what the
 * browser draws: `href` as `xlink:href` (the module reads only that), each
 * `font-family` list as the one face the host resolves first, `paint-order:
 * stroke` as a stroked copy under a filled one (the module paints the fill
 * first), and the page's inherited letter spacing (`letterSpacing` px) as
 * per-character `dx` shifts (the module has no `letter-spacing`). Anything
 * else outside FancyText's vocabulary is refused. */
export function richFancyTextSvg(
  node: RichTextTreeNode,
  fontFamily: (families: string) => string,
  letterSpacing: number,
): string {
  if (node.namespace !== SVG || node.tagName !== "svg")
    throw new Error("Rich FancyText art must be an SVG root");
  const element = (item: RichTextTreeNode, root: boolean): string => {
    if (item.nodeType === 3) return escapeText(item.data ?? "");
    if (item.nodeType === 8) return "";
    if (item.namespace !== SVG)
      throw new Error(
        `Native SVG art is not implemented for ${String(item.tagName ?? item.nodeType)}`,
      );
    const name = item.tagName;
    if (name === undefined) throw new Error("Native SVG element has no tag name");
    const attributes: [string, string][] = [];
    let paintOrder: string | null = null;
    for (const [key, value] of Object.entries(item.attributes)) {
      if (root && (key === "class" || key === "style" || key.startsWith("data-"))) continue;
      if (key === "xmlns" || key === "xmlns:xlink") continue;
      if (key === "style") {
        if (parseRichStyle(value).some((declaration) => declaration.validity !== "invalid"))
          throw new Error(`Native SVG art styles are not implemented: ${name}`);
        continue;
      }
      if (key === "paint-order") {
        paintOrder = value.trim().toLowerCase();
        continue;
      }
      if (key === "href" || key === "xlink:href") attributes.push(["xlink:href", value]);
      else if (key === "font-family") attributes.push([key, fontFamily(value)]);
      else attributes.push([key, value]);
    }
    if (root) attributes.unshift(["xmlns", SVG], ["xmlns:xlink", XLINK]);
    let children = item.childNodes.map((child) => element(child, false)).join("");
    // Letter spacing: every character after the first moves by it.
    const spaced = (text: string) => {
      const count = Array.from(text).length;
      if (!letterSpacing || count < 2) return { dx: null, text };
      return {
        dx: [0, ...Array.from({ length: count - 1 }, () => letterSpacing)].join(" "),
        text,
      };
    };
    if (
      (name === "text" || name === "textPath") &&
      item.childNodes.every((child) => child.nodeType === 3)
    ) {
      const text = item.childNodes.map((child) => child.data ?? "").join("");
      const shift = spaced(text);
      if (shift.dx !== null) {
        if (name === "text") {
          if (attributes.some(([key]) => key === "dx"))
            throw new Error("Native SVG art with its own dx is not implemented");
          attributes.push(["dx", shift.dx]);
        } else children = `<tspan dx="${shift.dx}">${escapeText(text)}</tspan>`;
      }
    }
    const open = (extra: [string, string][]) => {
      const merged = new Map(attributes);
      for (const [key, value] of extra) merged.set(key, value);
      return `<${name}${[...merged].map(([key, value]) => ` ${key}="${escapeAttr(value)}"`).join("")}>`;
    };
    if (
      paintOrder === null ||
      ["normal", "fill", "fill stroke", "fill stroke markers"].includes(paintOrder)
    )
      return `${open([])}${children}</${name}>`;
    if (!["stroke", "stroke fill", "stroke fill markers"].includes(paintOrder))
      throw new Error(`Native SVG paint-order is not implemented: ${paintOrder}`);
    return `${open([["fill", "none"]])}${children}</${name}>${open([["stroke", "none"]])}${children}</${name}>`;
  };
  return element(node, true);
}

/** A Clipart `img`'s source: inline SVG from a `data:` URL, or a file. */
export function richClipartSource(node: RichTextTreeNode): RichEmbedSource {
  const src = propertyAt(node.attributes, "src") ?? "";
  const data = /^data:image\/svg\+xml;base64,([A-Za-z0-9+/=]+)$/.exec(src);
  if (data) {
    const payload = data[1];
    if (payload === undefined) throw new Error("Clipart data URL has no payload");
    const binary = atob(payload);
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    return { kind: "svg", source: new TextDecoder().decode(bytes) };
  }
  if (/^\/?img\/clipart\/[\w.-]+\.svg$/.test(src))
    return { kind: "file", path: src.replace(/^\//, "") };
  throw new Error("Native Clipart source is not implemented");
}

/** The size a Clipart `img` takes: the SVG's own width and height, or,
 * with only a viewBox, Chromium's default object (300 wide at the viewBox's
 * ratio), then the word processor's `max-width: 160px; max-height: 120px`
 * keeping the ratio. Authored `width`/`height` on the img are refused. */
export function richClipartBox(
  node: RichTextTreeNode,
  art: {
    readonly width: number | null;
    readonly height: number | null;
    readonly ratio: number | null;
  },
): { readonly width: number; readonly height: number } {
  for (const name of ["width", "height"])
    if (propertyAt(node.attributes, name) !== undefined)
      throw new Error(`Native Clipart ${name} is not implemented`);
  let width: number;
  let height: number;
  if (art.width !== null && art.height !== null) {
    width = art.width;
    height = art.height;
  } else {
    const ratio = art.ratio ?? 2;
    width = art.width ?? (art.height !== null ? art.height * ratio : 300);
    height = art.height ?? width / ratio;
  }
  const scale = Math.min(1, 160 / width, 120 / height);
  return { width: width * scale, height: height * scale };
}

/** A picture's image bytes, from its data URL (`RICH_PICTURE_SOURCE`). */
export function richPictureBytes(node: RichTextTreeNode): Uint8Array {
  const src = propertyAt(node.attributes, "src") ?? "";
  if (!RICH_PICTURE_SOURCE.test(src)) throw new Error("Native picture source is not implemented");
  const binary = atob(src.slice(src.indexOf(",") + 1));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

/** The size a picture takes: the image's own pixels, narrowed to the room
 *  its line has (`max-width: 100%`), keeping its ratio. Authored
 *  `width`/`height` on the img are refused. */
export function richPictureBox(
  node: RichTextTreeNode,
  image: { readonly width: number; readonly height: number },
  room: number,
): { readonly width: number; readonly height: number } {
  for (const name of ["width", "height"])
    if (propertyAt(node.attributes, name) !== undefined)
      throw new Error(`Native picture ${name} is not implemented`);
  const scale = Math.min(1, Math.max(0, room) / Math.max(1, image.width));
  return { width: image.width * scale, height: image.height * scale };
}

/** The viewBox's width / height ratio of an SVG source, or null. */
export function richSvgRatio(source: string): number | null {
  const root = /<svg\b[^>]*>/i.exec(source)?.[0] ?? "";
  const box =
    /\bviewBox\s*=\s*["']\s*([-\d.eE]+)[\s,]+([-\d.eE]+)[\s,]+([-\d.eE]+)[\s,]+([-\d.eE]+)/.exec(
      root,
    );
  if (!box) return null;
  const width = Number(box[3]),
    height = Number(box[4]);
  return width > 0 && height > 0 ? width / height : null;
}

/** An embed's flow from its inline style (Page writes `float` and `margin`
 * with its object layout) and the word processor's `margin: 0 2px`. */
export function richEmbedPlacement(node: RichTextTreeNode): RichEmbedPlacement {
  const declarations = parseRichStyle(propertyAt(node.attributes, "style") ?? "");
  const known = new Set([
    "display",
    "vertical-align",
    "cursor",
    "user-select",
    "float",
    "margin",
    "margin-top",
    "margin-right",
    "margin-bottom",
    "margin-left",
  ]);
  for (const declaration of declarations)
    if (declaration.validity !== "invalid" && !known.has(declaration.property))
      throw new Error(`Native object style is not implemented: ${declaration.property}`);
  const value = (property: string, shorthands: string[] = []) => {
    const specified = richSpecifiedValue(declarations, property, shorthands);
    if (specified.kind === "unresolved") return { unresolved: true as const };
    return specified.kind === "value" ? specified.declaration.value.trim().toLowerCase() : null;
  };
  const display = value("display");
  if (display !== null && display !== "inline-block")
    throw new Error(
      `Native object display is not implemented: ${typeof display === "string" ? display : "[object Object]"}`,
    );
  const align = value("vertical-align");
  if (align !== null && align !== "middle")
    throw new Error(
      `Native object alignment is not implemented: ${typeof align === "string" ? align : "[object Object]"}`,
    );
  const float = value("float");
  if (float !== null && float !== "left" && float !== "right" && float !== "none")
    throw new Error(
      `Native object float is not implemented: ${typeof float === "string" ? float : "[object Object]"}`,
    );
  const length = (text: string) => {
    const match = /^(-?(?:\d+\.?\d*|\.\d+))(px)?$/.exec(text);
    if (!match || (!match[2] && Number(match[1]) !== 0))
      throw new Error(`Native object margin is not implemented: ${text}`);
    return Number(match[1]);
  };
  const margin = { top: 0, right: 2, bottom: 0, left: 2 };
  const shorthand = value("margin");
  if (typeof shorthand === "object" && shorthand !== null)
    throw new Error("Native object margin is not resolved");
  if (typeof shorthand === "string") {
    const parts = shorthand.split(/\s+/).map(length);
    if (parts.length < 1 || parts.length > 4) throw new Error("Invalid object margin");
    const top = parts[0];
    if (top === undefined) throw new Error("Invalid object margin");
    const right = parts[1] ?? top;
    const bottom = parts[2] ?? top;
    const left = parts[3] ?? right;
    margin.top = top;
    margin.right = right;
    margin.bottom = bottom;
    margin.left = left;
  }
  for (const side of ["top", "right", "bottom", "left"] as const) {
    const specified = richSpecifiedValue(declarations, `margin-${side}`);
    if (specified.kind === "value") margin[side] = length(specified.declaration.value.trim());
    else if (specified.kind === "unresolved")
      throw new Error("Native object margin is not resolved");
  }
  return {
    float: float === "left" || float === "right" ? float : "none",
    margin,
  };
}
