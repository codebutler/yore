// The Places disc's sources (docs/superpowers/specs/2026-11-22-atlas-places-
// design.md): every file the build reads, where it comes from and, for the
// files that never change, how many bytes it has. The fetcher (fetch.mjs)
// downloads each once into <root>/places/<id>/<file name> and records its
// sha256 in <root>/places/manifest.json; the build reads the mirror only.
//
// robots.txt, checked 2026-11-22: prd-tnm.s3.amazonaws.com has none;
// www2.census.gov names only other crawlers; www.ngdc.noaa.gov allows
// /mgg/global/relief and asks a 60 s crawl delay (one request);
// mapservices.nps.gov has none.

export type PlacesSourceId = "gnis-2021" | "gaz-places-2010" | "etopo1" | "nrhp" | "nrhp-polygons";

export interface PlacesSourceSpec {
  id: PlacesSourceId;
  url: string;
  /** The body's bytes, or null for a file that changes upstream. */
  bytes: number | null;
  /** The file name in the mirror. */
  file: string;
}

/** The User-Agent of every Places fetch: generic, and true to what it is. */
export const PLACES_USER_AGENT = "YoreAtlasBuilder/1.0 (place gazetteer)";

/** The NPS National Register service: layer 0 its points, layer 1 the
 *  properties mapped as polygons (districts, large sites), queried in pages. */
export const NRHP_SERVICE =
  "https://mapservices.nps.gov/arcgis/rest/services/cultural_resources/nrhp_locations/MapServer";
/** Polygons are fetched simplified to this many degrees: only their centre is kept. */
export const NRHP_POLYGON_OFFSET = 0.01;
/** Features per NRHP page (the layer's maxRecordCount). */
export const NRHP_PAGE = 2000;

export const PLACES_SOURCES: readonly PlacesSourceSpec[] = [
  {
    id: "gnis-2021",
    url: "https://prd-tnm.s3.amazonaws.com/StagedProducts/GeographicNames/Archive/MainDomestic/AllStates.zip",
    bytes: 85_439_697,
    file: "AllStates.zip",
  },
  {
    id: "gaz-places-2010",
    url: "https://www2.census.gov/geo/docs/maps-data/data/gazetteer/Gaz_places_national.zip",
    bytes: 1_276_349,
    file: "Gaz_places_national.zip",
  },
  {
    id: "etopo1",
    url: "https://www.ngdc.noaa.gov/mgg/global/relief/ETOPO1/data/ice_surface/grid_registered/binary/etopo1_ice_g_i2.zip",
    bytes: 322_504_559,
    file: "etopo1_ice_g_i2.zip",
  },
  // The pages' features, joined into one JSON file per layer (fetch.mjs);
  // they change upstream, so their sha256 is recorded per fetch.
  { id: "nrhp", url: `${NRHP_SERVICE}/0/query`, bytes: null, file: "nrhp-points.json" },
  { id: "nrhp-polygons", url: `${NRHP_SERVICE}/1/query`, bytes: null, file: "nrhp-polygons.json" },
];

export interface PlacesManifestEntry {
  id: PlacesSourceId;
  path: string;
  url: string;
  bytes: number;
  sha256: string;
  fetched: string;
}

/** A source's path below the mirror root. */
export function placesMirrorPath(spec: PlacesSourceSpec): string {
  return `places/${spec.id}/${spec.file}`;
}

/** One NRHP page's query URL: the fields the build reads, in WGS84, by
 *  OBJECTID; a polygon layer's shapes simplified to NRHP_POLYGON_OFFSET. */
export function nrhpPageUrl(layer: 0 | 1, offset: number, fields: readonly string[]): string {
  const q = new URLSearchParams({
    where: "1=1",
    outFields: fields.join(","),
    orderByFields: "OBJECTID",
    resultOffset: String(offset),
    resultRecordCount: String(NRHP_PAGE),
    outSR: "4326",
    ...(layer === 1
      ? { maxAllowableOffset: String(NRHP_POLYGON_OFFSET), geometryPrecision: "4" }
      : {}),
    f: "json",
  });
  return `${NRHP_SERVICE}/${String(layer)}/query?${q.toString()}`;
}

/** An NRHP layer's count query URL. */
export function nrhpCountUrl(layer: 0 | 1): string {
  return `${NRHP_SERVICE}/${String(layer)}/query?where=1%3D1&returnCountOnly=true&f=json`;
}

/** Throws when the first bytes of a download are HTML (an error page served as 200). */
export function refuseHtml(head: Uint8Array, what: string): void {
  const s = new TextDecoder("latin1").decode(head.subarray(0, 256)).trimStart().toLowerCase();
  if (s.startsWith("<!doctype html") || s.startsWith("<html") || s.startsWith("<?xml"))
    throw new Error(`${what}: the server answered with a page, not the file`);
}
