// Grid track-spec helpers and converters. Both backends consume these:
//   * pc-ui-dom: tracksToCss / placementToCss stringify to CSS values
//     for emotion / inline style.
//   * pc-ui-canvas: yoga-bind translates the same objects to Yoga's
//     {type, value} format and the per-axis setGrid* setters.
//
// Apps don't need to import these for the common case (`cols: 4`
// shorthand still works); they import when they need richer tracks
// (mixed fr/px, minmax, auto) or per-child placement.
//
// Carried verbatim from branch claude/jolly-sagan-aH8AO
// (js/lib/pc-ui-recipes/grid.js), ported to TS — runtime behavior
// unchanged; types added for the track / placement / gap shapes.

// Track kinds — opaque marker strings shared with yoga-bind.
export const FR = "fr";
export const PX = "px";
export const PERCENT = "percent";
export const MINMAX = "minmax";
export const AUTO = "auto";

// ── Track shapes ──────────────────────────────────────────────────────
export interface FrTrack {
  kind: typeof FR;
  value: number;
}
export interface PxTrack {
  kind: typeof PX;
  value: number;
}
export interface PercentTrack {
  kind: typeof PERCENT;
  value: number;
}
export interface MinmaxTrack {
  kind: typeof MINMAX;
  min: Track;
  max: Track;
}
export interface AutoTrack {
  kind: typeof AUTO;
}
// A track is any of the tagged objects above, a pre-baked CSS string, a
// bare number (treated as fr), or null/undefined (→ "auto").
export type Track =
  | FrTrack
  | PxTrack
  | PercentTrack
  | MinmaxTrack
  | AutoTrack
  | string
  | number
  | null
  | undefined;

// Track list → CSS gridTemplate{Columns,Rows}. A number is the
// `cols: 4` repeat shorthand; a string passes through; an array is
// space-joined.
export type Tracks = number | string | Track[] | null | undefined;

// Per-axis placement (gridColumn / gridRow).
export interface PlacementObject {
  start?: number;
  end?: number;
  span?: number;
}
export type Placement = number | string | PlacementObject | null | undefined;

// Gap input: a single number (both axes) or {x, y}.
export type GapInput = number | { x?: number; y?: number } | null | undefined;

// Track factory helpers. Authoring:  cols: [fr(1), px(120), auto()].
export const fr = (v: number): FrTrack => ({ kind: FR, value: v });
export const px = (v: number): PxTrack => ({ kind: PX, value: v });
export const percent = (v: number): PercentTrack => ({ kind: PERCENT, value: v });
export const minmax = (min: Track, max: Track): MinmaxTrack => ({ kind: MINMAX, min, max });
export const auto = (): AutoTrack => ({ kind: AUTO });

// One track → CSS string ("1fr", "120px", "auto", "minmax(100px, 2fr)").
// Accepts bare numbers (treated as fr) and pre-baked strings.
export function trackToCss(track: Track): string {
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
export function tracksToCss(tracks: Tracks): string | undefined {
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
export function placementToCss(value: Placement): string | undefined {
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
export function normalizeGap(value: GapInput): { column: number; row: number } | null {
  if (value == null) return null;
  if (typeof value === "number") return { column: value, row: value };
  return { column: value.x ?? 0, row: value.y ?? 0 };
}
