import { edgeStrokeRects } from "../edge-strokes.ts";
import type { PaintState, ThemeColor } from "../types.ts";

/** An independent paint peer: borders here do not change the box's layout. */
export function drawEdgeStrokes(
  element: HTMLElement,
  edges: NonNullable<PaintState["edgeStrokes"]>,
  color: (value: ThemeColor) => string,
): () => void {
  const peer = document.createElement("div");
  peer.setAttribute("aria-hidden", "true");
  Object.assign(peer.style, {
    position: "absolute",
    inset: "0",
    width: "100%",
    height: "100%",
    pointerEvents: "none",
    overflow: "visible",
  });
  element.append(peer);
  const update = () => {
    const style = getComputedStyle(element);
    const width = parseFloat(style.width),
      height = parseFloat(style.height);
    const boxes = edgeStrokeRects(
      { left: 0, top: 0, right: width, bottom: height, width, height },
      edges,
    );
    peer.replaceChildren(
      ...boxes.map(({ rect, stroke }) => {
        const shape = document.createElement("div");
        Object.assign(shape.style, {
          position: "absolute",
          left: `${rect.left}px`,
          top: `${rect.top}px`,
          width: `${rect.width}px`,
          height: `${rect.height}px`,
          backgroundColor: color(stroke.color),
        });
        return shape;
      }),
    );
  };
  const resize = new ResizeObserver(update);
  resize.observe(element);
  update();
  return () => {
    resize.disconnect();
    peer.remove();
  };
}
