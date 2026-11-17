import { titledFrameEdges } from "../titled-frame.ts";
import type { Rect } from "../types.ts";

/** A paint peer, outside the retained child list. No fieldset/legend layout
 * participates: the title is an ordinary toolkit text child. */
export function drawTitledFrame(
  element: HTMLElement,
  title: HTMLElement,
  borderWidth: number,
  color: string,
): () => void {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("shape-rendering", "crispEdges");
  Object.assign(svg.style, {
    position: "absolute",
    inset: "0",
    width: "100%",
    height: "100%",
    pointerEvents: "none",
    overflow: "visible",
  });
  const path = document.createElementNS(svg.namespaceURI, "path");
  path.setAttribute("fill", color);
  svg.append(path);
  element.prepend(svg);
  const update = () => {
    // Resolve untransformed layout values: opening/dragging a window may
    // scale its whole surface without changing this paint peer's geometry.
    const frameStyle = getComputedStyle(element),
      titleStyle = getComputedStyle(title);
    const width = parseFloat(frameStyle.width),
      height = parseFloat(frameStyle.height);
    const left = parseFloat(titleStyle.left) || 0,
      top = parseFloat(titleStyle.top) || 0;
    const titleWidth = parseFloat(titleStyle.width),
      titleHeight = parseFloat(titleStyle.height);
    const frame: Rect = { left: 0, top: 0, right: width, bottom: height, width, height };
    const label: Rect | null =
      titleStyle.display !== "none" && titleWidth > 0 && titleHeight > 0
        ? {
            left,
            top,
            right: left + titleWidth,
            bottom: top + titleHeight,
            width: titleWidth,
            height: titleHeight,
          }
        : null;
    const edges = titledFrameEdges(frame, label, width > 0 && height > 0 ? borderWidth : 0);
    path.setAttribute(
      "d",
      edges
        .map(
          (r) =>
            `M${String(r.left)} ${String(r.top)}H${String(r.right)}V${String(r.bottom)}H${String(r.left)}Z`,
        )
        .join(""),
    );
  };
  const resize = new ResizeObserver(update);
  resize.observe(element);
  resize.observe(title);
  const mutation = new MutationObserver(update);
  mutation.observe(title, {
    attributes: true,
    childList: true,
    characterData: true,
    subtree: true,
  });
  update();
  return () => {
    resize.disconnect();
    mutation.disconnect();
    svg.remove();
  };
}
