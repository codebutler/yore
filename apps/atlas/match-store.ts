// match-store.ts — what the route worker reads another year's chains
// through for Compare and Play's Changes (design 2026-11-22-atlas-time,
// ruling 12): an edition's routable chains by tile, with no graph. A street
// disc opens its streets.bin store; a pmtiles disc its local.bin. Opening one
// costs a directory read, not a graph decode, so it never competes with the
// one routing graph the worker keeps.
//
// `changesBetween` reads both years' chains along both routes
// (route-changes.ts `corridorTiles`) and compares them. Headless.

import type { Survey } from "./catalog.ts";
import { acrossSurveys, rulesFor, type NamedChain } from "./road-match.ts";
import {
  compareRoutes,
  corridorTiles,
  type ChangeSide,
  type RouteChanges,
} from "./route-changes.ts";
import type { RouteRun } from "./route-runs.ts";
import { tileReader, uniqueChains, type TileChain, type TileReader } from "./tiger/format.ts";
import { streetTileReader } from "./tiger/street-routing.ts";
import { openStreetStore } from "./tiger/streets.ts";
import type { TigerFiles } from "./tiger-files.ts";

/** An edition's routable chains by tile (no graph). */
export async function openMatchReader(files: TigerFiles): Promise<TileReader> {
  if (files.format === "street")
    return streetTileReader(await openStreetStore(files.streets, files.classes));
  return tileReader(files.local);
}

/** The chains of `reader` in `tiles`, each once. */
export async function chainsIn(
  reader: TileReader,
  tiles: readonly [number, number][],
): Promise<TileChain[]> {
  const lists: TileChain[][] = [];
  for (const [tx, ty] of tiles) lists.push(await reader.tile(tx, ty));
  return uniqueChains(lists);
}

/** One year of a comparison: its route's runs, the chains reader and its survey. */
export interface MatchSide {
  year: number;
  survey: Survey;
  runs: readonly RouteRun[];
  reader: TileReader;
}

/** The Changes between two years' routes, each matched against the other's chains. */
export async function changesBetween(shown: MatchSide, other: MatchSide): Promise<RouteChanges> {
  const rules = rulesFor(shown.survey, other.survey);
  // Chains a tolerance and a little beyond away still cover a sample.
  const tiles = corridorTiles([shown.runs, other.runs], rules.meters + 40);
  const [shownChains, otherChains] = await Promise.all([
    chainsIn(shown.reader, tiles),
    chainsIn(other.reader, tiles),
  ]);
  const side = (s: MatchSide): ChangeSide => ({ year: s.year, runs: s.runs });
  return compareRoutes({
    shown: side(shown),
    other: side(other),
    shownChains: shownChains as NamedChain[],
    otherChains: otherChains as NamedChain[],
    rules,
    across: acrossSurveys(shown.survey, other.survey),
  });
}
