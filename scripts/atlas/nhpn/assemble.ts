// NHPN links → the TIGER disc build's assembled units (one per state), so
// the street pass, the graph, lines.bin and Find's highway rows are made by
// the same code as every TIGER edition's (tiger/disc.ts `addAssembled`).
// A link is a chain: its id is its TLID, its class code (classify.ts) its
// CFCC, its signs its names; it has no address ranges and no sides beyond
// its state. Links not open to traffic (STATUS 0) and links outside the 50
// states and DC (Puerto Rico: no edition has it) are left out and counted.
// Pure and headless.

import { effectiveClass } from "../../../apps/atlas/tiger/classes.ts";
import { chainRoute } from "../../../apps/atlas/tiger/names.ts";
import type { AssembledCounty, CountyStats, TigerChain } from "../tiger/county.ts";
import { STATE_NAMES } from "../tiger/states.ts";
import { newClassStats, nhpnCode, nhpnFeatures, type NhpnClassStats } from "./classify.ts";
import type { NhpnLink } from "./read.ts";

export interface NhpnAssembly {
  /** State FIPS → its unit, sorted by state. */
  units: Map<string, AssembledCounty>;
  classes: NhpnClassStats;
  /** Links left out: not open to traffic, and by state where no edition has the state. */
  leftOut: { notOpen: number; byState: Record<string, number> };
}

function stats(): CountyStats {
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

/** Rounds degrees to integer µdeg, dropping points that round together. */
function micro(line: readonly [number, number][]): [number, number][] {
  const out: [number, number][] = [];
  for (const [x, y] of line) {
    const p: [number, number] = [Math.round(x * 1e6), Math.round(y * 1e6)];
    const q = out[out.length - 1];
    if (!q || q[0] !== p[0] || q[1] !== p[1]) out.push(p);
  }
  return out;
}

/**
 * The units of one vintage. `states`: the states to keep (a CT slice), or
 * null for every state. Throws on a link id used twice and on a link whose
 * µdeg line collapses to one point.
 */
export function assembleNhpn(
  links: readonly NhpnLink[],
  states: ReadonlySet<string> | null,
): NhpnAssembly {
  const classes = newClassStats();
  const leftOut = { notOpen: 0, byState: {} as Record<string, number> };
  const byState = new Map<string, TigerChain[]>();
  const ids = new Set<number>();
  for (const l of links) {
    if (ids.has(l.id)) throw new Error(`nhpn: link id ${String(l.id)} appears twice`);
    ids.add(l.id);
    if (STATE_NAMES[l.state] === undefined) {
      leftOut.byState[l.state] = (leftOut.byState[l.state] ?? 0) + 1;
      continue;
    }
    if (states && !states.has(l.state)) continue;
    if (!l.open) {
      leftOut.notOpen++;
      continue;
    }
    const code = nhpnCode(l, classes);
    const names = nhpnFeatures(l, classes);
    const primary = names[0] ?? null;
    const alts = names.slice(1);
    const ctx = { sc: l.state === "45" };
    const cls = effectiveClass(code, chainRoute(primary, alts, ctx));
    const pts = micro(l.line);
    if (pts.length < 2)
      throw new Error(`nhpn: link ${String(l.id)} collapses to one point in µdeg`);
    const chain: TigerChain = {
      tlid: l.id,
      cfcc: code,
      cls,
      primary,
      alts,
      pts,
      stateL: l.state,
      stateR: l.state,
      ranges: [],
      skippedRanges: 0,
    };
    const list = byState.get(l.state);
    if (list) list.push(chain);
    else byState.set(l.state, [chain]);
  }
  const units = new Map<string, AssembledCounty>();
  for (const st of [...byState.keys()].sort()) {
    const chains = byState.get(st) ?? [];
    const s = stats();
    s.chains = chains.length;
    s.roads = chains.length;
    s.routable = chains.filter((c) => c.cls !== null).length;
    for (const c of chains) s.byCfcc[c.cfcc] = (s.byCfcc[c.cfcc] ?? 0) + 1;
    units.set(st, { chains, landmarks: [], localities: [], counties: {}, stats: s });
  }
  return { units, classes, leftOut };
}
