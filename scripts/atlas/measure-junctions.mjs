#!/usr/bin/env bun
// Measures Atlas's Natural Earth junction rule on the built-in map's roads
// (apps/atlas/us.json) at several join distances, so the 50 m figure is a
// measured choice (spec § "Connectivity on the Natural Earth editions").
//
//   bun scripts/atlas/measure-junctions.mjs [joinMeters …]   (default 25 50 100)
//
// Runs under bun: it imports apps/atlas/network.ts directly.

import { readFileSync } from "node:fs";
import { buildNetwork } from "../../apps/atlas/network.ts";

const here = new URL("../../apps/atlas/us.json", import.meta.url);
const data = JSON.parse(readFileSync(here, "utf8"));
const roads = data.roads.map((r) => ({
  pts: r.pts,
  name: r.name,
  type: r.type,
  lvl: r.lvl,
  toll: r.toll === 1,
  expressway: r.xw === 1,
  ...(r.alt ? { alt: r.alt } : {}),
}));

const distances = process.argv
  .slice(2)
  .map(Number)
  .filter((n) => n > 0);
const joins = distances.length ? distances : [25, 50, 100];

/** Connected components over the network's edges: count and largest node share. */
function components(net) {
  const n = net.nodes.length / 2;
  const parent = new Int32Array(n).map((_, i) => i);
  const find = (x) => {
    while (parent[x] !== x) x = parent[x] = parent[parent[x]];
    return x;
  };
  for (const e of net.edges) {
    const a = find(e.from);
    const b = find(e.to);
    if (a !== b) parent[a] = b;
  }
  const size = new Map();
  for (let v = 0; v < n; v++) size.set(find(v), (size.get(find(v)) ?? 0) + 1);
  let largest = 0;
  for (const s of size.values()) largest = Math.max(largest, s);
  // Share by road length too: a large component of short spurs reads better by km.
  const compMeters = new Map();
  let total = 0;
  for (const e of net.edges) {
    const r = find(e.from);
    compMeters.set(r, (compMeters.get(r) ?? 0) + e.meters / 2);
    total += e.meters / 2;
  }
  let largestMeters = 0;
  for (const m of compMeters.values()) largestMeters = Math.max(largestMeters, m);
  return { count: size.size, largestShare: largest / n, largestKmShare: largestMeters / total };
}

/** Nodes touched by exactly one road end and nothing else (dead ends). */
function deadEnds(net) {
  const n = net.nodes.length / 2;
  let dead = 0;
  for (let v = 0; v < n; v++) if (net.out[v + 1] - net.out[v] === 1) dead++;
  return dead;
}

// Warm the JIT once so the timed runs are comparable.
buildNetwork(roads, { joinMeters: 50 });

const rows = [];
for (const join of joins) {
  const times = [];
  let net;
  for (let k = 0; k < 5; k++) {
    const t0 = performance.now();
    net = buildNetwork(roads, { joinMeters: join });
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  const c = components(net);
  rows.push({
    join,
    nodes: net.nodes.length / 2,
    edges: net.edges.length / 2,
    pairs: net.stats.endpointPairs,
    joins: net.stats.endpointJoins,
    capRefusals: net.stats.capRefusals,
    maxCluster: net.stats.maxClusterMeters,
    tJunctions: net.stats.tJunctions,
    tRefusedLimited: net.stats.tRefusedLimited,
    deadEnds: deadEnds(net),
    comps: c.count,
    largest: c.largestShare,
    largestKm: c.largestKmShare,
    ms: times[2],
  });
}

console.log(`roads: ${roads.length}`);
console.log(
  "| join m | nodes | edges (undirected) | endpoint pairs ≤ join | endpoint joins | cap refusals | widest node m | T-junctions | refused onto limited-access | dead ends | components | largest (nodes) | largest (km) | build ms (median of 5) |",
);
console.log("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|");
for (const r of rows)
  console.log(
    `| ${r.join} | ${r.nodes} | ${r.edges} | ${r.pairs} | ${r.joins} | ${r.capRefusals} | ${r.maxCluster.toFixed(1)} | ${r.tJunctions} | ${r.tRefusedLimited} | ${r.deadEnds} | ${r.comps} | ${(r.largest * 100).toFixed(1)}% | ${(r.largestKm * 100).toFixed(1)}% | ${r.ms.toFixed(0)} |`,
  );
