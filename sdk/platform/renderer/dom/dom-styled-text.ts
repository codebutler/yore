// DOM realization of `StyledTextState` (sdk/gui/styled-text.ts): one inline
// span per styled range under the widget's text host, an anchor around each
// link, and a `.px-icon` span for an inline icon. Inline boxes give mixed
// sizes a shared baseline and a line as tall as its tallest range for free.
//
// A badge (an icon with a label set inside it) is one inline-block named by
// its spoken text, holding the masked glyph and the label as two children:
// a mask on the element itself would mask the label too. Its box and label
// size follow badge-layout.ts, the rule the Skia paragraph uses; the label's
// width is measured in its own font once the badge is laid out (and again
// when its size or the page's fonts change).
//
// A link is an `<a data-yore-run-link>` without a real navigation: the click
// router (dom-renderer.ts) turns it into a retained `link` event. While the
// pointer is over a link, its runs are drawn in their format with the link's
// hover format laid over it, the same merge the Skia paragraph makes
// (skia-paragraph.ts `#effective`).

import type { StyledTextState, TextBadgeState, TextRangeFormat } from "../types.ts";
import { BADGE_DROP_EM, BADGE_EM, BADGE_INSET_Y, badgeLabelPx } from "../badge-layout.ts";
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

/** The badge's own box: an inline-block BADGE_EM square whose bottom sits
 *  BADGE_DROP_EM below the baseline, clipping a label too long to fit. */
function paintBadgeBox(node: HTMLElement): void {
  const style = node.style;
  style.setProperty("display", "inline-block");
  style.setProperty("position", "relative");
  style.setProperty("width", `${String(BADGE_EM)}em`);
  style.setProperty("height", `${String(BADGE_EM)}em`);
  style.setProperty("vertical-align", `-${String(BADGE_DROP_EM)}em`);
  style.setProperty("overflow", "hidden");
  style.setProperty("flex", "none");
  style.setProperty("text-decoration-line", "none");
}

/** Draw one run in `format`, replacing whatever it was drawn in before. */
function paintRun(
  node: HTMLElement,
  format: TextRangeFormat,
  icon: string | undefined,
  badge?: TextBadgeState,
): void {
  node.removeAttribute("style");
  if (badge) paintBadgeBox(node);
  else if (icon) paintIconMask(node, icon, { box: true });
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
  readonly badge: TextBadgeState | undefined;
}

let badgeObserver: ResizeObserver | null = null;
const laidOutBadges = new Set<HTMLElement>();
let measuring: CanvasRenderingContext2D | null = null;

/** Set a laid-out badge's label at the size that fits its glyph. */
function fitBadge(badge: HTMLElement): void {
  const label = badge.lastElementChild;
  if (!(label instanceof HTMLElement) || !label.textContent) return;
  const view = badge.ownerDocument.defaultView;
  if (!view) return;
  const box = view.getComputedStyle(badge);
  const fontPx = parseFloat(box.fontSize);
  if (!(fontPx > 0)) return;
  measuring ??= badge.ownerDocument.createElement("canvas").getContext("2d");
  if (!measuring) return;
  const font = view.getComputedStyle(label);
  // Width is linear in size: measure at 100 px, in the label's own face.
  measuring.font = `${font.fontStyle} ${font.fontWeight} 100px ${font.fontFamily}`;
  const widthPerPx = measuring.measureText(label.textContent).width / 100;
  label.style.setProperty("font-size", `${String(badgeLabelPx(fontPx * BADGE_EM, widthPerPx))}px`);
}

function watchBadge(badge: HTMLElement): void {
  const view = badge.ownerDocument.defaultView;
  if (!view || typeof view.ResizeObserver !== "function") return;
  if (!badgeObserver) {
    badgeObserver = new view.ResizeObserver((entries) => {
      for (const entry of entries) {
        const target = entry.target as HTMLElement;
        if (!target.isConnected) {
          badgeObserver?.unobserve(target);
          laidOutBadges.delete(target);
          continue;
        }
        laidOutBadges.add(target);
        fitBadge(target);
      }
    });
    // A web font arriving changes every label's width.
    badge.ownerDocument.fonts.addEventListener("loadingdone", () => {
      for (const target of laidOutBadges)
        if (target.isConnected) fitBadge(target);
        else laidOutBadges.delete(target);
    });
  }
  badgeObserver.observe(badge);
}

/** A badge: the glyph, masked and tinted with the run's colour, under its
 *  label, which starts as tall as the glyph's inner box and is fitted to
 *  its width once laid out. */
function badgeNode(document: Document, icon: string, badge: TextBadgeState): HTMLElement {
  const node = document.createElement("span");
  node.setAttribute("data-yore-run-badge", icon);
  node.setAttribute("role", "img");
  node.setAttribute("aria-label", badge.spoken);
  const glyph = document.createElement("span");
  glyph.className = `px-icon px-${icon}`;
  glyph.setAttribute("aria-hidden", "true");
  paintIconMask(glyph, icon, { align: false });
  glyph.style.setProperty("position", "absolute");
  glyph.style.setProperty("inset", "0");
  glyph.style.setProperty("display", "block");
  const label = document.createElement("span");
  label.setAttribute("aria-hidden", "true");
  label.textContent = badge.label;
  const style = label.style;
  style.setProperty("position", "absolute");
  style.setProperty("left", "50%");
  style.setProperty("top", "50%");
  style.setProperty("transform", "translate(-50%, -50%)");
  style.setProperty("white-space", "nowrap");
  style.setProperty("line-height", "1");
  style.setProperty("letter-spacing", "0");
  style.setProperty("font-size", `${String(BADGE_EM * (1 - 2 * BADGE_INSET_Y))}em`);
  if (badge.labelColor) style.setProperty("color", cssColor(badge.labelColor));
  node.append(glyph, label);
  watchBadge(node);
  return node;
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
        paintRun(run.node, on ? { ...run.format, ...hover } : run.format, run.icon, run.badge);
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
    if (range.icon && range.badge) {
      node = badgeNode(document, range.icon, range.badge);
    } else if (range.icon) {
      node = document.createElement("span");
      node.className = `px-icon px-${range.icon}`;
      node.setAttribute("data-yore-run-icon", range.icon);
      node.setAttribute("aria-hidden", "true");
    } else {
      node = document.createElement("span");
      node.textContent = text.slice(range.start, range.end);
    }
    node.setAttribute("data-yore-run", "");
    paintRun(node, range.format, range.icon, range.badge);
    place(node, range.link);
    // After place(): the run belongs to the anchor place() put it in.
    if (range.link !== undefined && state.links[range.link]?.hover)
      anchorRuns.push({ node, format: range.format, icon: range.icon, badge: range.badge });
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
