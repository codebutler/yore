// scripts/atlas/tiger94/assemble.ts
// One state's GHP items (ghp.ts) assembled into the disc build's chains:
// one unit per state, shaped as `assembleCounty`'s result so
// `TigerDiscBuild.addAssembled` takes it unchanged.
//
// - Copies merge. A chain with a different ZIP code on each side is filed
//   once in each side's ZIP page, carrying that side's ranges; chains are
//   merged by their vertices (either direction), each copy's ranges turned
//   to the kept direction, each range keeping its page's ZIP.
// - Classes (the engine's layers, docs/superpowers/specs/2026-11-24-atlas-
//   tiger94.md § "Classes"): 0 streets, 1 highways, 2 interstates, 3
//   railroads; 4 and 5 are further names of a chain already filed (5 a
//   numbered route's, 4 any other), always on a class 0-3 chain's vertices.
//   Railroads are left out and counted; a further name becomes an alternate
//   name of the chain it repeats, or, where no chain is filed under it, a
//   chain of its own (counted).
// - The disc files no road class a router could trust (a ramp is filed as a
//   street, as are most state routes), so nothing routes: each chain
//   carries a draw code (apps/atlas/tiger/classes.ts `GHP_DRAW_CODES`) and
//   `addressed`, like the 1980 disc.
// - Datum, measured (the spec § "Datum"): NAD27 in the lower 48 and Alaska,
//   converted with NADCON; Hawaii's vertices are already on NAD83 to the
//   file's 11 m grid and are kept as filed. A chain with a vertex no grid
//   covers is a fault in the file; it is left out and listed by its key.
//
// Pure and headless (NADCON's grids are read from the repository).

import { parseRoute, type Feature } from "../../../apps/atlas/tiger/names.ts";
import type { AssembledCounty, CountyStats, SideRange, TigerChain } from "../tiger/county.ts";
import { inHawaiiGrid, nad27ToNad83Covered } from "../tiger/datum.ts";
import type { GhpItem } from "./ghp.ts";
import { DIRECTIONS, STREET_TYPES } from "./ghp-tables.ts";

/** The engine's layer per class. */
export const GHP_CLASSES = [
  "Streets",
  "Highways",
  "Interstates",
  "Railroads",
  "Alt_Roads",
  "Route names",
] as const;

export interface GhpAssembly {
  assembled: AssembledCounty;
  /** Items read, by class. */
  items: Record<string, number>;
  /** Chains on the disc (after merging copies). */
  chains: number;
  /** Item copies merged into a chain already seen. */
  copiesMerged: number;
  /** Railroad chains left out. */
  railroads: number;
  /** Further names folded into their chain. */
  alternates: number;
  /** Further names whose chain is not filed, standing as chains of their own. */
  standalone: number;
  /** Ranges dropped as exact repeats of a range the chain already has. */
  repeatedRanges: number;
  /** Chains shorter than the files' 1e-4 degree grid, every vertex on one point: not drawn. */
  collapsed: number;
  /** The address ranges those chains carried, lost with them. */
  collapsedRanges: number;
  /**
   * Chains left out because a vertex lies outside every datum grid: a value
   * the file itself carries out of the country (Alabama's page 938 item 54,
   * which the engine reads the same way). By the first copy's key, with the
   * vertex as filed.
   */
  offGrid: { page: number; item: number; vertex: [number, number] }[];
  /** Chains by draw code. */
  byCode: Record<string, number>;
}

function emptyStats(): CountyStats {
  return {
    chains: 0,
    roads: 0,
    routable: 0,
    byCfcc: {},
    a0xRouted: 0,
    unparsedRouteLike: {},
    skippedRanges: 0,
    excludedSides: 0,
    undocumentedFlags: {},
    unnamedCodes: {},
    nameConflicts: {},
    quirks: {},
  };
}

