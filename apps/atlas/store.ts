// store.ts — Atlas's pure, headless-testable logic plus the reactive
// UI-facing state the toolbar/search/statusbar chrome (view.ts) binds to.
//
// The map ENGINE — canvas drawing, pan/zoom pointer handling, tiled-data
// streaming, pushpin persistence — is DOM-owning machinery that lives in
// map-canvas.ts (the one DOM-owning module the no-DOM toolkit gate can't
// reach — canvas + third-party tile decoding aren't expressible through the
// toolkit). This file holds everything that IS portable: the pure
// projection/distance math map-canvas.ts's renderer uses (bun-tested), and
// the plain signals map-canvas.ts writes into so view.ts's widgets can react
// to mode/message/coords/edition/search-suggestion changes without reaching
// into the engine's internals. Routing is network.ts + router.ts.

import { signal, type Signal } from "../../sdk/gui/toolkit.ts";

// Equirectangular projection: scale longitude by cos(midlat) so the lower-48
// keeps roughly true proportions. World units are degrees; y points down.
const PROJECTION_K = Math.cos((38 * Math.PI) / 180);
export function worldX(lon: number): number {
  return lon * PROJECTION_K;
}
export function worldY(lat: number): number {
  return -lat;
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

export type AtlasMode = "pan" | "pin" | "route";

export interface CitySuggestion {
  name: string;
  state?: string;
  lon: number;
  lat: number;
  pop: number;
}

/** Rank city-search matches: substring match on name, biggest population
 *  first, capped to a short list — the toolbar suggestion dropdown's shape. */
export function matchCities(
  cities: ReadonlyArray<CitySuggestion>,
  query: string,
  limit = 8,
): CitySuggestion[] {
  const q = query.trim().toLowerCase();
  if (q.length < 2) return [];
  return cities
    .filter((c) => c.name.toLowerCase().includes(q))
    .sort((a, b) => b.pop - a.pop)
    .slice(0, limit);
}

/** Best single match for Enter-to-jump (same ranking as matchCities, top-1). */
export function bestCityMatch(
  cities: ReadonlyArray<CitySuggestion>,
  query: string,
): CitySuggestion | null {
  const q = query.trim().toLowerCase();
  if (!q) return null;
  const hits = cities.filter((c) => c.name.toLowerCase().includes(q)).sort((a, b) => b.pop - a.pop);
  return hits[0] || null;
}

// ── Reactive UI-facing state ──────────────────────────────────────────────
// map-canvas.ts (the canvas engine) writes into these; view.ts (the chrome)
// reads/binds them. Kept as plain data here so the shape is independent of
// any widget.
export interface AtlasState {
  mode: Signal<AtlasMode>;
  message: Signal<string>;
  coords: Signal<string>;
  editionActive: Signal<boolean>;
  query: Signal<string>;
  suggestions: Signal<CitySuggestion[]>;
}

export function createAtlasState(): AtlasState {
  return {
    mode: signal<AtlasMode>("pan"),
    message: signal(""),
    coords: signal(""),
    editionActive: signal(false),
    query: signal(""),
    suggestions: signal<CitySuggestion[]>([]),
  };
}
