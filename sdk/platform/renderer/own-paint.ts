// What the Skia painter draws of a node's own, read by the painter itself
// and by the code that bounds where it draws (`paint-extent.ts`, the scroll
// copy's plan). One place, so the bound cannot drift from the drawing.

import type { PaintState } from "./paint-contract.ts";
import type { LaidOutNode } from "./scene-layout.ts";
import type { SceneNode } from "./retained-scene.ts";
import type { WidgetKind } from "./types.ts";
import { drawsMenuCaret } from "./widget-defaults.ts";

/** Kinds the painter gives no drawing of their own beyond the generic box
 *  paint every node gets (fills, borders, scroll bars and the other
 *  `PaintState` decorations): no text, glyph, image, control or editor. */
export const BOX_PAINT_KINDS: ReadonlySet<WidgetKind> = new Set<WidgetKind>([
  "application-window",
  "window-body",
  "surface",
  "box",
  "row",
  "column",
  "grid",
  "stack",
  "scroll-view",
  "list",
  "tree",
  "popover",
]);

/** Whether the painter antialiases a node's box fill (background, overlay,
 *  checkerboard). A square fill is drawn without: it covers exactly the
 *  pixels whose centres lie in the box. */
export function fillAntiAliased(style: PaintState): boolean {
  return style.radius !== undefined && style.radius !== 0;
}

/** Whether every border side the painter draws is solid, and no side
 *  override takes away a side of the base border: then a square box's
 *  borders are rects along its inside edges, without antialiasing. */
export function solidBorderSides(style: PaintState): boolean {
  const overrides = [style.borderTop, style.borderRight, style.borderBottom, style.borderLeft];
  const sides = overrides.map((border) => border ?? style.border);
  const patterned = sides.some(
    (border) => border !== undefined && border.width > 0 && border.pattern !== "solid",
  );
  const suppressesBaseSide =
    style.border !== undefined &&
    overrides.some((border) => border !== undefined && border.width <= 0);
  return !patterned && !suppressesBaseSide;
}

/** Paint keys that cannot put a pixel outside a square box, with the
 *  value each must have. A key not listed (an outline, a shadow, edge
 *  strokes, a pattern, a gradient, a mask, a blur, a titled frame, a
 *  motion) keeps the box's edge pad. */
const INSIDE_THE_BOX: {
  readonly [K in keyof PaintState]?: (value: NonNullable<PaintState[K]>) => boolean;
} = {
  foreground: () => true,
  background: () => true,
  overlay: () => true,
  backgroundInset: (inset) =>
    inset.left >= 0 && inset.top >= 0 && inset.right >= 0 && inset.bottom >= 0,
  border: () => true,
  borderTop: () => true,
  borderRight: () => true,
  borderBottom: () => true,
  borderLeft: () => true,
  shadows: (shadows) => shadows.length === 0,
  outline: (outline) => outline === "none",
  focusMark: (mark) => !mark,
  states: () => true,
  radius: (radius) => radius === 0,
  opacity: () => true,
  visibility: () => true,
  brightness: () => true,
  saturation: () => true,
  colorScheme: () => true,
  menuCaret: (caret) => caret === "none",
  typography: () => true,
  cursor: () => true,
  pointerEvents: () => true,
  ownsTouch: () => true,
  selectableText: () => true,
  imageRendering: () => true,
  objectFit: () => true,
  scrollbar: () => true,
  scrollbars: () => true,
  recipe: () => true,
};

function allowed(style: PaintState, key: string): boolean {
  const check = (INSIDE_THE_BOX as Record<string, ((value: never) => boolean) | undefined>)[key];
  const value = (style as Record<string, unknown>)[key];
  return value === undefined || (check !== undefined && check(value as never));
}

/** A window coordinate on a whole unit. */
function whole(value: number): boolean {
  return Math.abs(value - Math.round(value)) < 1e-6;
}

/**
 * Whether everything the painter draws of `node`'s own (not its children)
 * lies inside its border box, with no pixel past it: a box-paint kind with
 * no text, every paint key one that stays inside (`INSIDE_THE_BOX`), square
 * corners (`fillAntiAliased`), solid borders drawn as rects
 * (`solidBorderSides`), no menu caret, and a box on whole window units.
 * Its fills and borders then are unantialiased rects, which cover only
 * pixels whose centres lie in the box, and scroll bars sit in the gutter
 * inside it. Any doubt is `false`: the extent keeps its pad.
 *
 * A whole window unit is a whole device pixel at a whole scale and a
 * window on whole pixels. Elsewhere (scale 1.5) the box's edge can still
 * cross a pixel. Every reader that clears pixels rounds its rect out to
 * whole pixels before asking which extents meet it (`#repaintDamage`,
 * output damage), and a scroll copies only pixels wholly inside its view,
 * so the pixel is repainted with this node in it.
 *
 * It reads only the node's scene state and laid-out node, so an extent
 * kept for a node is current while those are.
 */
export function paintsInsideBox(node: SceneNode, item: LaidOutNode): boolean {
  if (!BOX_PAINT_KINDS.has(node.kind)) return false;
  if (item.text !== null || item.inlineParagraph || item.styledText || item.checkRect) return false;
  const style = item.paint;
  for (const key in style) if (!allowed(style, key)) return false;
  if (fillAntiAliased(style) || !solidBorderSides(style)) return false;
  const paint = node.state.paint;
  if (
    paint.menuCaret === "trailing" ||
    drawsMenuCaret(paint.recipe, node.state.semantics.hasPopup, true, paint.menuCaret)
  )
    return false;
  const rect = item.rect;
  return whole(rect.left) && whole(rect.top) && whole(rect.right) && whole(rect.bottom);
}