/** An item's name as a Feature, null when it has none. */
export function ghpFeature(it: GhpItem): Feature | null {
  if (it.name === "") return null;
  return {
    dirp: it.dirp >= 0 ? (DIRECTIONS[it.dirp] ?? "") : "",
    name: it.name,
    type: it.type > 0 ? (STREET_TYPES[it.type - 1] ?? "") : "",
    dirs: it.dirs >= 0 ? (DIRECTIONS[it.dirs] ?? "") : "",
  };
}

/**
 * How a chain draws: its layer, raised by a numbered route it is filed
 * under (its name or a further name): "GHP-P" an Interstate (layer 2),
 * "GHP-S" a highway (layer 1) or a chain filed under an Interstate or US
 * route, "GHP-A" one filed under a state route, "GHP" any other street.
 */
export function ghpDrawCode(layer: number, names: readonly Feature[], state: string): string {
  if (layer === 2) return "GHP-P";
  const kinds = new Set(names.map((f) => parseRoute(f, { sc: state === "45" })?.kind));
  if (layer === 1 || kinds.has("I") || kinds.has("US")) return "GHP-S";
  if (kinds.has("S")) return "GHP-A";
  return "GHP";
}

/** Whether a vertex (1e-4 degree, x positive west) lies in a grid `ghpToNad83` can convert. */
export function onGrid(p: readonly [number, number]): boolean {
  const lon = -p[0] * 100;
  const lat = p[1] * 100;
  return inHawaiiGrid(lon, lat) || nad27ToNad83Covered(lon, lat) !== null;
}

/** A vertex (1e-4 degree, x positive west, NAD27) in µdeg NAD83. Throws where no grid covers it. */
export function ghpToNad83(p: readonly [number, number]): [number, number] {
  const lon = -p[0] * 100;
  const lat = p[1] * 100;
  if (inHawaiiGrid(lon, lat)) return [lon, lat];
  const s = nad27ToNad83Covered(lon, lat);
  if (!s)
    throw new Error(
      `GHP vertex (${String(lon / 1e6)}, ${String(lat / 1e6)}) is outside every NADCON grid`,
    );
  return s;
}

const vertexKey = (pts: readonly (readonly [number, number])[]): string =>
  pts.map((p) => `${String(p[0])},${String(p[1])}`).join(";");

