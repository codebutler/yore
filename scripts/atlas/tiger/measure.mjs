// scripts/atlas/tiger/measure.mjs
// Measures a TIGER disc's routing layout on whole states, to fix the local
// tile size (Task 9 of the TIGER plan). For each year it downloads every
// county of each state from the Census Bureau's archives (cached under
// $TMPDIR/atlas-tiger-measure), assembles them (boundary chains merged by
// TLID), layers the chains, and for each candidate tile size reports:
// - bytes of graph.bin, graph-geom.bin and local.bin, and of stand-ins for
//   the address shard, places.json.gz and find/highways.json.gz (their real
//   builders are Tasks 10 and 11; the stand-ins write the disc's record
//   shapes from what the counties hold, so their sizes are estimates);
// - mean compressed bytes of a 3×3 tile neighbourhood around a stop, and of
//   the window `stopWindow` actually reads (radius `WINDOW_RADIUS`, grown);
// - window reach: the share of stops whose window grew past the base radius,
//   the largest radius, and stops that never reached the graph;
// - the oracle (oracle.ts) over the whole state: near pairs within one tile,
//   far pairs more than --far-km apart; misses and approximate Shortest legs
//   printed verbatim;
// - a national estimate: state bytes × national road chains ÷ state road
//   chains, the national count from the 1992 build note (29.5 M) until
//   Task 18 measures each year, and graph.bin's decode time scaled the same.
//
//   bun scripts/atlas/tiger/measure.mjs --year 1992 --states 09
//     [--degs 0.025,0.05,0.1] [--pairs 150] [--far-km 30] [--stops 2000]
//     [--no-oracle] [--json out.json]
//
// Needs `curl` and `unzip`. Never uploads anything.

// @ts-nocheck — build-time script.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import {
  decodeGraph,
  encodeAddressShard,
  encodeGraph,
  findNode,
  tileOf,
  tileKey,
} from "../../../apps/atlas/tiger/format.ts";
import {
  MAX_WINDOW_RADIUS,
  moveSnap,
  reachesGraph,
  isRoute,
  ROUTE_BYTE_BUDGET,
  routeLeg,
  stopWindow,
  WINDOW_RADIUS,
  windowTiles,
} from "../../../apps/atlas/tiger/graph-router.ts";
import { route } from "../../../apps/atlas/router.ts";
import { layerChains, topoInput } from "../../../apps/atlas/tiger/topology.ts";
import { assembleCounty, mergeDuplicate } from "./county.ts";
import { fixtureByteBudget, midpoint, reportLines, rng, runOracle } from "./oracle.ts";
import { recordFileName } from "./reader.ts";
import { routingData } from "./routing-fixture.ts";

const QUICK = { objective: "quickest", avoidTolls: false, avoidFerries: false };
const SHORT = { ...QUICK, objective: "shortest" };
const NATIONAL_ROAD_CHAINS = 29.5e6; // 1992 build note; Task 18 measures each year
const GRAPH_CEILING = 400e6;
const DECODE_CEILING_MS = 10_000;

const STATES = {
  "09": { abbr: "ct", name: "Connecticut" },
  56: { abbr: "wy", name: "Wyoming" },
  44: { abbr: "ri", name: "Rhode Island" },
};

const ARCHIVES = {
  1992: {
    dir: (st) => `https://www2.census.gov/geo/tiger/TIGER1992/${st}/`,
    county: (st, c) => `https://www2.census.gov/geo/tiger/TIGER1992/${st}/${c}.zip`,
  },
  2000: {
    dir: (st) => `https://www2.census.gov/geo/tiger/tiger2k/${STATES[st].abbr}/`,
    county: (st, c) => `https://www2.census.gov/geo/tiger/tiger2k/${STATES[st].abbr}/tgr${c}.zip`,
  },
  2006: {
    dir: (st) => `https://www2.census.gov/geo/tiger/tiger2006se/${STATES[st].abbr.toUpperCase()}/`,
    county: (st, c) =>
      `https://www2.census.gov/geo/tiger/tiger2006se/${STATES[st].abbr.toUpperCase()}/TGR${c}.ZIP`,
  },
};

