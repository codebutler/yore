// Grid track-spec helpers and converters. Both backends consume these:
//   * pc-ui-dom: tracksToCss / placementToCss stringify to CSS values
//     for emotion / inline style.
//   * pc-ui-canvas: yoga-bind translates the same objects to Yoga's
//     {type, value} format and the per-axis setGrid* setters.
//
// Apps don't need to import these for the common case (`cols: 4`
// shorthand still works); they import when they need richer tracks
// (mixed fr/px, minmax, auto) or per-child placement.

// Track kinds — opaque marker strings shared with yoga-bind.
export const FR = "fr";
export const PX = "px";
export const PERCENT = "percent";
export const MINMAX = "minmax";
export const AUTO = "auto";

// Track factory helpers. Authoring:  cols: [fr(1), px(120), auto()].
export const fr = (v) => ({ kind: FR, value: v });
export const px = (v) => ({ kind: PX, value: v });
export const percent = (v) => ({ kind: PERCENT, value: v });
export const minmax = (min, max) => ({ kind: MINMAX, min, max });
export const auto = () => ({ kind: AUTO });

// One track → CSS string ("1fr", "120px", "auto", "minmax(100px, 2fr)").
// Accepts bare numbers (treated as fr) and pre-baked strings.
export function trackToCss(track) {
  if (typeof track === "string") return track;
  if (typeof track === "number") return `${track}fr`;
  if (track == null) return "auto";
  switch (track.kind) {
    case FR:
      return `${track.value}fr`;
    case PX:
      return `${track.value}px`;
    case PERCENT:
      return `${track.value}%`;
    case AUTO:
      return "auto";
    case MINMAX:
      return `minmax(${trackToCss(track.min)}, ${trackToCss(track.max)})`;
  }
  return "auto";
}

// Track list → CSS gridTemplateColumns / gridTemplateRows value.
// Accepts:
//   number N      → "repeat(N, 1fr)"  (the cols: 4 shorthand)
//   string        → pass-through
//   array         → space-joined trackToCss results
export function tracksToCss(tracks) {
  if (tracks == null) return undefined;
  if (typeof tracks === "string") return tracks;
  if (typeof tracks === "number") return `repeat(${tracks}, 1fr)`;
  return tracks.map(trackToCss).join(" ");
}

// One axis placement → CSS gridColumn / gridRow value.
//   number 2                       → "2"
//   { start: 2 }                   → "2"
//   { start: 2, span: 3 }          → "2 / span 3"
//   { start: 2, end: 5 }           → "2 / 5"
//   { span: 2 }                    → "span 2"  (auto-placed)
//   "2 / 4"                        → pass-through
export function placementToCss(value) {
  if (value == null) return undefined;
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  const { start, end, span } = value;
  if (start != null && span != null) return `${start} / span ${span}`;
  if (start != null && end != null) return `${start} / ${end}`;
  if (span != null) return `span ${span}`;
  if (start != null) return String(start);
  return undefined;
}

// Gap → { column, row }. Accepts a number (both) or {x, y}.
export function normalizeGap(value) {
  if (value == null) return null;
  if (typeof value === "number") return { column: value, row: value };
  return { column: value.x ?? 0, row: value.y ?? 0 };
}
