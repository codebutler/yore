// DOM realization of `StyledTextState` (sdk/gui/styled-text.ts): one inline
// span per styled range under the widget's text host, an anchor around each
// link, and a `.px-icon` span for an inline icon. Inline boxes give mixed
// sizes a shared baseline and a line as tall as its tallest range for free.
//
// A link is an `<a data-yore-run-link>` without a real navigation: the click
// router (dom-renderer.ts) turns it into a retained `link` event. Hover styles
// ride CSS custom properties on the anchor and the static rules below.

import type { StyledTextState, TextRangeFormat } from "../types.ts";
import { cssColor } from "./css-color.ts";
import { domFontFamily, fauxBoldFaceCss } from "./dom-fonts.ts";
import { FAUX_BOLD_SHADOW, FAUX_BOLD_SYNTHESIS } from "./style-declarations.ts";
import { paintIconMask } from "./icon-mask.ts";

/** Static rules for run links, installed with the renderer's document sheet. */
export const STYLED_TEXT_CSS = `
a[data-yore-run-link] { color:inherit; text-decoration:inherit; cursor:var(--cursor-pointer, pointer); }
a[data-yore-run-link][data-yore-link-hover~="foreground"]:hover { color:var(--yore-link-hover-foreground) !important; }
a[data-yore-run-link][data-yore-link-hover~="foreground"]:hover [data-yore-run] { color:inherit !important; }
a[data-yore-run-link][data-yore-link-hover~="background"]:hover { background-color:var(--yore-link-hover-background) !important; }
a[data-yore-run-link][data-yore-link-hover~="underline"]:hover { text-decoration-line:underline !important; }
a[data-yore-run-link][data-yore-link-hover~="underline"]:hover [data-yore-run] { text-decoration-line:underline !important; }
a[data-yore-run-link][data-yore-link-hover~="weight"]:hover { font-weight:var(--yore-link-hover-weight) !important; }
a[data-yore-run-link][data-yore-link-hover~="italic"]:hover { font-style:var(--yore-link-hover-font-style, italic) !important; }
a[data-yore-run-link][data-yore-link-hover~="opacity"]:hover { opacity:var(--yore-link-hover-opacity) !important; }
`;

/** Inline style for one range, as property/value pairs. */
export function rangeCss(format: TextRangeFormat): [string, string][] {
  const out: [string, string][] = [];
  if (format.weight)
    out.push([
      "font-weight",
      String(format.weight === "bold" ? 700 : format.weight === "normal" ? 400 : format.weight),
    ]);
  if (format.fontStyle || format.italic !== undefined)
    out.push(["font-style", format.fontStyle ?? (format.italic ? "italic" : "normal")]);
  const lines = [format.underline && "underline", format.strike && "line-through"].filter(Boolean);
  if (format.underline !== undefined || format.strike !== undefined)
    out.push(["text-decoration-line", lines.length ? lines.join(" ") : "none"]);
  if (format.underlineStyle) out.push(["text-decoration-style", format.underlineStyle]);
  if (format.chip) {
    out.push(["padding", "1px 6px"], ["border-radius", "2px"]);
  }
  if (format.foreground) out.push(["color", cssColor(format.foreground)]);
  if (format.background) out.push(["background-color", cssColor(format.background)]);
  if (format.scale !== undefined) out.push(["font-size", `${format.scale}em`]);
  if (format.family) {
    const family = domFontFamily(format.family);
    if (family) out.push(["font-family", family], ...fauxBoldFaceCss(format.family));
    if (format.family === "mono" || format.family === "code") out.push(["letter-spacing", "0"]);
  }
  if (format.opacity !== undefined) out.push(["opacity", String(format.opacity)]);
  if (format.baseline) out.push(["vertical-align", format.baseline]);
  return out;
}

function styled(element: HTMLElement, format: TextRangeFormat): HTMLElement {
  for (const [property, value] of rangeCss(format)) element.style.setProperty(property, value);
  // Bold in a face with no bold cut is faux bold, as in a widget's text.
  if (format.weight === "bold") {
    element.style.setProperty("text-shadow", FAUX_BOLD_SHADOW);
    element.style.setProperty("font-synthesis-weight", FAUX_BOLD_SYNTHESIS);
  }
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
      anchor.style.setProperty(
        "--yore-link-hover-weight",
        String(hover.weight === "bold" ? 700 : hover.weight === "normal" ? 400 : hover.weight),
      );
    }
    if (hover.fontStyle || hover.italic !== undefined) {
      flags.push("italic");
      anchor.style.setProperty(
        "--yore-link-hover-font-style",
        hover.fontStyle ?? (hover.italic ? "italic" : "normal"),
      );
    }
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
      paintIconMask(node, range.icon, { box: true });
      node.setAttribute("data-yore-run-icon", range.icon);
      node.setAttribute("aria-hidden", "true");
    } else {
      node = document.createElement("span");
      node.textContent = text.slice(range.start, range.end);
    }
    node.setAttribute("data-yore-run", "");
    place(styled(node, range.format), range.link);
    at = range.end;
  }
  if (at < text.length) place(document.createTextNode(text.slice(at)), undefined);
  if (nodes.length < 2) {
    host.replaceChildren(...nodes);
    return;
  }
  // One line of text is one box: in a flex host (a toolbar button) each run
  // would otherwise be its own flex item, the host's gap between "N" and
  // "ew" of an "&New" caption.
  const line = document.createElement("span");
  line.setAttribute("data-yore-runs", "");
  line.append(...nodes);
  host.replaceChildren(line);
}
