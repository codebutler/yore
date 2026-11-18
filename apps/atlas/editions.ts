// apps/atlas/editions.ts
// The TIGER/Line editions, as Atlas knows them by id ("atlas-1992") and by
// their disc's meta.json. Headless: no storage, no DOM.

import type { JsonValue } from "../../sdk/std/json-value.ts";
import { TIGER_MPH, type TigerClass } from "./tiger/classes.ts";
import { TILE_DEG } from "./tiger/format.ts";
import { STREET_Q } from "./tiger/street-length.ts";
import { BUCKET_TILES, STREET_TILE_MICRO } from "./tiger/street-grid.ts";
import type { StreetClass } from "./tiger/streets.ts";
import { BASE_MAPS, EDITIONS, editionById } from "./catalog.ts";

export * from "./catalog.ts";

/** The TIGER editions, by edition id, ascending (the catalog's tiger-rt and
 *  tiger-shp rows). */
export const TIGER_EDITIONS: readonly string[] = EDITIONS.filter(
  (e) => e.kind === "tiger-rt" || e.kind === "tiger-shp",
).map((e) => e.id);

/** Every road edition Atlas knows, by id: the built-in highways, Detailed
 *  and the catalog's editions, ascending (the Layers panel's road rows are
 *  ROAD_ROWS from the same catalog). */
export const ROAD_EDITIONS: readonly string[] = [
  ...BASE_MAPS.map((b) => b.id),
  ...EDITIONS.map((e) => e.id),
];

/** Whether an edition id names a road edition Atlas knows. */
export function isRoadEdition(edition: string): boolean {
  return ROAD_EDITIONS.includes(edition);
}

/** Whether an edition id names a TIGER edition. */
export function isTigerEdition(edition: string): boolean {
  return TIGER_EDITIONS.includes(edition);
}

/** A TIGER edition's year ("atlas-2006" → 2006), or null for any other edition. */
export function tigerEditionYear(edition: string): number | null {
  return isTigerEdition(edition) ? (editionById(edition)?.year ?? null) : null;
}

/** meta.json's `tiger` member of a pmtiles disc (scripts/atlas/tiger/disc.ts discMeta). */
export interface PmtilesTigerMeta {
  format: "pmtiles";
  year: number;
  graph: string;
  graphGeom: string;
  local: string;
  places: string;
  highways: string;
  /** "/address/{ss}.bin": `{ss}` is a state FIPS code. */
  address: string;
  states: string[];
}

/** meta.json's `tiger` member of a street-format disc (discMeta, `format: "street"`). */
export interface StreetTigerMeta {
  format: "street";
  year: number;
  streets: string;
  graph: string;
  lines: string;
  places: string;
  highways: string;
  /** "/address/{ss}.bin": `{ss}` is a state FIPS code. */
  address: string;
  states: string[];
  /** Class index → [CFCC, routing class or null for a drawn-only chain]. */
  classes: StreetClass[];
}

/** meta.json's `tiger` member, by the disc's top-level `format`. */
export type TigerMeta = PmtilesTigerMeta | StreetTigerMeta;

const ROUTING_CLASSES: ReadonlySet<string> = new Set(Object.keys(TIGER_MPH));

/**
 * A disc meta.json's `tiger` member, or null when it has none (Detailed, or
 * a disc built before directions). The top-level `format` picks the shape:
 * "street" a street-format disc, "pmtiles" (or none, a disc built before
 * the field) today's. Throws on a malformed member, on an unknown format,
 * and on a disc whose `tileDeg` is not this Atlas's TILE_DEG (or, on a
 * street disc, whose bucket or q is not this Atlas's).
 */
export function tigerMeta(meta: JsonValue): TigerMeta | null {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return null;
  const top = meta as { readonly [key: string]: JsonValue };
  const t = top["tiger"];
  if (!t || typeof t !== "object" || Array.isArray(t)) return null;
  const m = t as { readonly [key: string]: JsonValue };
  const str = (k: string): string => {
    const v = m[k];
    if (typeof v !== "string") throw new Error(`atlas: meta.tiger.${k} is not a path`);
    return v;
  };
  const year = m["year"];
  const states = m["states"];
  if (typeof year !== "number" || !Array.isArray(states))
    throw new Error("atlas: meta.tiger has no year or states");
  // The router reads the local tiles and the stop windows in TILE_DEG tiles;
  // a disc cut at another size would route on the wrong blocks without a word.
  const tileDeg = m["tileDeg"];
  if (tileDeg !== TILE_DEG)
    throw new Error(
      `atlas: this ${String(year)} disc's tiles are ${JSON.stringify(tileDeg)}°, this Atlas reads ${String(TILE_DEG)}° tiles — rebuild or update the disc`,
    );
  const stateList = states.filter((s): s is string => typeof s === "string");
  const format = top["format"] ?? "pmtiles";
  if (format === "pmtiles")
    return {
      format,
      year,
      graph: str("graph"),
      graphGeom: str("graphGeom"),
      local: str("local"),
      places: str("places"),
      highways: str("highways"),
      address: str("address"),
      states: stateList,
    };
  if (format !== "street")
    throw new Error(
      `atlas: this ${String(year)} disc's format ${JSON.stringify(format)} is unknown`,
    );
  const fixed: [string, number][] = [
    ["bucketDeg", (BUCKET_TILES * STREET_TILE_MICRO) / 1e6],
    ["q", STREET_Q],
  ];
  for (const [k, want] of fixed)
    if (m[k] !== want)
      throw new Error(
        `atlas: this ${String(year)} disc's ${k} is ${JSON.stringify(m[k])}, this Atlas reads ${String(want)} — rebuild or update the disc`,
      );
  const classes = m["classes"];
  if (!Array.isArray(classes)) throw new Error("atlas: meta.tiger.classes is not a list");
  return {
    format,
    year,
    streets: str("streets"),
    graph: str("graph"),
    lines: str("lines"),
    places: str("places"),
    highways: str("highways"),
    address: str("address"),
    states: stateList,
    classes: classes.map((row, i): StreetClass => {
      const pair: readonly JsonValue[] = Array.isArray(row) ? row : [];
      const cfcc = pair[0];
      const cls = pair[1];
      if (
        pair.length !== 2 ||
        typeof cfcc !== "string" ||
        !(cls === null || (typeof cls === "string" && ROUTING_CLASSES.has(cls)))
      )
        throw new Error(`atlas: meta.tiger.classes[${String(i)}] is not [cfcc, class or null]`);
      return [cfcc, cls as TigerClass | null];
    }),
  };
}