function args() {
  const a = process.argv.slice(2);
  const o = {
    years: [],
    states: [],
    degs: [0.025, 0.05, 0.1],
    pairs: 150,
    farKm: 30,
    stops: 2000,
    oracle: true,
    json: null,
  };
  const set = {
    "--year": (v) => o.years.push(...v.split(",").map(Number)),
    "--states": (v) => o.states.push(...v.split(",")),
    "--degs": (v) => (o.degs = v.split(",").map(Number)),
    "--pairs": (v) => (o.pairs = Number(v)),
    "--far-km": (v) => (o.farKm = Number(v)),
    "--stops": (v) => (o.stops = Number(v)),
    "--json": (v) => (o.json = v),
  };
  for (let i = 0; i < a.length; i++) {
    if (a[i] === "--no-oracle") o.oracle = false;
    else if (set[a[i]]) set[a[i]](a[++i]);
    else throw new Error(`unknown argument ${a[i]}`);
  }
  if (!o.years.length || !o.states.length) throw new Error("need --year and --states");
  for (const st of o.states) if (!STATES[st]) throw new Error(`no archive names for state ${st}`);
  return o;
}

const CACHE = join(process.env.TMPDIR || tmpdir(), "atlas-tiger-measure");
const CURL = ["-fsS", "--retry", "8", "--retry-delay", "3", "--max-time", "120"];

function fetchCached(url, file) {
  if (existsSync(file)) return file;
  mkdirSync(join(file, ".."), { recursive: true });
  execFileSync("curl", [...CURL, "-o", `${file}.part`, url]);
  execFileSync("mv", [`${file}.part`, file]);
  return file;
}

function countiesOf(year, st) {
  const html = execFileSync("curl", [...CURL, ARCHIVES[year].dir(st)], {
    maxBuffer: 1 << 24,
  }).toString();
  const codes = new Set();
  for (const m of html.matchAll(/(?:tgr)?(\d{5})\.zip/gi)) if (m[1].startsWith(st)) codes.add(m[1]);
  if (codes.size === 0) throw new Error(`${year} ${st}: no county archives listed`);
  return [...codes].sort();
}

/**
 * One member of a zip as latin-1 text, or undefined when the zip lacks it
 * (unzip's exit 11, "no matching files"). Any other failure (a corrupt or
 * truncated zip) throws.
 */
function member(zip, name) {
  const r = spawnSync("unzip", ["-p", "-C", zip, name], { maxBuffer: 1 << 30 });
  if (r.error) throw r.error;
  if (r.status === 11) return undefined;
  if (r.status !== 0) throw new Error(`unzip ${zip} ${name}: exit ${r.status}: ${r.stderr}`);
  return r.stdout.length ? r.stdout.toString("latin1") : undefined;
}

const TYPES = {
  1992: ["1", "2", "4", "5", "6", "7"],
  2000: ["1", "2", "4", "5", "6", "7", "C"],
  2006: ["1", "2", "4", "5", "6", "7", "C"],
};

/** Every county of a state, assembled and merged by TLID. */
function assembleState(year, st) {
  const dir = join(CACHE, String(year), st);
  const counties = countiesOf(year, st);
  let nam;
  if (year === 1992) {
    const z = fetchCached(
      `https://www2.census.gov/geo/tiger/TIGER1992/${st}/OtherFiles.zip`,
      join(dir, "OtherFiles.zip"),
    );
    nam = member(z, `TGR92S${st}.NAM`);
    if (nam === undefined) throw new Error(`1992 ${st}: no NAM file`);
  }
  const byTlid = new Map();
  const localities = [];
  const countyNames = {};
  const stats = {
    counties: counties.length,
    duplicates: 0,
    excludedSides: 0,
    skippedRanges: 0,
    unnamedCodes: {},
    undocumentedFlags: {},
  };
  for (const c of counties) {
    const zip = fetchCached(ARCHIVES[year].county(st, c), join(dir, `${c}.zip`));
    const files = {};
    for (const t of TYPES[year]) {
      const text = member(zip, recordFileName(t, year, st, c.slice(2)));
      if (text !== undefined) files[t] = text;
    }
    if (year === 1992) files.NAM = nam;
    const out = assembleCounty(files, year, st, c.slice(2));
    stats.excludedSides += out.stats.excludedSides;
    stats.skippedRanges += out.stats.skippedRanges;
    for (const [k, n] of Object.entries(out.stats.unnamedCodes))
      stats.unnamedCodes[`${c} ${k}`] = n;
    for (const [k, n] of Object.entries(out.stats.undocumentedFlags))
      stats.undocumentedFlags[k] = (stats.undocumentedFlags[k] ?? 0) + n;
    localities.push(...out.localities);
    Object.assign(countyNames, out.counties);
    for (const ch of out.chains) {
      const prior = byTlid.get(ch.tlid);
      if (prior) stats.duplicates++;
      byTlid.set(ch.tlid, prior ? mergeDuplicate(prior, ch) : ch);
    }
    process.stderr.write(`  ${year} ${c}: ${out.chains.length} road chains\n`);
  }
  const chains = [...byTlid.values()];
  stats.roadChains = chains.length;
  stats.routable = chains.filter((x) => x.cls !== null).length;
  return { chains, localities, countyNames, stats };
}

