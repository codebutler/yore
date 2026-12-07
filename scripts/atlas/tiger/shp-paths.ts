// scripts/atlas/tiger/shp-paths.ts
// Where a TIGER/Line Shapefile year keeps its files, read only from listings
// (nothing here constructs a path a listing did not name). Two tree shapes,
// chosen by the year's row (`ShpYearSpec.tree`), never by the year:
//
//   flat    (2010–2024)  <root>EDGES/tl_2010_09007_edges.zip, FEATNAMES/, ADDR/,
//                        and the per-state PLACE and COUSUB files and the
//                        national COUNTY file under `stateDirs` (2010 puts
//                        them in a `2010/` subdirectory).
//   nested  (2007–2009)  <root>09_CONNECTICUT/09007_Middlesex/fe_2007_09007_edges.zip,
//                        with the state's files in the state directory.
//
// A flat layer directory holds ~3,234 files, past the UChicago listing API's
// 1,000-entry cap, so a state is listed by per-state prefixes
// (`EDGES/tl_2010_48`: Texas has 254 counties). Every path here is relative
// to the archive's `tiger/` root, as the Census and UChicago paths are.
//
// A county's layers are EDGES and FACES (both required: FACES is the only
// source of each edge side's state, place and cousub, through TFIDL/TFIDR),
// and FEATNAMES and ADDR (a county absent from their listing has no names or
// ranges: plan ruling 9). The build reads only the `.dbf` member of each
// FACES zip, never its `.shp`: the polygons, about 46% of a year's bytes, are
// downloaded but never parsed. The whole zip is mirrored all the same,
// because its sha256 is what the manifest and the Census oracle check; a
// `.dbf`-only fetch (HTTP ranges into the zip) would have no checksum to
// hold it to. Pure and headless.

import type { ShpLayer, ShpYearSpec } from "./shp-years.ts";

/** The layers a county's archive set holds. */
export const SHP_COUNTY_LAYERS = ["edges", "featnames", "addr", "faces"] as const;
export type ShpCountyLayer = (typeof SHP_COUNTY_LAYERS)[number];

export interface ShpCountyPaths {
  edges: string;
  featnames: string | null;
  addr: string | null;
  /** Read for its `.dbf` only (side geography by TFID); the `.shp` polygons are never parsed. */
  faces: string;
  /**
   * The county's own COUSUB file, only where the state has none of its own
   * (2007's nested tree has per-county cousub files only); null otherwise.
   */
  cousub: string | null;
}

export interface ShpStatePaths {
  place: string;
  /** The state's COUSUB file, or null when each county has its own (`ShpCountyPaths.cousub`). */
  cousub: string | null;
  /**
   * The state's own COUNTY file (`<prefix>_<ss>_county.zip`), or null when
   * the listing names none. Read only when the year has no national COUNTY
   * file (`shpCountyListPath` is null: 2007's nested tree has per-state
   * ones only); a year with both reads the national one.
   */
  county: string | null;
}

const base = (p: string): string => p.slice(p.lastIndexOf("/") + 1);
const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A layer file's name suffix: none, or the year's own two digits
 * (`place10` in 2010, `place` in 2020). `place00` is the 2000 vintage the
 * early years carry beside the current one, and is never chosen.
 */
function vintage(spec: ShpYearSpec): string {
  return `(?:${String(spec.year).slice(2)})?`;
}

/**
 * The listing prefixes to ask for one state.
 *
 * Flat: one prefix per layer, `<root><LAYER>/<prefix>_<ss>`, plus the state's
 * PLACE and COUSUB directories with the same filter; each answer is a state's
 * worth of files, under the API's cap.
 *
 * Nested: the tree must be walked, so the answer depends on what has been
 * listed so far (`listed`, full paths of every entry already listed, a
 * directory with its trailing slash): `<root>`, then the state's directory,
 * then each county directory not yet listed. An empty answer means the state
 * is fully listed.
 */
export function shpListPrefixes(
  spec: ShpYearSpec,
  st: string,
  listed: readonly string[] = [],
): string[] {
  if (spec.tree === "flat") {
    if (listed.length) return [];
    const dirs = spec.stateDirs;
    if (!dirs) throw new Error(`${spec.root}: a flat tree needs its stateDirs`);
    const filter = `${spec.prefix}_${st}`;
    const out = [
      ...SHP_COUNTY_LAYERS.map((l) => `${spec.root}${l.toUpperCase()}/${filter}`),
      `${spec.root}${dirs.place}${filter}`,
      `${spec.root}${dirs.cousub}${filter}`,
    ];
    if (spec.nationalCountyOmits?.includes(st)) out.push(`${spec.root}${dirs.county}${filter}`);
    return out;
  }
  const under = (dir: string) => listed.some((p) => p !== dir && p.startsWith(dir));
  if (!under(spec.root)) return [spec.root];
  const stateDir = listed.find((p) => new RegExp(`^${escape(spec.root)}${st}_[^/]+/$`).test(p));
  if (stateDir === undefined) throw new Error(`${spec.root}: no directory for state ${st}`);
  if (!under(stateDir)) return [stateDir];
  const countyDir = new RegExp(`^${escape(stateDir)}${st}\\d{3}_[^/]+/$`);
  return listed.filter((p) => countyDir.test(p) && !under(p));
}

/** "tl_2010_09007_edges.zip" → { county: "09007", layer: "edges" }; null for any other name. */
export function shpFileOf(
  spec: ShpYearSpec,
  name: string,
): { county: string; layer: ShpLayer } | null {
  const m = new RegExp(`^${escape(spec.prefix)}_(\\d{5})_(edges|featnames|addr|faces)\\.zip$`).exec(
    name,
  );
  if (!m) return null;
  return { county: m[1] as string, layer: m[2] as ShpLayer };
}

