// Float wrap: the placement math of a `flow` container (LayoutState.mode
// "flow") — floats against its sides, and the text beside them.
//
// A floated child sits against its container's left or right content edge,
// starting where it would have started in the flow, out of the flow. The
// lines of later text that pass beside it are shortened by its margin box;
// the lines below its bottom run the full width again. A floated child that
// `clear`s a side starts below that side's earlier floats (so consecutive
// floats stack rather than sitting side by side).
//
// Pure and headless: the Skia renderer drives it with its native line
// breaker (sdk/platform/renderer/skia-paragraph.ts); tests drive it with fake
// line heights. The DOM renderer needs none of it — CSS floats do the same.

/** One float's margin box, in its flow container's content coordinates
 *  (y down from the content top). */
export interface PlacedFloat {
  readonly side: "left" | "right";
  readonly top: number;
  readonly bottom: number;
  /** The margin box's width: how far it reaches in from its side. */
  readonly width: number;
}

/** A stretch of a text box's height with constant insets: the lines whose
 *  top falls in [top, bottom) run from `left` to the box width minus
 *  `right`. Relative to the text's own top-left. The last band's bottom is
 *  Infinity. */
export interface WrapBand {
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
}

/** Where a box (a float included) that clears the given sides starts:
 *  at the flow's current y, or below those sides' earlier floats. */
export function clearedTop(
  y: number,
  clear: "left" | "right" | "both" | undefined,
  floats: readonly PlacedFloat[],
): number {
  if (!clear) return y;
  let top = y;
  for (const float of floats)
    if (clear === "both" || clear === float.side) top = Math.max(top, float.bottom);
  return top;
}

/** How far the floats overlapping [top, bottom) reach into a box that spans
 *  [boxLeft, boxLeft + boxWidth) of a container `containerWidth` wide. */
export function floatInsets(
  floats: readonly PlacedFloat[],
  top: number,
  bottom: number,
  boxLeft: number,
  boxWidth: number,
  containerWidth: number,
): { left: number; right: number } {
  let left = 0,
    right = 0;
  for (const float of floats) {
    if (float.bottom <= top || float.top >= bottom || float.bottom <= float.top) continue;
    if (float.side === "left") left = Math.max(left, float.width - boxLeft);
    else right = Math.max(right, boxLeft + boxWidth - (containerWidth - float.width));
  }
  return { left: Math.max(0, left), right: Math.max(0, right) };
}

/** The bands of a text box whose content starts `top` below the container's
 *  content top and spans [boxLeft, boxLeft + boxWidth). Empty when no float
 *  reaches it, so a caller can take the plain path. */
export function wrapBands(
  floats: readonly PlacedFloat[],
  top: number,
  boxLeft: number,
  boxWidth: number,
  containerWidth: number,
): WrapBand[] {
  const edges = new Set<number>([0]);
  for (const float of floats) {
    for (const y of [float.top - top, float.bottom - top]) if (y > 0) edges.add(y);
  }
  const sorted = [...edges].sort((a, b) => a - b);
  const bands: WrapBand[] = [];
  sorted.forEach((start, index) => {
    const end = sorted[index + 1] ?? Infinity;
    const { left, right } = floatInsets(
      floats,
      top + start,
      top + end,
      boxLeft,
      boxWidth,
      containerWidth,
    );
    const last = bands.at(-1);
    // Merge neighbours with the same insets: fewer cuts, same lines.
    if (last && last.left === left && last.right === right)
      bands[bands.length - 1] = { ...last, bottom: end };
    else bands.push({ top: start, bottom: end, left, right });
  });
  return bands.some((band) => band.left > 0 || band.right > 0) ? bands : [];
}

/** One laid-out line: [start, end) in the text's index space, and its
 *  height. */
export interface WrapLine {
  readonly start: number;
  readonly end: number;
  readonly height: number;
}

/** A run of consecutive lines laid out at one width: its text [start, end),
 *  where it sits relative to the text box, and how tall it is. */
export interface WrapSegment {
  readonly start: number;
  readonly end: number;
  readonly top: number;
  readonly left: number;
  readonly width: number;
  readonly height: number;
}

/**
 * Cut text into segments around the bands. `layoutAt(width, from)` lays the
 * text from index `from` to the end out at `width` and returns its lines
 * (indexes in the whole text's space). A line belongs to the band its top
 * falls in, so a line that starts beside a float is shortened even if it
 * reaches below it — as a CSS line box is.
 */
export function wrapSegments(
  bands: readonly WrapBand[],
  width: number,
  length: number,
  layoutAt: (width: number, from: number) => readonly WrapLine[],
): WrapSegment[] {
  const plain = [{ top: 0, bottom: Infinity, left: 0, right: 0 }];
  const list = bands.length ? bands : plain;
  const segments: WrapSegment[] = [];
  let y = 0,
    from = 0;
  // Every pass takes at least one line, so this ends; the bound guards a
  // line breaker that returns no progress.
  for (let guard = 0; guard <= length + list.length; guard++) {
    const band = list.find((candidate) => y < candidate.bottom) ?? list[list.length - 1];
    if (!band) throw new Error("Text wrapping requires at least one vertical band");
    const lineWidth = Math.max(0, width - band.left - band.right);
    const lines = layoutAt(lineWidth, from);
    let taken = 0,
      height = 0;
    while (taken < lines.length && (taken === 0 || y + height < band.bottom)) {
      const line = lines[taken];
      if (!line) throw new RangeError("Text line index is out of range");
      height += line.height;
      taken++;
    }
    const nextLine = lines[taken];
    const end = taken < lines.length ? nextLine?.start : length;
    if (end === undefined) throw new RangeError("Text line start is missing");
    segments.push({ start: from, end, top: y, left: band.left, width: lineWidth, height });
    y += height;
    if (taken >= lines.length || end <= from) break;
    from = end;
  }
  return segments;
}