/** Assembles one state's items. `state` is its FIPS code, two digits. */
export function assembleGhp(items: readonly GhpItem[], state: string): GhpAssembly {
  const counts: Record<string, number> = {};
  for (const it of items) {
    const name = GHP_CLASSES[it.cls];
    if (name === undefined)
      throw new Error(
        `GHP ${state}: item ${String(it.page)}/${String(it.item)} has class ${String(it.cls)}`,
      );
    counts[name] = (counts[name] ?? 0) + 1;
  }
  interface Draft {
    first: GhpItem;
    layer: number;
    pts: [number, number][];
    names: Feature[];
    ranges: SideRange[];
    seen: Set<string>;
  }
  const byKey = new Map<string, Draft>();
  const order: Draft[] = [];
  let copiesMerged = 0;
  let railroads = 0;
  let repeatedRanges = 0;
  const railKeys = new Set<string>();
  const addName = (d: Draft, f: Feature | null): void => {
    if (!f) return;
    if (
      !d.names.some(
        (g) => g.dirp === f.dirp && g.name === f.name && g.type === f.type && g.dirs === f.dirs,
      )
    )
      d.names.push(f);
  };
  /** Files an item's line, names and ranges: a new chain, or a copy merged into one seen. */
  const file = (it: GhpItem, layer: number): "new" | "merged" => {
    const fwd = vertexKey(it.pts);
    let d = byKey.get(fwd);
    let flipped = false;
    if (!d) {
      d = byKey.get(vertexKey([...it.pts].reverse()));
      flipped = d !== undefined;
    }
    const fresh = d === undefined;
    if (!d) {
      d = {
        first: it,
        layer,
        pts: it.pts.map((p) => [p[0], p[1]]),
        names: [],
        ranges: [],
        seen: new Set(),
      };
      byKey.set(fwd, d);
      order.push(d);
    }
    // A copy in a higher layer (one ZIP page files a chain as a highway, another as a street) keeps the higher.
    if (layer === 2 || (layer === 1 && d.layer === 0)) d.layer = layer;
    addName(d, ghpFeature(it));
    const zip = String(it.zip).padStart(5, "0");
    for (const r of it.ranges) {
      const side: "L" | "R" = flipped ? (r.side === "L" ? "R" : "L") : r.side;
      const from = flipped ? r.to : r.from;
      const to = flipped ? r.from : r.to;
      const k = `${side}${String(from)}-${String(to)}@${zip}`;
      if (d.seen.has(k)) {
        repeatedRanges++;
        continue;
      }
      d.seen.add(k);
      d.ranges.push({ side, from, to, imputed: false, zip, place: "", cousub: "" });
    }
    return fresh ? "new" : "merged";
  };
  // Primaries first (classes 0-3), so a further name finds its chain.
  for (const it of items) {
    if (it.cls > 3) continue;
    if (it.pts.length < 2)
      throw new Error(
        `GHP ${state}: item ${String(it.page)}/${String(it.item)} has ${String(it.pts.length)} vertex`,
      );
    if (it.cls === 3) {
      const fwd = vertexKey(it.pts);
      if (!railKeys.has(fwd) && !railKeys.has(vertexKey([...it.pts].reverse()))) railroads++;
      railKeys.add(fwd);
      continue;
    }
    if (file(it, it.cls) === "merged") copiesMerged++;
  }
  // Further names. One whose chain is not filed (Georgia's State Hwy 286
  // pieces by the Tennessee line: 19 in that state) is a road all the same,
  // and stands as a chain of its own under that name.
  let alternates = 0;
  let standalone = 0;
  for (const it of items) {
    if (it.cls < 4) continue;
    const d = byKey.get(vertexKey(it.pts)) ?? byKey.get(vertexKey([...it.pts].reverse()));
    if (d) {
      alternates++;
      addName(d, ghpFeature(it));
      continue;
    }
    if (railKeys.has(vertexKey(it.pts)) || railKeys.has(vertexKey([...it.pts].reverse()))) {
      alternates++; // a railroad's further name, left out with it
      continue;
    }
    if (file(it, 0) === "new") standalone++;
    else copiesMerged++;
  }
  const byCode: Record<string, number> = {};
  let collapsed = 0;
  let collapsedRanges = 0;
  const chains: TigerChain[] = [];
  const offGrid: GhpAssembly["offGrid"] = [];
  for (const d of order) {
    const pts: [number, number][] = [];
    let off: [number, number] | null = null;
    for (const p of d.pts) {
      if (!onGrid(p)) {
        off = p;
        break;
      }
      const q = ghpToNad83(p);
      const last = pts[pts.length - 1];
      if (!last || last[0] !== q[0] || last[1] !== q[1]) pts.push(q);
    }
    if (off) {
      offGrid.push({ page: d.first.page, item: d.first.item, vertex: off });
      continue;
    }
    if (pts.length < 2) {
      collapsed++;
      collapsedRanges += d.ranges.length;
      continue;
    }
    const cfcc = ghpDrawCode(d.layer, d.names, state);
    byCode[cfcc] = (byCode[cfcc] ?? 0) + 1;
    chains.push({
      // The first copy's key in the file: state, page, item.
      tlid: Number(state) * 2 ** 24 + d.first.page * 2048 + d.first.item,
      cfcc,
      cls: null,
      primary: d.names[0] ?? null,
      alts: d.names.slice(1),
      pts,
      stateL: state,
      stateR: state,
      ranges: d.ranges,
      skippedRanges: 0,
      addressed: true,
    });
  }
  const stats = emptyStats();
  stats.chains = items.length;
  stats.roads = chains.length;
  stats.byCfcc = { ...byCode };
  return {
    assembled: { chains, landmarks: [], localities: [], counties: {}, stats },
    items: counts,
    chains: chains.length,
    copiesMerged,
    railroads,
    alternates,
    standalone,
    repeatedRanges,
    collapsed,
    collapsedRanges,
    offGrid,
    byCode,
  };
}