/** Stand-in address entries: each kept side under its primary name, lowercased. */
function addressStandIn(chains, deg) {
  const out = [];
  for (const c of chains) {
    if (c.cls === null || !c.primary) continue;
    const mid = c.pts[c.pts.length >> 1];
    const tile = tileOf(mid[0] / 1e6, mid[1] / 1e6, deg);
    for (const r of c.ranges)
      out.push({
        core: c.primary.name.toLowerCase(),
        dirp: c.primary.dirp,
        type: c.primary.type,
        dirs: c.primary.dirs,
        side: r.side,
        from: r.from,
        to: r.to,
        imputed: r.imputed,
        zip: r.zip,
        place: r.place,
        cousub: r.cousub,
        tlid: c.tlid,
        tile,
      });
  }
  return out;
}

/** Stand-in highway rows: one per graph road identity that is a route. */
function highwaysStandIn(fx) {
  const g = fx.graph;
  const rows = new Map();
  for (let e = 0; e < g.edgeA.length; e++) {
    const road = g.roads[g.edgeRoad[e]];
    if (!road.identity || road.identity.startsWith("N:")) continue;
    let r = rows.get(road.identity);
    if (!r) {
      r = {
        id: road.identity,
        label: road.name,
        detail: road.state ?? "",
        lon: 0,
        lat: 0,
        extent: [Infinity, Infinity, -Infinity, -Infinity],
      };
      rows.set(road.identity, r);
    }
    for (const [x, y] of fx.lines.get(e)) {
      r.extent[0] = Math.min(r.extent[0], x / 1e6);
      r.extent[1] = Math.min(r.extent[1], y / 1e6);
      r.extent[2] = Math.max(r.extent[2], x / 1e6);
      r.extent[3] = Math.max(r.extent[3], y / 1e6);
    }
  }
  for (const r of rows.values()) {
    r.lon = (r.extent[0] + r.extent[2]) / 2;
    r.lat = (r.extent[1] + r.extent[3]) / 2;
  }
  return [...rows.values()];
}

const gz = (s) => gzipSync(new TextEncoder().encode(s), { level: 9 }).length;
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

