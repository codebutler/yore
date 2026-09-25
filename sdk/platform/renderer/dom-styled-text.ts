// DOM realization of `StyledTextState` (sdk/gui/styled-text.ts): one inline
// span per styled range under the widget's text host, an anchor around each
// link, and a `.px-icon` span for an inline icon. Inline boxes give mixed
// sizes a shared baseline and a line as tall as its tallest range for free.
//
// A link is an `<a data-yore-run-link>` without a real navigation: the click
// router (dom-renderer.ts) turns it into a retained `link` event. Hover styles
// ride CSS custom properties on the anchor and the static rules below.

import type { StyledTextState, TextRangeStyle } from "./types.ts";
import { cssColor } from "./css-color.ts";
import { domFontFamily } from "./dom-fonts.ts";

/** Static rules for run links, installed with the renderer's document sheet. */
export const STYLED_TEXT_CSS = `
a[data-yore-run-link] { color:inherit; text-decoration:inherit; cursor:var(--cursor-pointer, pointer); }
a[data-yore-run-link][data-yore-link-hover~="foreground"]:hover { color:var(--yore-link-hover-foreground) !important; }
a[data-yore-run-link][data-yore-link-hover~="foreground"]:hover [data-yore-run] { color:inherit !important; }
a[data-yore-run-link][data-yore-link-hover~="background"]:hover { background-color:var(--yore-link-hover-background) !important; }
a[data-yore-run-link][data-yore-link-hover~="underline"]:hover { text-decoration-line:underline !important; }
a[data-yore-run-link][data-yore-link-hover~="underline"]:hover [data-yore-run] { text-decoration-line:underline !important; }
a[data-yore-run-link][data-yore-link-hover~="weight"]:hover { font-weight:var(--yore-link-hover-weight) !important; }
a[data-yore-run-link][data-yore-link-hover~="italic"]:hover { font-style:italic !important; }
a[data-yore-run-link][data-yore-link-hover~="opacity"]:hover { opacity:var(--yore-link-hover-opacity) !important; }
[data-yore-run-icon].px-icon { width:1em; height:1em; vertical-align:-0.125em; flex:none; }
`;

/** Inline style for one range, as property/value pairs. */
export function rangeCss(style: TextRangeStyle): [string, string][] {
  const out: [string, string][] = [];
  if (style.weight) out.push(["font-weight", style.weight === "bold" ? "700" : "400"]);
  if (style.italic !== undefined) out.push(["font-style", style.italic ? "italic" : "normal"]);
  const lines = [style.underline && "underline", style.strike && "line-through"].filter(Boolean);
  if (style.underline !== undefined || style.strike !== undefined)
    out.push(["text-decoration-line", lines.length ? lines.join(" ") : "none"]);
  if (style.foreground) out.push(["color", cssColor(style.foreground)]);
  if (style.background) out.push(["background-color", cssColor(style.background)]);
  if (style.scale !== undefined) out.push(["font-size", `${style.scale}em`]);
  if (style.family) {
    const family = domFontFamily(style.family);
    if (family) out.push(["font-family", family]);
    if (style.family === "mono" || style.family === "code") out.push(["letter-spacing", "0"]);
  }
  if (style.opacity !== undefined) out.push(["opacity", String(style.opacity)]);
  if (style.baseline) out.push(["vertical-align", style.baseline]);
  return out;
}

function styled(element: HTMLElement, style: TextRangeStyle): HTMLElement {
  for (const [property, value] of rangeCss(style)) element.style.setProperty(property, value);
  return element;
}

function linkAnchor(document: Document, state: StyledTextState, index: number): HTMLAnchorElement {
  const link = state.links[index];
  const anchor = document.createElement("a");
  anchor.setAttribute("href", link.href);
  anchor.setAttribute("data-yore-run-link", String(index));
  const hover = link.hover;
  if (hover) {
    const flags: string[] = [];
    if (hover.foreground) {
      flags.push("foreground");
      anchor.style.setProperty("--yore-link-hover-foreground", cssColor(hover.foreground));
    }
    if (hover.background) {
      flags.push("background");
      anchor.style.setProperty("--yore-link-hover-background", cssColor(hover.background));
    }
    if (hover.underline) flags.push("underline");
    if (hover.weight) {
      flags.push("weight");
      anchor.style.setProperty("--yore-link-hover-weight", hover.weight === "bold" ? "700" : "400");
    }
    if (hover.italic) flags.push("italic");
    if (hover.opacity !== undefined) {
      flags.push("opacity");
      anchor.style.setProperty("--yore-link-hover-opacity", String(hover.opacity));
    }
    if (flags.length) anchor.setAttribute("data-yore-link-hover", flags.join(" "));
  }
  return anchor;
}

/** Replace host's children with the styled text. */
export function renderStyledText(host: HTMLElement, state: StyledTextState): void {
  const document = host.ownerDocument;
  const nodes: Node[] = [];
  const { text } = state;
  let at = 0;
  let anchor: HTMLAnchorElement | null = null;
  let anchorIndex = -1;
  const place = (node: Node, link: number | undefined) => {
    if (link === undefined) {
      anchor = null;
      nodes.push(node);
      return;
    }
    if (!anchor || anchorIndex !== link) {
      anchor = linkAnchor(document, state, link);
      anchorIndex = link;
      nodes.push(anchor);
    }
    anchor.appendChild(node);
  };
  for (const range of state.ranges) {
    if (range.start > at) place(document.createTextNode(text.slice(at, range.start)), undefined);
    let node: HTMLElement;
    if (range.icon) {
      node = document.createElement("span");
      node.className = `px-icon px-${range.icon}`;
      node.setAttribute("data-yore-run-icon", range.icon);
      node.setAttribute("aria-hidden", "true");
    } else {
      node = document.createElement("span");
      node.textContent = text.slice(range.start, range.end);
    }
    node.setAttribute("data-yore-run", "");
    place(styled(node, range.style), range.link);
    at = range.end;
  }
  if (at < text.length) place(document.createTextNode(text.slice(at)), undefined);
  host.replaceChildren(...nodes);
}
