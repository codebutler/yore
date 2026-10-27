// A layout delta can report interaction metadata on an ancestor whose pixels
// do not use it. Exclude only fields the painter ignores for that node kind.
import { plainEqual } from "./plain-equal.ts";
import type { LaidOutNode } from "./scene-layout.ts";
import type { WidgetKind } from "./types.ts";

export function unpaintedLayoutMetadataOnly(
  kind: WidgetKind,
  root: boolean,
  before: LaidOutNode,
  after: LaidOutNode,
): boolean {
  const hoverPainted =
    kind === "slider" ||
    kind === "window-close" ||
    kind === "window-maximize" ||
    kind === "window-minimize" ||
    kind === "window-collapse";
  const normalize = (node: LaidOutNode): LaidOutNode => ({
    ...node,
    hovered: hoverPainted ? node.hovered : false,
    // The cached backing records the root at full opacity. Presentation
    // applies its live opacity when compositing the image.
    paint: root ? { ...node.paint, opacity: undefined } : node.paint,
  });
  return plainEqual(normalize(before), normalize(after));
}
