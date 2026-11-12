// apps/atlas/tiger/topology.ts
// TIGER chains made into a routable Network: node layers (the limited-access
// rule) and `buildTigerNetwork`. Spec § "Connectivity on TIGER editions";
// Global Constraints and ruling 8 of the TIGER plan
// (docs/superpowers/plans/2026-11-12-atlas-tiger.md).
//
// TIGER nodes its crossings: two chains meet only where they share an end
// coordinate. But an overpass with no exit shares one too, so a freeway (A1)
// and a street at one coordinate are joined only where the freeway ENDS. Each
// chain end gets a layer, and a node is the exact (lon, lat, layer) triple:
// - an A1 chain → layer 1;
// - a ramp → layer 1 if any A1 chain is at the node, else 0 (ruling 8: a
//   street → ramp → freeway hop through one planar node would recreate the
//   overpass leak);
// - any other class → 0;
// - except at a limited-access END, where every chain → layer 1 and the two
//   sides are one node. An A1 chain ends at a node when no other A1 chain
//   there shares any of its route identities (`routeIdentities`, a set). An
//   unnamed A1 chain ([]) is a wildcard: it shares with every A1 chain, so it
//   neither ends nor is ended (ruling, Task 3).
//
// There is no distance join: node identity is the exact integer pair, in µdeg.
// Chains that do not route never reach topology. Pure and headless.

import type { Edge, NetRoad, Network, RouteKind } from "../network.ts";
import { haversineMeters } from "../network.ts";
import type { TigerClass } from "./classes.ts";
import {
  netRoadNaming,
  routeIdentities,
  routeKey,
  shownRoute,
  type Feature,
  type Route,
} from "./names.ts";

/**
 * A routable chain as topology and the router see it. `pts` are µdeg (NAD83),
 * start node → end node. `identities` is `routeIdentities` of the chain's
 * names (a set: every route it is filed under, or ["N:<name>"], or [] for an
 * unnamed chain). `ends` are the layers of its start and end nodes.
 * `road.identity` is the one identity the change penalty compares
 * (`roadIdentity`); absent for an unnamed chain.
 */
export interface TopoChain {
  tlid: number;
  cls: TigerClass;
  identities: string[];
  pts: [number, number][];
  ends: [0 | 1, 0 | 1];
  road: { name: string; alt?: string; lvl: RouteKind; state?: string; identity?: string };
}

/** One chain end at a node. */
export interface EndpointInput {
  cls: TigerClass;
  identities: string[];
}

function shares(a: string[], b: string[]): boolean {
  if (a.length === 0 || b.length === 0) return true; // unnamed: a wildcard
  for (const x of a) if (b.includes(x)) return true;
  return false;
}

/**
 * Whether a node is a limited-access end: some named A1 chain there shares no
 * identity with any other A1 chain there (an unnamed one shares with all).
 */
export function isLimitedAccessEnd(atNode: EndpointInput[]): boolean {
  for (let i = 0; i < atNode.length; i++) {
    const a = atNode[i]!;
    // An unnamed freeway never ends: its terminus cannot be told from a gap
    // in its names.
    if (a.cls !== "A1" || a.identities.length === 0) continue;
    let continues = false;
    for (let j = 0; j < atNode.length && !continues; j++)
      if (j !== i && atNode[j]!.cls === "A1" && shares(a.identities, atNode[j]!.identities))
        continues = true;
    if (!continues) return true;
  }
  return false;
}

/** The layer of each chain end at one node (all of them); 1 = the limited-access side. */
export function nodeLayers(atNode: EndpointInput[]): (0 | 1)[] {
  if (isLimitedAccessEnd(atNode)) return atNode.map(() => 1);
  const freeway = atNode.some((c) => c.cls === "A1");
  return atNode.map((c) => (c.cls === "A1" || (c.cls === "ramp" && freeway) ? 1 : 0));
}

/**
 * A routable chain's topology input from its filed names (a `TigerChain`'s
 * fields, read structurally). `state` is the full state name when the chain
 * lies in one state (the build supplies it).
 */
export function topoInput(
  c: {
    tlid: number;
    cls: TigerClass;
    primary: Feature | null;
    alts: Feature[];
    pts: [number, number][];
  },
  state?: string,
): Omit<TopoChain, "ends"> {
  const road: TopoChain["road"] = netRoadNaming(c.primary, c.alts, c.cls);
  if (state !== undefined) road.state = state;
  const identities = routeIdentities(c.primary, c.alts);
  const identity = roadIdentity(shownRoute(c.primary, c.alts), identities);
  if (identity !== undefined) road.identity = identity;
  return {
    tlid: c.tlid,
    cls: c.cls,
    identities,
    pts: c.pts,
    road,
  };
}

function key(p: [number, number]): string {
  return `${p[0]},${p[1]}`;
}

/**
 * Give every chain end its layer. A loop chain (start = end, a cul-de-sac
 * circle) is at its node twice; a named A1 loop's two ends share its
 * identities with each other, so a loop alone never makes an end. All chains at a node must be in `chains`
 * (a chain missing from the input can make a freeway look like it ends).
 */