/** The one listed path whose name matches `re`; throws on none or several. */
function only(paths: readonly string[], re: RegExp, what: string): string | null {
  const hits = paths.filter((p) => re.test(base(p)));
  if (hits.length > 1) throw new Error(`${what}: several files (${hits.join(", ")})`);
  return hits[0] ?? null;
}

/**
 * Joins one state's listed paths (full paths below `tiger/`) into county →
 * layer paths and the state's files. Only paths under the year's root and of
 * state `st` count. Throws on a county with EDGES but no FACES (or the
 * reverse), on one with names or ranges but no EDGES, a
 * state with no PLACE file (or several), and a state with no COUSUB file
 * unless every county has one of its own.
 */
export function shpStateFiles(
  spec: ShpYearSpec,
  st: string,
  paths: readonly string[],
): { counties: Map<string, ShpCountyPaths>; state: ShpStatePaths } {
  const mine = paths.filter((p) => p.startsWith(spec.root));
  const layers = new Map<string, Partial<Record<ShpCountyLayer, string>>>();
  for (const p of mine) {
    const f = shpFileOf(spec, base(p));
    if (!f?.county.startsWith(st)) continue;
    const got = layers.get(f.county) ?? {};
    if (got[f.layer] !== undefined)
      throw new Error(
        `${spec.root} ${f.county}: two ${f.layer} files (${got[f.layer] ?? ""}, ${p})`,
      );
    got[f.layer] = p;
    layers.set(f.county, got);
  }
  const v = vintage(spec);
  const pre = escape(`${spec.prefix}_${st}`);
  const place = only(mine, new RegExp(`^${pre}_place${v}\\.zip$`), `${spec.root} ${st} place`);
  if (place === null) throw new Error(`${spec.root} ${st}: no place file in the listing`);
  const stateCousub = only(
    mine,
    new RegExp(`^${pre}_cousub${v}\\.zip$`),
    `${spec.root} ${st} cousub`,
  );
  const stateCounty = only(
    mine,
    new RegExp(`^${pre}_county${v}\\.zip$`),
    `${spec.root} ${st} county`,
  );
  const counties = new Map<string, ShpCountyPaths>();
  for (const c of [...layers.keys()].sort()) {
    const l = layers.get(c) ?? {};
    if (l.edges === undefined)
      throw new Error(`${spec.root} ${c}: listed FACES, FEATNAMES or ADDR but no EDGES`);
    if (l.faces === undefined) throw new Error(`${spec.root} ${c}: listed EDGES but no FACES`);
    let cousub: string | null = null;
    if (stateCousub === null) {
      cousub = only(
        mine,
        new RegExp(`^${escape(`${spec.prefix}_${c}`)}_cousub${v}\\.zip$`),
        `${spec.root} ${c} cousub`,
      );
      if (cousub === null)
        throw new Error(`${spec.root} ${st}: no cousub file for the state or for county ${c}`);
    }
    counties.set(c, {
      edges: l.edges,
      featnames: l.featnames ?? null,
      addr: l.addr ?? null,
      faces: l.faces,
      cousub,
    });
  }
  if (!counties.size) throw new Error(`${spec.root} ${st}: the listing names no county EDGES`);
  return { counties, state: { place, cousub: stateCousub, county: stateCounty } };
}

/** The listing prefix holding the national COUNTY file: `stateDirs.county` (flat), else the root. */
export function shpCountyListPrefix(spec: ShpYearSpec): string {
  return spec.root + (spec.stateDirs?.county ?? "");
}

/**
 * The national COUNTY file (`tl_<y>_us_county*.zip`) among listed paths, or
 * null when the listing has none (then each state's own COUNTY file,
 * `ShpStatePaths.county`, stands in); throws on several.
 */
export function shpCountyListPath(spec: ShpYearSpec, paths: readonly string[]): string | null {
  return only(
    paths.filter((x) => x.startsWith(spec.root)),
    new RegExp(`^${escape(spec.prefix)}_us_county${vintage(spec)}\\.zip$`),
    `${spec.root} national county`,
  );
}

/**
 * The COUNTY file a state's names are read from: the national one when the
 * year has it and does not omit `st`, else the state's own; throws when neither is listed.
 */
export function shpStateCountyPath(
  spec: ShpYearSpec,
  st: string,
  national: string | null,
  state: ShpStatePaths,
): string {
  const p = spec.nationalCountyOmits?.includes(st) ? state.county : (national ?? state.county);
  if (p === null)
    throw new Error(`${spec.root} ${st}: no national county file and none for the state`);
  return p;
}

/**
 * Every path a mirror keeps for one state: each county's layers and the
 * state's PLACE and COUSUB files (its COUNTY file is the caller's to add,
 * only when there is no national one: `shpStateCountyPath`).
 */
export function shpStatePaths(files: {
  counties: Map<string, ShpCountyPaths>;
  state: ShpStatePaths;
}): string[] {
  const out: string[] = [files.state.place];
  if (files.state.cousub !== null) out.push(files.state.cousub);
  for (const c of files.counties.values())
    for (const p of [c.edges, c.featnames, c.addr, c.faces, c.cousub]) if (p !== null) out.push(p);
  return out;
}

/** The DBF member a shapefile archive must hold: "TIGER2010/EDGES/tl_2010_09007_edges.zip" → "tl_2010_09007_edges.dbf". */
export function shpDbfMember(path: string): string {
  return base(path).replace(/\.zip$/i, ".dbf");
}
