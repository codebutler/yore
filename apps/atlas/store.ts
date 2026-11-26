// store.ts — Atlas's pure, headless-testable logic plus the reactive
// UI-facing state the status bar (view.ts) binds to.
//
// The map ENGINE — canvas drawing, pan/zoom pointer handling, tiled-data
// streaming, pushpin persistence — is DOM-owning machinery that lives in
// map-canvas.ts (the one DOM-owning module the no-DOM toolkit gate can't
// reach — canvas + third-party tile decoding aren't expressible through the
// toolkit). This file holds everything that IS portable: the pure
// projection/distance math map-canvas.ts's renderer uses (bun-tested), and
// the plain signals map-canvas.ts writes into so view.ts's widgets can react
// to message/pointer/scale/edition changes without reaching into the
// engine's internals. Routing is network.ts + router.ts.

import { signal, type Signal } from "../../sdk/gui/toolkit.ts";
import type { TripPin } from "./trip-file.ts";

// Equirectangular projection: scale longitude by cos(midlat) so the lower-48
// keeps roughly true proportions. World units are degrees; y points down.
const PROJECTION_K = Math.cos((38 * Math.PI) / 180);
export function worldX(lon: number): number {
  return lon * PROJECTION_K;
}
export function worldY(lat: number): number {
  return -lat;
}
/** The longitude and latitude of a world point (worldX/worldY reversed). */
export function lonLatOfWorld(x: number, y: number): [number, number] {
  return [x / PROJECTION_K, -y];
}

const EARTH_MI = 3958.8;
/** Great-circle distance in miles between two lon/lat points. */
export function haversine(aLon: number, aLat: number, bLon: number, bLat: number): number {
  const toRad = Math.PI / 180;
  const dLat = (bLat - aLat) * toRad;
  const dLon = (bLon - aLon) * toRad;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(aLat * toRad) * Math.cos(bLat * toRad) * Math.sin(dLon / 2) ** 2;
  return EARTH_MI * 2 * Math.asin(Math.min(1, Math.sqrt(s)));
}

/** Statute miles in one degree of latitude (the map's y unit). */
const MILES_PER_DEGREE = 69.09;
/** CSS pixels in an inch. */
const CSS_PX_PER_INCH = 96;

/** "1 in ≈ 85 mi" for a map drawn at `scale` CSS pixels per degree of
 *  latitude, rounded to two significant digits. */
export function formatScale(scale: number): string {
  if (!(scale > 0)) return "";
  const miles = Number(((CSS_PX_PER_INCH / scale) * MILES_PER_DEGREE).toPrecision(2));
  return `1 in ≈ ${miles.toLocaleString("en-US")} mi`;
}

/** "41.31° N 105.59° W". */
export function formatCoords(lon: number, lat: number): string {
  return `${Math.abs(lat).toFixed(2)}° ${lat >= 0 ? "N" : "S"} ${Math.abs(lon).toFixed(2)}° ${lon >= 0 ? "E" : "W"}`;
}

// ── Reactive UI-facing state ──────────────────────────────────────────────
// map-canvas.ts (the canvas engine) writes into these; view.ts (the chrome)
// reads them. Kept as plain data here so the shape is independent of any
// widget.
export interface AtlasState {
  /** A transient line for the status bar ("Loading roads…"); "" for none. */
  message: Signal<string>;
  /** The map point under the pointer, or null before the pointer has moved. */
  pointer: Signal<{ lon: number; lat: number } | null>;
  /** The map's scale: CSS pixels per degree of latitude (0 before the first draw). */
  scale: Signal<number>;
  /** The road edition on the map: a `ROAD_SOURCES` id, or "none" (no roads). */
  edition: Signal<string>;
  /** The pushpins on the map (read-only here; the engine owns them). */
  pins: Signal<readonly TripPin[]>;
  /** Which road switches mean something on the edition on the map: its
   *  roads mark Interstates, and it carries ferry routes. */
  layerSupport: Signal<LayerSupport>;
}

export interface LayerSupport {
  interstates: boolean;
  ferries: boolean;
}

export function createAtlasState(): AtlasState {
  return {
    message: signal(""),
    pointer: signal<{ lon: number; lat: number } | null>(null),
    scale: signal(0),
    edition: signal("base"),
    pins: signal<readonly TripPin[]>([]),
    layerSupport: signal<LayerSupport>({ interstates: true, ferries: true }),
  };
}