/** Median ms of decoding graph.bin (`decodeGraph`, a copy each time). */
function decodeMs(bin) {
  const times = [];
  for (let i = 0; i < 7; i++) {
    const buf = bin.slice().buffer;
    const t0 = performance.now();
    decodeGraph(buf);
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  return times[3];
}

/** The nodes of the exact network's piece holding snap `s`, and whether it holds a graph node. */
function component(fx, s) {
  const { net, keys } = fx.exact;
  const seen = new Uint8Array(net.nodes.length / 2);
  const e = net.edges[s.edge];
  const stack = [e.from, e.to];
  seen[e.from] = seen[e.to] = 1;
  let nodes = 0;
  let graph = false;
  while (stack.length) {
    const v = stack.pop();
    nodes++;
    if (!graph && findNode(fx.graph, keys.lon[v], keys.lat[v], keys.layer[v]) >= 0) graph = true;
    for (let i = net.out[v]; i < net.out[v + 1]; i++) {
      const w = net.edges[i].to;
      if (!seen[w]) {
        seen[w] = 1;
        stack.push(w);
      }
    }
  }
  return { nodes, graph };
}

async function reach(fx, stops, seed) {
  const rand = rng(seed);
  const all = [...fx.all].sort((a, b) => a.tlid - b.tlid);
  const radii = new Map();
  let unreached = 0;
  let max = 0;
  const islands = [];
  const cut = [];
  const bytes3 = [];
  const bytesW = [];
  const unreachedStops = [];
  let partner = null;
  for (let k = 0; k < stops; k++) {
    const [lon, lat] = midpoint(all[Math.floor(rand() * all.length)]);
    const [tx, ty] = tileOf(lon, lat, fx.deg);
    let b3 = 0;
    for (const [x, y] of windowTiles(tx, ty, 1)) b3 += fx.blockBytes.get(tileKey(x, y)) ?? 0;
    bytes3.push(b3);
    const w = await stopWindow(fx.graph, lon, lat, fx.load, fx.deg);
    radii.set(w.radius, (radii.get(w.radius) ?? 0) + 1);
    if (!w.snap || !reachesGraph(fx.graph, w.local, w.snap)) {
      unreached++;
      // The stop's whole piece of the state: an island, or a window too small?
      const c = w.snap ? component(fx, moveSnap(w.local.net, w.snap, fx.exact.net)) : null;
      if (c && c.graph) cut.push(c.nodes);
      else islands.push(c ? c.nodes : 0);
      unreachedStops.push({ w, cut: !!(c && c.graph) });
    } else {
      max = Math.max(max, w.radius);
      partner ??= w;
    }
    let bw = 0;
    for (const [x, y] of windowTiles(tx, ty, w.radius)) bw += fx.blockBytes.get(tileKey(x, y)) ?? 0;
    bytesW.push(bw);
  }
  // Every unreached stop routed to the first stop that reached the graph,
  // both objectives, against the exhaustive route.
  const legs = {
    exact: 0,
    approximate: 0,
    approximateExcess: [],
    unroutable: 0,
    budget: 0,
    misses: [],
  };
  for (const { w, cut: isCut } of unreachedStops) {
    if (!w.snap || !partner) continue;
    const xa = moveSnap(w.local.net, w.snap, fx.exact.net);
    const xb = moveSnap(partner.local.net, partner.snap, fx.exact.net);
    for (const o of [QUICK, SHORT]) {
      const exact = route(fx.exact.net, xa, xb, o);
      const leg = await routeLeg(fx.graph, w, partner, o, fx.load, fixtureByteBudget(fx), fx.deg);
      const tag = `${isCut ? "cut" : "island"} stop ${fx.exact.net.roads[fx.exact.net.edges[xa.edge].road].tlid} ${o.objective}`;
      if (!isRoute(leg)) {
        legs[leg.noRoute]++;
        if (exact && leg.noRoute === "unroutable")
          legs.misses.push(`${tag}: exact routes, router says unroutable`);
        if (exact && leg.noRoute === "budget")
          legs.misses.push(`${tag}: exact routes, none within budget`);
        continue;
      }
      if (!exact) {
        legs.misses.push(`${tag}: exact null, router routes`);
        continue;
      }
      const x = o.objective === "shortest" ? exact.meters : exact.seconds;
      const y = o.objective === "shortest" ? leg.path.meters : leg.path.seconds;
      if (leg.approximate) {
        legs.approximate++;
        legs.approximateExcess.push(`${o.objective} +${((100 * (y - x)) / x).toFixed(4)}%`);
        if (y < x - 1e-6 * x) legs.misses.push(`${tag}: approximate below exact`);
      } else if (Math.abs(y - x) <= 1e-6 * x) legs.exact++;
      else legs.misses.push(`${tag}: exact ${x}, router ${y}`);
    }
  }
  const grew = stops - (radii.get(WINDOW_RADIUS) ?? 0);
  return {
    unreachedLegs: legs,
    stops,
    radii: Object.fromEntries([...radii].sort((a, b) => a[0] - b[0])),
    grewShare: grew / stops,
    maxRadius: max,
    unreached,
    // Unreached stops whose piece of the state holds no graph node (node counts),
    unreachedIslands: islands.sort((a, b) => b - a),
    // and those whose piece does: a window of radius 8 was too small.
    unreachedCut: cut.sort((a, b) => b - a),
    mean3x3Bytes: Math.round(mean(bytes3)),
    meanWindowBytes: Math.round(mean(bytesW)),
  };
}

async function main() {
  const o = args();
  const env = {
    bun: process.versions.bun,
    cpus: `${cpus().length} × ${cpus()[0]?.model}`,
    platform: `${process.platform} ${process.arch}`,
    windowRadius: WINDOW_RADIUS,
    maxWindowRadius: MAX_WINDOW_RADIUS,
    byteBudget: ROUTE_BYTE_BUDGET,
  };
  console.log(`environment ${JSON.stringify(env)}`);
  const results = [];
  for (const year of o.years)
    for (const st of o.states) {
      const s = assembleState(year, st);
      const name = STATES[st].name;
      const layered = layerChains(
        s.chains.flatMap((x) =>
          x.cls === null
            ? []
            : [
                topoInput(
                  { ...x, cls: x.cls },
                  x.stateL === st && x.stateR === st ? name : undefined,
                ),
              ],
        ),
      );
      const zips = {};
      for (const c of s.chains) for (const r of c.ranges) if (r.zip) zips[r.zip] = st;
      const placesBytes = gz(
        JSON.stringify({ localities: s.localities, counties: s.countyNames, zips }),
      );
      const scale = NATIONAL_ROAD_CHAINS / s.stats.roadChains;
      console.log(
        `\n== ${year} ${name} (${st}): ${JSON.stringify(s.stats)}, national scale ×${scale.toFixed(1)}`,
      );
      for (const deg of o.degs) {
        const t0 = performance.now();
        const fx = await routingData(layered, deg);
        const graphBin = encodeGraph(fx.graph);
        const address = encodeAddressShard(addressStandIn(s.chains, deg), (b) =>
          gzipSync(b, { level: 9 }),
        ).length;
        const highways = gz(JSON.stringify(highwaysStandIn(fx)));
        const decode = decodeMs(graphBin);
        const r = await reach(fx, o.stops, 56);
        const row = {
          year,
          state: st,
          deg,
          tiles: fx.blockBytes.size,
          bytes: { ...fx.bytes, address, places: placesBytes, highways },
          graph: { nodes: fx.graph.nodeLon.length, edges: fx.graph.edgeA.length },
          decodeMs: decode,
          reach: r,
          national: {
            graph: Math.round(fx.bytes.graph * scale),
            geom: Math.round(fx.bytes.geom * scale),
            local: Math.round(fx.bytes.local * scale),
            address: Math.round(address * scale),
            decodeMs: Math.round(decode * scale),
          },
        };
        console.log(`-- tile ${deg}°: ${JSON.stringify(row)}`);
        if (row.national.graph > GRAPH_CEILING)
          console.log(`!! national graph.bin ${row.national.graph} > ${GRAPH_CEILING}`);
        if (row.national.decodeMs > DECODE_CEILING_MS)
          console.log(`!! national decode ${row.national.decodeMs} ms > ${DECODE_CEILING_MS}`);
        if (o.oracle) {
          const t = await runOracle(fx, {
            pairs: o.pairs,
            farMeters: o.farKm * 1000,
            approximateIsMiss: false,
          });
          row.oracle = {
            near: t.near,
            far: t.far,
            misses: t.misses.length,
            approximate: {
              quickest: t.approximate.quickest.length,
              shortest: t.approximate.shortest.length,
            },
            noRouteBudget: t.noRouteBudget.length,
            ties: t.ties.length,
            mixed: t.mixed.length,
            maxExcess: t.maxExcess,
            ellipse: {
              quickest: [Math.max(0, ...t.ellipse.quickest), mean(t.ellipse.quickest)],
              shortest: [Math.max(0, ...t.ellipse.shortest), mean(t.ellipse.shortest)],
            },
            overEllipse: {
              quickest: [Math.max(0, ...t.overEllipse.quickest), mean(t.overEllipse.quickest)],
              shortest: [Math.max(0, ...t.overEllipse.shortest), mean(t.overEllipse.shortest)],
            },
            meanWindowBytes: Math.round(mean(t.windowBytes)),
            unreached: t.unreached,
            radii: Object.fromEntries(t.radii),
            lines: reportLines(`${year} ${st} ${deg}°`, t),
          };
          for (const l of row.oracle.lines) console.log(l);
        }
        row.seconds = Math.round((performance.now() - t0) / 1000);
        results.push(row);
        if (o.json) writeFileSync(o.json, JSON.stringify({ env, results }, null, 1));
      }
    }
}

await main();
