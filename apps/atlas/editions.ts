// apps/atlas/editions.ts
// The TIGER/Line editions, as Atlas knows them by id ("atlas-1992") and by
// their disc's meta.json. Headless: no storage, no DOM.

import type { JsonValue } from "../../sdk/std/json-value.ts";
import { TIGER_MPH, type TigerClass } from "./tiger/classes.ts";
import { TILE_DEG } from "./tiger/format.ts";
import { STREET_Q } from "./tiger/street-length.ts";
import { BUCKET_TILES, STREET_TILE_MICRO } from "./tiger/street-grid.ts";
import type { StreetClass } from "./tiger/streets.ts";
import { BASE_MAPS, ALL_EDITIONS, editionById } from "./catalog.ts";

export * from "./catalog.ts";

/** The TIGER editions, by edition id, ascending (the catalog's tiger-rt and
 *  tiger-shp rows). */
export const TIGER_EDITIONS: readonly string[] = ALL_EDITIONS.filter(
  (e) => e.kind === "tiger-rt" || e.kind === "tiger-shp",
).map((e) => e.id);

/** Every road edition Atlas knows, by id: the built-in highways, Detailed
 *  and the catalog's editions, ascending (the Layers panel's road rows are
 *  ROAD_ROWS from the same catalog). */
export const ROAD_EDITIONS: readonly string[] = [
  ...BASE_MAPS.map((b) => b.id),
  ...ALL_EDITIONS.map((e) => e.id),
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

/** The editions whose discs carry street files, ascending: every catalog
 *  kind does (TIGER, the NHPN major-road years, the 1980 city maps). Find
 *  and address search open them, and a routable one routes on its own disc,
 *  never on the built-in highways. */
export const STREET_FILE_EDITIONS: readonly string[] = ALL_EDITIONS.filter(
  (e) => e.kind !== "vmap0",
).map((e) => e.id);

/** Whether an edition's disc carries street files (a `tiger` meta member). */
export function hasStreetFiles(edition: string): boolean {
  return STREET_FILE_EDITIONS.includes(edition);
}

/** An edition's year when its disc has addresses to search ("atlas-1980" →
 *  1980), else null (the built-in map, Detailed). */
export function addressEditionYear(edition: string): number | null {
  const e = editionById(edition);
  return e !== null && e.addresses && hasStreetFiles(edition) ? e.year : null;
}

/** Whether an edition plans directions on its own roads or never plans at
 *  all: false for a catalog edition with `routable: false` (the 1980 city
 *  maps), which never routes — not even on the built-in highways. */
export function editionRoutes(edition: string): boolean {
  return editionById(edition)?.routable !== false;
}

/** Delta metadata linking a `street-delta` disc to its base `streets` disc. */
export interface StreetDeltaMeta {
  readonly base: string;
  readonly streetsDelta: string;
  readonly unchanged: readonly string[];
  readonly baseSha256?: string;
}

/** meta.json's `tiger` member of a street-format disc (discMeta, `format: "street"`). */
export interface StreetTigerMeta {
  format: "street" | "street-delta";
  year: number;
  streets: string;
  /** Null on a disc with no routing (no top-level `routing`: the 1980 DIME disc). */
  graph: string | null;
  /** The overview lines; null only on a disc with no routing that has none. */
  lines: string | null;
  places: string;
  highways: string;
  streetNames?: string;
  /** "/address/{ss}.bin": `{ss}` is a state FIPS code. */
  address: string;
  states: string[];
  /** Class index → [CFCC, routing class or null for a drawn-only chain]. */
  classes: StreetClass[];
  /** Present when `format === "street-delta"`. */
  delta?: StreetDeltaMeta;
}

/** meta.json's `tiger` member. */
export type TigerMeta = StreetTigerMeta;

/**
 * A TIGER disc in a layout this Atlas no longer reads: the retired
 * "pmtiles" layout, or one built before meta.json had a `format`. Every
 * published edition is street-format now, so such a disc is stale: the
 * channel offers its update, and nothing reads it in the meantime.
 */
export class RetiredDiscError extends Error {
  constructor(readonly edition: string) {
    super(`atlas: ${edition}'s disc is in a retired format — update it to use it`);
    this.name = "RetiredDiscError";
  }
}

/** Whether an installed disc is a TIGER edition in a retired layout
 *  (`RetiredDiscError`): its meta's top-level `format` is not "street". */
export function isRetiredDisc(edition: string, meta: JsonValue): boolean {
  if (!isTigerEdition(edition)) return false;
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return true;
  const format = (meta as { readonly [key: string]: JsonValue })["format"];
  return format !== "street" && format !== "street-delta";
}

const ROUTING_CLASSES: ReadonlySet<string> = new Set(Object.keys(TIGER_MPH));

function parseStreetDeltaMeta(top: { readonly [key: string]: JsonValue }): StreetDeltaMeta {
  const raw = top["delta"];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("atlas: street-delta disc has no delta metadata");
  }
  const d = raw as { readonly [key: string]: JsonValue };
  const base = d["base"];
  const streetsDelta = d["streetsDelta"];
  const unchangedRaw = d["unchanged"];
  const baseSha256 = d["baseSha256"];
  if (typeof base !== "string" || base === "") {
    throw new Error("atlas: meta.delta.base must be a package id");
  }
  if (typeof streetsDelta !== "string" || streetsDelta === "") {
    throw new Error("atlas: meta.delta.streetsDelta must be a path");
  }
  if (!Array.isArray(unchangedRaw) || unchangedRaw.some((p) => typeof p !== "string")) {
    throw new Error("atlas: meta.delta.unchanged must be a list of paths");
  }
  if (
    baseSha256 !== undefined &&
    (typeof baseSha256 !== "string" || !/^[0-9a-f]{64}$/.test(baseSha256))
  ) {
    throw new Error("atlas: meta.delta.baseSha256 must be a 64-char hex digest");
  }
  return {
    base,
    streetsDelta,
    unchanged: unchangedRaw.filter((p): p is string => typeof p === "string"),
    ...(baseSha256 !== undefined ? { baseSha256 } : {}),
  };
}

/**
 * A disc meta.json's `tiger` member, or null when it has none (Detailed, or
 * a disc built before directions). Throws a `RetiredDiscError` on a disc
 * whose top-level `format` is "pmtiles" or absent (the retired layout), and
 * an Error on a malformed member, on an unknown format, and on a disc whose
 * `tileDeg`, bucket or q is not this Atlas's. A street disc with no
 * top-level `routing` (the 1980 DIME disc: streets, places and addresses,
 * never routed) names no graph and may name lines (its overview); one with
 * `routing` must name both.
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
  const format = top["format"];
  if (format === undefined || format === "pmtiles")
    throw new RetiredDiscError(`TIGER ${String(year)}`);
  if (format !== "street" && format !== "street-delta")
    throw new Error(
      `atlas: this ${String(year)} disc's format ${JSON.stringify(format)} is unknown`,
    );
  const delta = format === "street-delta" ? parseStreetDeltaMeta(top) : undefined;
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
  const routing = top["routing"] !== undefined;
  return {
    format,
    year,
    streets: str("streets"),
    graph: routing ? str("graph") : null,
    // A disc with no routing may still carry overview lines (1980's, from its major streets).
    lines: routing || m["lines"] !== undefined ? str("lines") : null,
    places: str("places"),
    highways: str("highways"),
    ...(top.streetNames === "/find/streets.json.gz" ? { streetNames: top.streetNames } : {}),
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
    ...(delta ? { delta } : {}),
  };
}
