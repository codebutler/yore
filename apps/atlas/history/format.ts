// The history disc's shared vocabulary: what a dated line is and what a
// former place is. Types and constants only; the codec joins them here later.
// Pure and headless (the builder and the app both import it).

export type HistoryLayer = "rail" | "canal" | "steamboat" | "county" | "interstate";
/** That order is the layer byte, 0..4, in history.bin. */
export const HISTORY_LAYERS: readonly HistoryLayer[] = [
  "rail",
  "canal",
  "steamboat",
  "county",
  "interstate",
];
/** "Never drawn solid" (an Interstate that was only ever under construction). */
export const NEVER = 9999;

/**
 * One line of one layer, drawn while `from ≤ year < until` (null = unbounded:
 * `from` null is undated, drawn always; `until` null is still there).
 * `building` is the year construction began, for dashed under-construction
 * segments. Points are integer microdegrees, at least two.
 */
export interface HistoryFeature {
  layer: HistoryLayer;
  from: number | null;
  until: number | null;
  building: number | null;
  line: [number, number][];
}

/** A GNIS former place (a feature the USGS marks historical) with coordinates. */
export interface FormerPlace {
  id: number;
  name: string;
  cls: string;
  state: string;
  county: string;
  lon: number;
  lat: number;
  desc: string | null;
}
