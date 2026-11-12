#!/usr/bin/env bun
// Measures Atlas's Natural Earth junction rule (spec § "Connectivity on the
// Natural Earth editions") on the routing roads (apps/atlas/us-routing.json):
// how connected the network is at each bridging distance, and which pieces
// stay off the main network, so the bridging distance is a measured choice.
//
//   bun scripts/atlas/measure-junctions.mjs [--join 50] [--bridges 0,1000,2000,5000] [--link 10000] [--pick <m>] [--file <routing.json>]
//
// --file measures another routing file of the same shape — the Detailed
// disc's /roads/routing.json (gunzipped) — instead of us-routing.json.
//
// Each bridging distance is measured without and with island links
// (`linkMeters`: pieces off the largest linked to it within --link m).
//
// Runs under bun: it imports apps/atlas/network.ts directly. Prints a table,
// then the ten largest pieces left off the main network at the picked (else
// the smallest reaching 98% of km) bridging distance.

import { readFileSync } from "node:fs";
import { buildNetwork } from "../../apps/atlas/network.ts";

const TARGET_KM_SHARE = 0.98;
const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};
const join = Number(arg("--join", "50"));
const bridges = arg("--bridges", "0,1000,2000,5000").split(",").map(Number);
const linkM = Number(arg("--link", "10000"));
const pick = args.includes("--pick") ? Number(arg("--pick")) : null;

const file = arg("--file", null) ?? new URL("../../apps/atlas/us-routing.json", import.meta.url);
const data = JSON.parse(readFileSync(file, "utf8"));
const roads = data.roads.map((r) => ({
  pts: r.pts,
  name: r.name,
  type: r.type,
  lvl: r.lvl,
  toll: r.toll === 1,
  expressway: r.xw === 1,
  ...(r.alt ? { alt: r.alt } : {}),
}));

/** Components over all edges; km counts road edges only (connectors are not road). */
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
  const comps = new Map();
  let total = 0;
  for (let v = 0; v < n; v++) {
    const r = find(v);
    const c = comps.get(r) ?? { nodes: 0, meters: 0, roads: new Map(), lon: 0, lat: 0 };
    c.nodes++;
    c.lon += net.nodes[2 * v];
    c.lat += net.nodes[2 * v + 1];
    comps.set(r, c);
  }
  for (const e of net.edges) {
    if (e.connector) continue;
    const c = comps.get(find(e.from));
    c.meters += e.meters / 2;
    c.roads.set(e.road, (c.roads.get(e.road) ?? 0) + e.meters / 2);
    total += e.meters / 2;
  }
  const list = [...comps.values()].sort((a, b) => b.meters - a.meters);
  return { list, total, nodes: n };
}

function timed(opts) {
  const times = [];
  let net;
  for (let k = 0; k < 5; k++) {
    const t0 = performance.now();
    net = buildNetwork(roads, opts);
    times.push(performance.now() - t0);
  }
  return { net, ms: times.toSorted((a, b) => a - b)[2] };
}

const t0 = performance.now();
buildNetwork(roads, { joinMeters: join, bridgeMeters: 0 });
const coldMs = performance.now() - t0;

const rows = [];
for (const bridgeMeters of bridges)
  for (const linkMeters of [0, linkM]) {
    const { net, ms } = timed({ joinMeters: join, bridgeMeters, linkMeters });
    const c = components(net);
    rows.push({ bridgeMeters, linkMeters, net, c, ms });
  }

const verts = roads.reduce((n, r) => n + r.pts.length, 0);
console.log(
  `${String(file).split("/").pop()}: ${roads.length} roads, ${verts} vertices; join ${join} m; cold first build ${coldMs.toFixed(0)} ms`,
);
console.log(
  "| bridge m | link m | nodes | edges (undirected) | crossings | endpoint joins | widest node m | T-junctions | connectors | island links | dangling ends | components | largest (nodes) | largest (km) | build ms (median of 5) |",
);
console.log("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|");
for (const { bridgeMeters, linkMeters, net, c, ms } of rows) {
  const s = net.stats;
  const big = c.list[0];
  console.log(
    `| ${bridgeMeters} | ${linkMeters} | ${c.nodes} | ${net.edges.length / 2} | ${s.crossings} | ${s.endpointJoins} | ${s.maxClusterMeters.toFixed(1)} | ${s.tJunctions} | ${s.connectors} | ${s.componentLinks} | ${s.danglingEnds} | ${c.list.length} | ${((big.nodes / c.nodes) * 100).toFixed(1)}% | ${((big.meters / c.total) * 100).toFixed(2)}% | ${ms.toFixed(0)} |`,
  );
}

const chosen =
  rows.find((r) => r.bridgeMeters === pick && r.linkMeters === 0) ??
  rows.find((r) => r.linkMeters === 0 && r.c.list[0].meters / r.c.total >= TARGET_KM_SHARE) ??
  rows[rows.length - 1];
console.log(`\nLargest pieces off the main network at bridge ${chosen.bridgeMeters} m, no links:`);
console.log("| # | longest road (type) | km | nodes | centre lon, lat |");
console.log("|---|---|---|---|---|");
chosen.c.list.slice(1, 11).forEach((c, i) => {
  const [road] = [...c.roads.entries()].sort((a, b) => b[1] - a[1])[0] ?? [-1];
  const r = roads[road];
  const label = r ? `${r.name || "(unnamed)"} (${r.type})` : "-";
  console.log(
    `| ${i + 1} | ${label} | ${(c.meters / 1000).toFixed(1)} | ${c.nodes} | ${(c.lon / c.nodes).toFixed(3)}, ${(c.lat / c.nodes).toFixed(3)} |`,
  );
});
