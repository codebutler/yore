import type { PaintState } from "./paint-contract.ts";
import type { Rect } from "./geometry-contract.ts";

/** The scroll viewport includes padding, but excludes the border. */
export function paddingBoxRect(rect: Rect, paint: PaintState): Rect {
  const left = Math.min(
    rect.right,
    rect.left + (paint.borderLeft?.width ?? paint.border?.width ?? 0),
  );
  const top = Math.min(
    rect.bottom,
    rect.top + (paint.borderTop?.width ?? paint.border?.width ?? 0),
  );
  const right = Math.max(left, rect.right - (paint.borderRight?.width ?? paint.border?.width ?? 0));
  const bottom = Math.max(
    top,
    rect.bottom - (paint.borderBottom?.width ?? paint.border?.width ?? 0),
  );
  return {
    left,
    top,
    right,
    bottom,
    width: right - left,
    height: bottom - top,
  };
}

/** The room a scroll container's bars take, between its border and its
 *  padding: `right` for the vertical bar, `bottom` for the horizontal one. */
export interface ScrollbarGutter {
  readonly right: number;
  readonly bottom: number;
}

export const NO_SCROLLBAR_GUTTER: ScrollbarGutter = { right: 0, bottom: 0 };

/** The padding box less the scroll bars: what a scroll container shows of
 *  its content (the DOM's clientWidth/Height). */
export function clientBoxRect(
  rect: Rect,
  paint: PaintState,
  gutter: ScrollbarGutter = NO_SCROLLBAR_GUTTER,
): Rect {
  const box = paddingBoxRect(rect, paint);
  const right = Math.max(box.left, box.right - gutter.right);
  const bottom = Math.max(box.top, box.bottom - gutter.bottom);
  return { ...box, right, bottom, width: right - box.left, height: bottom - box.top };
}

/** The outer edge of a node's outline, which is drawn `outline.width`
 *  thick inside it. An outline sits `offset` outside the border box (inside
 *  it when negative). An inset one frames what the node shows, so it stops
 *  short of the scroll bars (`gutter`) and, in a code editor, of the line
 *  numbers (`leftInset`). The painter draws it here and the scroll copy
 *  repaints it from here, so the two cannot disagree. */
export function outlineRect(
  rect: Rect,
  outline: { readonly offset: number; readonly width: number },
  gutter: ScrollbarGutter = NO_SCROLLBAR_GUTTER,
  leftInset = 0,
): Rect {
  const inset = outline.offset < 0;
  const grow = outline.offset + outline.width;
  const left = rect.left + (inset ? leftInset : 0) - grow;
  const top = rect.top - grow;
  const right = rect.right - (inset ? gutter.right : 0) + grow;
  const bottom = rect.bottom - (inset ? gutter.bottom : 0) + grow;
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}

export interface RoundedBox {
  readonly rect: Rect;
  /** Clockwise from top left, horizontal then vertical radius. */
  readonly radii: readonly [number, number, number, number, number, number, number, number];
}

function normalizePairs(
  rect: Rect,
  radii: readonly [number, number, number, number, number, number, number, number],
): RoundedBox["radii"] {
  const ratios = [
    radii[0] + radii[2] ? rect.width / (radii[0] + radii[2]) : 1,
    radii[6] + radii[4] ? rect.width / (radii[6] + radii[4]) : 1,
    radii[1] + radii[7] ? rect.height / (radii[1] + radii[7]) : 1,
    radii[3] + radii[5] ? rect.height / (radii[3] + radii[5]) : 1,
  ];
  const scale = Math.min(1, ...ratios);
  return [
    radii[0] * scale,
    radii[1] * scale,
    radii[2] * scale,
    radii[3] * scale,
    radii[4] * scale,
    radii[5] * scale,
    radii[6] * scale,
    radii[7] * scale,
  ];
}

function normalizedRadii(
  rect: Rect,
  value: PaintState["radius"],
): readonly [number, number, number, number, number, number, number, number] {
  const corners: readonly [number, number, number, number] =
    typeof value === "number"
      ? [value, value, value, value]
      : [
          value?.topLeft ?? 0,
          value?.topRight ?? 0,
          value?.bottomRight ?? 0,
          value?.bottomLeft ?? 0,
        ];
  const [topLeft, topRight, bottomRight, bottomLeft] = corners;
  return normalizePairs(rect, [
    Math.max(0, topLeft),
    Math.max(0, topLeft),
    Math.max(0, topRight),
    Math.max(0, topRight),
    Math.max(0, bottomRight),
    Math.max(0, bottomRight),
    Math.max(0, bottomLeft),
    Math.max(0, bottomLeft),
  ]);
}

/** `box`'s corners, each radius grown by `spread` (a shadow's), on `rect`. */
export function spreadRoundedBox(box: RoundedBox, rect: Rect, spread: number): RoundedBox {
  return {
    rect,
    radii: normalizePairs(
      rect,
      box.radii.map((radius) => Math.max(0, radius + spread)) as [
        number,
        number,
        number,
        number,
        number,
        number,
        number,
        number,
      ],
    ),
  };
}

export function roundedBox(rect: Rect, paint: PaintState, edge: "border" | "padding"): RoundedBox {
  const radii = normalizedRadii(rect, paint.radius);
  if (edge === "border") return { rect, radii };
  const inner = paddingBoxRect(rect, paint);
  const left = inner.left - rect.left;
  const top = inner.top - rect.top;
  const right = rect.right - inner.right;
  const bottom = rect.bottom - inner.bottom;
  return {
    rect: inner,
    radii: normalizePairs(inner, [
      Math.max(0, radii[0] - left),
      Math.max(0, radii[1] - top),
      Math.max(0, radii[2] - right),
      Math.max(0, radii[3] - top),
      Math.max(0, radii[4] - right),
      Math.max(0, radii[5] - bottom),
      Math.max(0, radii[6] - left),
      Math.max(0, radii[7] - bottom),
    ]),
  };
}

export function roundedBoxContains(box: RoundedBox, point: { x: number; y: number }): boolean {
  const { rect, radii } = box;
  if (point.x < rect.left || point.x >= rect.right || point.y < rect.top || point.y >= rect.bottom)
    return false;
  for (let corner = 0; corner < 4; corner++) {
    const rx = radii[corner * 2],
      ry = radii[corner * 2 + 1];
    if (!rx || !ry) continue;
    const right = corner === 1 || corner === 2;
    const bottom = corner >= 2;
    const x = right ? rect.right - point.x : point.x - rect.left;
    const y = bottom ? rect.bottom - point.y : point.y - rect.top;
    if (x < rx && y < ry && ((x - rx) / rx) ** 2 + ((y - ry) / ry) ** 2 > 1) return false;
  }
  return true;
}
