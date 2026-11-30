// The .trip file: schema and codec. Pure and headless (only types and the
// headless edition ids come in from sibling modules), so it loads under
// `bun test` and is safe to run on a file read from disk or received from a
// peer.
//
// On disk a trip is one flat object. Scalars and small lists (stops,
// options, settings, views) are plain keys; every pin, annotation and
// measure is a key of its own (`pin:<id>`, `note:<id>`, `measure:<id>`) so
// two peers editing different items touch different keys.

import type { JsonValue } from "../../sdk/std/json-value.ts";
import { isRoadEdition } from "./editions.ts";
import {
  choiceFromEdition,
  editionInEffect,
  parseChoice,
  type MapChoice,
  type PublishedLookup,
} from "./map-choice.ts";
import type { RouteOptions } from "./router.ts";
import type { StopSource } from "./stops.ts";
import { TRIP_RANGES, type ResolvedStop, type TripSettings } from "./trip.ts";
import type { SavedView, ViewPlace } from "./views.ts";

export const TRIP_FORMAT = "yore.atlas.trip";
export const TRIP_VERSION = 1;

export type LonLat = [number, number];

export interface TripStop {
  id: string;
  source: StopSource;
  resolved: ResolvedStop | null;
  /** The edition the stop was resolved on, or null while unresolved. */
  resolvedOn: string | null;
}

export interface TripPin {
  id: string;
  lon: number;
  lat: number;
  label: string;
  n: number;
}

export type Annotation =
  | { id: string; kind: "line"; points: LonLat[]; n: number }
  | { id: string; kind: "highlight"; points: LonLat[]; n: number }
  | { id: string; kind: "text"; at: LonLat; text: string; n: number };

export type Measure =
  | { id: string; kind: "path"; points: LonLat[]; n: number }
  | { id: string; kind: "radius"; centre: LonLat; miles: number; n: number };

export interface Trip {
  /** The map the trip is planned on (its `map` and `year` keys). */
  map: MapChoice;
  stops: TripStop[];
  roundTrip: boolean;
  options: RouteOptions;
  settings: TripSettings;
  view: ViewPlace | null;
  views: SavedView[];
  pins: TripPin[];
  annotations: Annotation[];
  measures: Measure[];
}

export const MAX_STOPS = 200;
export const MAX_VIEWS = 200;
export const MAX_PINS = 5000;
export const MAX_ANNOTATIONS = 5000;
export const MAX_MEASURES = 1000;
export const MAX_POINTS = 10000;
export const MAX_STRING = 1000;

const str = (s: string): string => (s.length > MAX_STRING ? s.slice(0, MAX_STRING) : s);

export class TripFormatError extends Error {}

type Obj = { readonly [key: string]: JsonValue };

const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

const DEFAULT_OPTIONS: RouteOptions = {
  objective: "quickest",
  avoidTolls: false,
  avoidFerries: false,
};

export function emptyTrip(settings: TripSettings, map: MapChoice): Trip {
  return {
    map: { ...map },
    stops: [
      { id: "s1", source: { kind: "place", query: "" }, resolved: null, resolvedOn: null },
      { id: "s2", source: { kind: "place", query: "" }, resolved: null, resolvedOn: null },
    ],
    roundTrip: false,
    options: { ...DEFAULT_OPTIONS },
    settings: { ...settings },
    view: null,
    views: [],
    pins: [],
    annotations: [],
    measures: [],
  };
}

function lonLat(v: unknown): LonLat | null {
  if (!Array.isArray(v) || v.length !== 2) return null;
  return finite(v[0]) && finite(v[1]) ? [v[0], v[1]] : null;
}

function lonLats(v: unknown): LonLat[] | null {
  if (!Array.isArray(v) || v.length === 0) return null;
  const out: LonLat[] = [];
  for (const p of v.slice(0, MAX_POINTS)) {
    const ll = lonLat(p);
    if (!ll) return null;
    out.push(ll);
  }
  return out;
}

function decodeResolved(v: unknown): ResolvedStop | null {
  if (!isObj(v)) return null;
  const { lon, lat, label } = v;
  if (!finite(lon) || !finite(lat) || typeof label !== "string") return null;
  return { lon, lat, label: str(label) };
}

function decodeSource(v: unknown): StopSource {
  if (isObj(v)) {
    if (v.kind === "point" && finite(v.lon) && finite(v.lat) && typeof v.label === "string") {
      return { kind: "point", lon: v.lon, lat: v.lat, label: str(v.label) };
    }
    if (v.kind === "place" && typeof v.query === "string") {
      return { kind: "place", query: str(v.query) };
    }
  }
  return { kind: "place", query: "" };
}

