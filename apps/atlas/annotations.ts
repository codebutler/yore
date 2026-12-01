// Map annotations — the lines, highlighter strokes and text a trip carries
// (trip-file.ts's `Annotation`): their menu labels, the hit test the map's
// right-click menu asks ("Delete This Annotation") and the stroke
// simplification a freehand highlight goes through before it is saved.
// Pure: distances are worked in screen pixels at the map's scale, in the
// map's current regional projection, so "6 px" is
// 6 px on screen in every direction.

import { must } from "./must.ts";
import type { Annotation, LonLat } from "./trip-file.ts";

import { US_LONGITUDE_SCALE } from "./projection.ts";

/** How near (px) a press must be to a line or a highlight to take it. */
export const ANNOTATION_HIT = 6;
/** A text's width per character (px) when the worker has not measured it. */
export const TEXT_CHAR_PX = 8;
/** A text's plate height (px) when the worker has not measured it. */
export const TEXT_HEIGHT = 14;

/** A text's measured box, px: the plate's text width and height. */
export interface TextBox {
  w: number;
  h: number;
}

/** A deep copy (an annotation handed out must not share its points). */
export function copyAnnotation(a: Annotation): Annotation {
  return a.kind === "text"
    ? { ...a, at: [a.at[0], a.at[1]] }
    : { ...a, points: a.points.map(([lon, lat]): LonLat => [lon, lat]) };
}

/** The undo step an added annotation makes. */
export function annotationLabel(a: Annotation): string {
  return a.kind === "line" ? "Draw Line" : a.kind === "highlight" ? "Highlight" : "Add Text";
}

/** A point in screen-scale pixels (an arbitrary origin; only differences
 *  matter). `pxPerDeg` is the map's scale: pixels per degree of latitude. */
function px([lon, lat]: LonLat, pxPerDeg: number, factor: number): [number, number] {
  return [lon * factor * pxPerDeg, -lat * pxPerDeg];
}

/** The distance from p to the segment a–b. */
function segmentDistance(
  p: readonly [number, number],
  a: readonly [number, number],
  b: readonly [number, number],
): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  const t =
    len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

/**
 * The id of the annotation at a point, or null: the topmost (latest drawn)
 * first. A line or highlight is hit within 6 px of its stroke; a text within
 * its label box — the worker's last measure of that text (`boxes`, keyed by
 * the text) or 8 px per character when it has none. The box starts at the
 * text's point and is centred on it vertically, as the map draws it, with the
 * plate's 2 px margin.
 */
export function hitAnnotation(
  list: readonly Annotation[],
  lon: number,
  lat: number,
  pxPerDeg: number,
  boxes?: ReadonlyMap<string, TextBox>,
  factor = US_LONGITUDE_SCALE,
): string | null {
  const p = px([lon, lat], pxPerDeg, factor);
  for (let i = list.length - 1; i >= 0; i--) {
    const a = must(list[i], "list[i]");
    if (a.kind === "text") {
      const box = boxes?.get(a.text) ?? { w: a.text.length * TEXT_CHAR_PX, h: TEXT_HEIGHT };
      const [x, y] = px(a.at, pxPerDeg, factor);
      if (p[0] >= x - 2 && p[0] <= x + box.w + 2 && Math.abs(p[1] - y) <= box.h / 2) return a.id;
      continue;
    }
    const pts = a.points.map((q) => px(q, pxPerDeg, factor));
    if (
      pts.length === 1 &&
      Math.hypot(p[0] - must(pts[0], "pts[0]")[0], p[1] - must(pts[0], "pts[0]")[1]) <=
        ANNOTATION_HIT
    )
      return a.id;
    for (let j = 1; j < pts.length; j++)
      if (
        segmentDistance(p, must(pts[j - 1], "pts[j - 1]"), must(pts[j], "pts[j]")) <= ANNOTATION_HIT
      )
        return a.id;
  }
  return null;
}

/**
 * A stroke with the points it does not need dropped: Douglas–Peucker at
 * `tolPx` screen pixels (at the map's scale `pxPerDeg`). The ends are kept.
 */
export function simplifyStroke(
  points: readonly LonLat[],
  tolPx: number,
  pxPerDeg: number,
  factor = US_LONGITUDE_SCALE,
): LonLat[] {
  if (points.length <= 2) return points.map(([lon, lat]): LonLat => [lon, lat]);
  const pts = points.map((q) => px(q, pxPerDeg, factor));
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  // An explicit stack: a long freehand stroke must not recurse thousands deep.
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length) {
    const [from, to] = must(stack.pop(), "stack.pop()");
    let worst = -1;
    let far = 0;
    for (let i = from + 1; i < to; i++) {
      const d = segmentDistance(
        must(pts[i], "pts[i]"),
        must(pts[from], "pts[from]"),
        must(pts[to], "pts[to]"),
      );
      if (d > far) {
        far = d;
        worst = i;
      }
    }
    if (worst >= 0 && far > tolPx) {
      keep[worst] = 1;
      stack.push([from, worst], [worst, to]);
    }
  }
  const out: LonLat[] = [];
  for (let i = 0; i < points.length; i++)
    if (keep[i]) out.push([must(points[i], "points[i]")[0], must(points[i], "points[i]")[1]]);
  return out;
}
