// DOM realization of `StyledTextState` (sdk/gui/styled-text.ts): one inline
// span per styled range under the widget's text host, an anchor around each
// link, and a `.px-icon` span for an inline icon. Inline boxes give mixed
// sizes a shared baseline and a line as tall as its tallest range for free.
//
// A link is an `<a data-yore-run-link>` without a real navigation: the click
// router (dom-renderer.ts) turns it into a retained `link` event. While the
// pointer is over a link, its runs are drawn in their format with the link's
// hover format laid over it, the same merge the Skia paragraph makes
// (skia-paragraph.ts `#effective`).

import type { StyledTextState, TextRangeFormat } from "../types.ts";
import { cssColor } from "./css-color.ts";
import { domFontFamily, fauxBoldFaceCss } from "./dom-fonts.ts";
import { FAUX_BOLD_SHADOW, FAUX_BOLD_SYNTHESIS } from "./style-declarations.ts";
import { paintIconMask } from "./icon-mask.ts";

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
  if (format.scale !== undefined) out.push(["font-size", `${String(format.scale)}em`]);
  if (format.family) {
    const family = domFontFamily(format.family);
    if (family) out.push(["font-family", family], ...fauxBoldFaceCss(format.family));
    if (format.family === "mono" || format.family === "code") out.push(["letter-spacing", "0"]);
  }
  if (format.opacity !== undefined) out.push(["opacity", String(format.opacity)]);
  if (format.baseline) out.push(["vertical-align", format.baseline]);
  return out;
}

/** Draw one run in `format`, replacing whatever it was drawn in before. */
function paintRun(node: HTMLElement, format: TextRangeFormat, icon: string | undefined): void {
  node.removeAttribute("style");
  if (icon) paintIconMask(node, icon, { box: true });
  for (const [property, value] of rangeCss(format)) node.style.setProperty(property, value);
  // Bold in a face with no bold cut is faux bold, as in a widget's text.
  if (format.weight === "bold") {
    node.style.setProperty(
      "text-shadow",
      `${FAUX_BOLD_SHADOW}, var(--yore-authored-text-shadow, 0 0 0 transparent)`,
    );
    node.style.setProperty("font-synthesis-weight", FAUX_BOLD_SYNTHESIS);
  }
}

interface LinkRun {
  readonly node: HTMLElement;
  readonly format: TextRangeFormat;
  readonly icon: string | undefined;
}

function linkAnchor(
  document: Document,
  state: StyledTextState,
  index: number,
  runs: LinkRun[],
): HTMLAnchorElement {
  const link = state.links[index];
  if (!link) throw new RangeError(`Styled text link ${String(index)} is out of range`);
  const anchor = document.createElement("a");
  anchor.setAttribute("href", link.href);
  anchor.setAttribute("data-yore-run-link", String(index));
  anchor.style.color = "inherit";
  anchor.style.textDecoration = "inherit";
  anchor.style.cursor = "var(--cursor-pointer, pointer)";
  const hover = link.hover;
  if (hover) {
    let hovered = false;
    const show = (on: boolean) => {
      if (hovered === on) return;
      hovered = on;
      for (const run of runs)
        paintRun(run.node, on ? { ...run.format, ...hover } : run.format, run.icon);
    };
    // pointermove as well as pointerenter: Chromium sends no enter to an
    // anchor rebuilt under a resting pointer (interaction-events.ts).
    anchor.addEventListener("pointerenter", () => {
      show(true);
    });
    anchor.addEventListener("pointermove", () => {
      show(true);
    });
    anchor.addEventListener("pointerleave", () => {
      show(false);
    });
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
  let anchorRuns: LinkRun[] = [];
  const place = (node: Node, link: number | undefined) => {
    if (link === undefined) {
      anchor = null;
      nodes.push(node);
      return;
    }
    if (!anchor || anchorIndex !== link) {
      anchorRuns = [];
      anchor = linkAnchor(document, state, link, anchorRuns);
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
    paintRun(node, range.format, range.icon);
    place(node, range.link);
    // After place(): the run belongs to the anchor place() put it in.
    if (range.link !== undefined && state.links[range.link]?.hover)
      anchorRuns.push({ node, format: range.format, icon: range.icon });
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