function decodeStops(v: unknown, fallback: TripStop[]): TripStop[] {
  if (!Array.isArray(v)) return fallback;
  const out: TripStop[] = [];
  const seen = new Set<string>();
  for (const item of v) {
    if (out.length >= MAX_STOPS) break;
    if (!isObj(item) || typeof item.id !== "string" || seen.has(item.id)) continue;
    seen.add(item.id);
    const resolved = decodeResolved(item.resolved);
    out.push({
      id: item.id,
      source: decodeSource(item.source),
      resolved,
      resolvedOn: resolved && typeof item.resolvedOn === "string" ? item.resolvedOn : null,
    });
  }
  return out.length > 0 ? out : fallback;
}

function decodeOptions(v: unknown): RouteOptions {
  if (!isObj(v)) return { ...DEFAULT_OPTIONS };
  return {
    objective: v.objective === "shortest" ? "shortest" : "quickest",
    avoidTolls: v.avoidTolls === true,
    avoidFerries: v.avoidFerries === true,
  };
}

function decodeSettings(v: unknown, defaults: TripSettings): TripSettings {
  const out = { ...defaults };
  if (!isObj(v)) return out;
  for (const key of Object.keys(defaults) as (keyof TripSettings)[]) {
    const value = v[key];
    const range = TRIP_RANGES[key];
    if (finite(value) && value >= range.min && value <= range.max) out[key] = value;
  }
  return out;
}

function decodeViewPlace(v: unknown): ViewPlace | null {
  if (!isObj(v)) return null;
  const { cx, cy, scale } = v;
  if (!finite(cx) || !finite(cy) || !finite(scale) || scale <= 0) return null;
  return {
    cx,
    cy,
    scale,
    ...(finite(v.parallel) && Math.abs(v.parallel) <= 90 ? { parallel: v.parallel } : {}),
  };
}

/** Saved views from untrusted JSON: damaged ones dropped, at most MAX_VIEWS. */
export function decodeViews(v: unknown): SavedView[] {
  if (!Array.isArray(v)) return [];
  const out: SavedView[] = [];
  const seen = new Set<string>();
  for (const item of v) {
    if (out.length >= MAX_VIEWS) break;
    const place = decodeViewPlace(item);
    if (!place || !isObj(item)) continue;
    const { id, name } = item;
    if (typeof id !== "string" || typeof name !== "string" || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name: str(name), ...place });
  }
  return out;
}

/** One pin from untrusted JSON, or null when damaged. */
export function decodePin(id: string, v: unknown): TripPin | null {
  if (!isObj(v)) return null;
  const { lon, lat, label, n } = v;
  if (!finite(lon) || !finite(lat) || !finite(n)) return null;
  return { id, lon, lat, label: typeof label === "string" ? str(label) : "", n };
}

function decodeAnnotation(id: string, v: JsonValue | undefined): Annotation | null {
  if (!isObj(v) || !finite(v.n)) return null;
  const n = v.n;
  if (v.kind === "line" || v.kind === "highlight") {
    const points = lonLats(v.points);
    return points ? { id, kind: v.kind, points, n } : null;
  }
  if (v.kind === "text") {
    const at = lonLat(v.at);
    return at && typeof v.text === "string" ? { id, kind: "text", at, text: str(v.text), n } : null;
  }
  return null;
}

function decodeMeasure(id: string, v: JsonValue | undefined): Measure | null {
  if (!isObj(v) || !finite(v.n)) return null;
  const n = v.n;
  if (v.kind === "path") {
    const points = lonLats(v.points);
    return points ? { id, kind: "path", points, n } : null;
  }
  if (v.kind === "radius") {
    const centre = lonLat(v.centre);
    return centre && finite(v.miles) && v.miles >= 0
      ? { id, kind: "radius", centre, miles: v.miles, n }
      : null;
  }
  return null;
}

const byOrder = (a: { n: number; id: string }, b: { n: number; id: string }): number =>
  a.n - b.n || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * The trip's map. `map` and `year` are this Atlas's; `edition` is what an
 * older Atlas reads and writes, and `mapEdition` is the `edition` this Atlas
 * last wrote beside them. When the two disagree an older Atlas changed the
 * map, and `edition` wins. Only an edition Atlas knows counts: anything else
 * (a newer Atlas's, a damaged file's) is the default, never a stranger's
 * string in the note line.
 */