export function layerChains(chains: Omit<TopoChain, "ends">[]): TopoChain[] {
  const atNode = new Map<string, number[]>(); // node key → chain end ids (2 * chain + end)
  chains.forEach((c, i) => {
    for (const end of [0, 1]) {
      const k = key(end === 0 ? c.pts[0]! : c.pts[c.pts.length - 1]!);
      const list = atNode.get(k);
      if (list) list.push(2 * i + end);
      else atNode.set(k, [2 * i + end]);
    }
  });
  const layer = new Uint8Array(2 * chains.length);
  for (const ids of atNode.values()) {
    const layers = nodeLayers(ids.map((id) => chains[id >> 1]!));
    ids.forEach((id, k) => (layer[id] = layers[k]!));
  }
  return chains.map((c, i) => ({
    ...c,
    ends: [layer[2 * i] as 0 | 1, layer[2 * i + 1] as 0 | 1],
  }));
}

/** Each network node's exact µdeg position and layer, aligned with the node index. */
export interface NodeKeys {
  lon: Int32Array;
  lat: Int32Array;
  layer: Uint8Array;
}

/**
 * The one identity a road's change penalty compares: the key of the route it
 * is shown as (`shownRoute`, `netRoadNaming`'s choice, so the penalty agrees
 * with what the itinerary names), else its first identity ("N:<name>"), else
 * none. A ferry filed under a route keeps that route's key (a State Hwy 148
 * ferry is S148: driving CT 148 onto its ferry is no change of road).
 */
export function roadIdentity(route: Route | null, identities: string[]): string | undefined {
  return route ? routeKey(route) : identities[0];
}

/**
 * The routable network over layered chains: one NetRoad per chain (points in
 * degrees) and one edge each way; nodes are the exact (lon, lat, layer)
 * triples of the chains' ends (a loop chain's two edges both start and end
 * at its one node). `chainOfRoad[r]` is road r's index in `chains`. A chain
 * read from a local tile carries its `cm`, which the road keeps (the router's
 * length for it).
 */
export function buildTigerNetwork(chains: (TopoChain & { cm?: number })[]): {
  net: Network;
  keys: NodeKeys;
  chainOfRoad: Int32Array;
} {
  const nodeOf = new Map<string, number>();
  const lon: number[] = [];
  const lat: number[] = [];
  const lay: number[] = [];
  const node = (p: [number, number], layer: 0 | 1): number => {
    const k = `${p[0]},${p[1]},${layer}`;
    let v = nodeOf.get(k);
    if (v === undefined) {
      v = lon.length;
      nodeOf.set(k, v);
      lon.push(p[0]);
      lat.push(p[1]);
      lay.push(layer);
    }
    return v;
  };
  const roads: NetRoad[] = [];
  const edges: Edge[] = [];
  const chainOfRoad = new Int32Array(chains.length);
  chains.forEach((c, i) => {
    const pts = c.pts.map((p): [number, number] => [p[0] / 1e6, p[1] / 1e6]);
    const r = roads.length;
    chainOfRoad[r] = i;
    const identity = c.road.identity;
    roads.push({
      pts,
      name: c.road.name,
      type: "",
      lvl: c.road.lvl,
      toll: false,
      expressway: false,
      ...(c.road.alt !== undefined ? { alt: c.road.alt } : {}),
      cls: c.cls,
      ...(c.cls === "ramp" ? { ramp: true as const } : {}),
      ...(c.road.state !== undefined ? { state: c.road.state } : {}),
      tlid: c.tlid,
      ...(identity !== undefined ? { identity } : {}),
      ...(c.cm !== undefined ? { cm: c.cm } : {}),
    });
    const a = node(c.pts[0]!, c.ends[0]);
    const b = node(c.pts[c.pts.length - 1]!, c.ends[1]);
    let meters = 0;
    for (let k = 1; k < pts.length; k++)
      meters += haversineMeters(pts[k - 1]![0], pts[k - 1]![1], pts[k]![0], pts[k]![1]);
    const last = pts.length - 1;
    edges.push({ from: a, to: b, meters, road: r, seg: [0, last] });
    edges.push({ from: b, to: a, meters, road: r, seg: [last, 0] });
  });

  const n = lon.length;
  const out = new Uint32Array(n + 1);
  for (const e of edges) out[e.from + 1]!++;
  for (let v = 0; v < n; v++) out[v + 1]! += out[v]!;
  const sorted = edges.slice();
  const fill = out.slice(0, n);
  for (const e of edges) sorted[fill[e.from]!++] = e;
  const nodes = new Float64Array(2 * n);
  for (let v = 0; v < n; v++) {
    nodes[2 * v] = lon[v]! / 1e6;
    nodes[2 * v + 1] = lat[v]! / 1e6;
  }
  return {
    net: {
      nodes,
      edges: sorted,
      out,
      roads,
      stats: {
        endpointPairs: 0,
        endpointJoins: 0,
        capRefusals: 0,
        maxClusterMeters: 0,
        crossings: 0,
        tJunctions: 0,
        connectors: 0,
        componentLinks: 0,
        danglingEnds: 0,
      },
    },
    keys: { lon: Int32Array.from(lon), lat: Int32Array.from(lat), layer: Uint8Array.from(lay) },
    chainOfRoad,
  };
}