function decodeMap(value: Obj, fallback: MapChoice): MapChoice {
  const { edition, mapEdition } = value;
  // `edition` is the edition in effect: a year's alternate when the trip chose one.
  const choice = parseChoice({
    map: value.map,
    year: value.year,
    region: value.region,
    edition: value.edition,
  });
  if (choice && mapEdition === edition) return choice;
  if (typeof edition === "string" && isRoadEdition(edition))
    return choiceFromEdition(edition, choice?.year ?? fallback.year);
  return choice ?? { ...fallback };
}

/**
 * Reads a trip from a value off disk or from a peer. Refuses another format
 * or a newer version (TripFormatError); anything else damaged falls back to
 * defaults for that key, and a damaged item is dropped.
 */
export function decodeTrip(
  value: JsonValue,
  defaults: { settings: TripSettings; map: MapChoice },
): Trip {
  // A zero-byte new file reads as null or "": an empty trip.
  if (value === null || value === "") return emptyTrip(defaults.settings, defaults.map);
  if (!isObj(value)) throw new TripFormatError("This file is not an Atlas trip.");
  const keys = Object.keys(value);
  if (keys.length === 0) return emptyTrip(defaults.settings, defaults.map);
  if (value.format !== TRIP_FORMAT) throw new TripFormatError("This file is not an Atlas trip.");
  if (finite(value.version) && value.version > TRIP_VERSION) {
    throw new TripFormatError(
      `This trip was saved by a newer Atlas (version ${String(value.version)}).`,
    );
  }
  const base = emptyTrip(defaults.settings, defaults.map);
  const pins: TripPin[] = [];
  const annotations: Annotation[] = [];
  const measures: Measure[] = [];
  for (const key of keys) {
    const colon = key.indexOf(":");
    if (colon < 0) continue;
    const prefix = key.slice(0, colon);
    const id = key.slice(colon + 1);
    const item = value[key];
    if (prefix === "pin") {
      const p = decodePin(id, item);
      if (p) pins.push(p);
    } else if (prefix === "note") {
      const a = decodeAnnotation(id, item);
      if (a) annotations.push(a);
    } else if (prefix === "measure") {
      const m = decodeMeasure(id, item);
      if (m) measures.push(m);
    }
  }
  return {
    map: decodeMap(value, defaults.map),
    stops: decodeStops(value.stops, base.stops),
    roundTrip: value.roundTrip === true,
    options: decodeOptions(value.options),
    settings: decodeSettings(value.settings, defaults.settings),
    view: decodeViewPlace(value.view),
    views: decodeViews(value.views),
    pins: pins.sort(byOrder).slice(0, MAX_PINS),
    annotations: annotations.sort(byOrder).slice(0, MAX_ANNOTATIONS),
    measures: measures.sort(byOrder).slice(0, MAX_MEASURES),
  };
}

/** A pin, note or measure as written: its id is the key, not a field. */
function withoutId(item: { readonly id: string }): JsonValue {
  const { id: _id, ...rest } = item;
  return rest as unknown as JsonValue;
}

/** A map choice as a trip's four map keys: `map` and `year`, plus `edition`
 *  (the edition in effect, "base" when none) for older Atlases, and
 *  `mapEdition`, the same id, so an older Atlas's rewrite of `edition` shows.
 *  `published` is the edition card's lookup (layers.ts `discPublished`), so
 *  an unpublished edition is never written as the one in effect. */
export function encodeMap(
  map: MapChoice,
  published: PublishedLookup,
): {
  map: string;
  year: number;
  edition: string;
  mapEdition: string;
  region?: string;
} {
  const edition = editionInEffect(map, published) ?? "base";
  return {
    map: map.map,
    year: map.year,
    edition,
    mapEdition: edition,
    ...(map.region ? { region: map.region } : {}),
  };
}

/** The trip as the flat object that is written to disk (`published` as for
 *  `encodeMap`). */
export function encodeTrip(trip: Trip, published: PublishedLookup): { [key: string]: JsonValue } {
  const out: { [key: string]: JsonValue } = {
    format: TRIP_FORMAT,
    version: TRIP_VERSION,
    ...encodeMap(trip.map, published),
    stops: trip.stops.map((s) => ({ ...s })) as unknown as JsonValue,
    roundTrip: trip.roundTrip,
    options: { ...trip.options },
    settings: { ...trip.settings },
    view: trip.view ? { ...trip.view } : null,
    views: trip.views.map((v) => ({ ...v })),
  };
  for (const p of trip.pins) out[`pin:${p.id}`] = withoutId(p);
  for (const a of trip.annotations) out[`note:${a.id}`] = withoutId(a);
  for (const m of trip.measures) out[`measure:${m.id}`] = withoutId(m);
  return out;
}

/** A fresh item id: 8 lowercase hex characters. */
export function tripId(): string {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
