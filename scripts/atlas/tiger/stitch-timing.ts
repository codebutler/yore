// scripts/atlas/tiger/stitch-timing.ts
// Times directions on a street-format disc against today's format (spec
// ruling 5: a route's lines are stitched from the street store; the DP 4 m
// line column is the fallback only if stitching misses today's timing).
// Both discs are opened as the route worker opens them (`openTigerSource`
// over Blobs off the ISO), one source each, and the same long trips are
// planned on both, alternating: each plan's total ms, and of it the ms spent
// gathering the route's edge lines (`src.line`, stitched on the street disc,
// graph-geom.bin slices on today's), and the wall time some local tile read
// was outstanding (`src.tiles.tile`, cache misses and hits alike).
//
//   bun scripts/atlas/tiger/stitch-timing.ts <street.iso> <pmtiles.iso> [--routes 40] [--seed 1]
//
// Trips run between the disc's towns more than 30 km apart. Exits 1 when the
// street disc's p95 total is over 1.1 × today's.

import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { haversineMeters } from "../../../apps/atlas/network.ts";
import { tigerMeta } from "../../../apps/atlas/editions.ts";
import type { TigerFiles } from "../../../apps/atlas/data-source.ts";
import type { JsonValue } from "../../../sdk/std/json-value.ts";
import type { PlanRequest } from "../../../apps/atlas/route-plan.ts";
import { DEFAULT_TRIP } from "../../../apps/atlas/trip.ts";
import {
  openTigerSource,
  planTiger,
  type TigerSource,
  type TigerTrace,
} from "../../../apps/atlas/tiger/plan.ts";
import { parseIso, type IsoNode } from "../../../sdk/system/files/internal/iso9660.ts";

/** A built disc's TIGER files as Blobs, either format (as data-source.ts's `tigerFilesAt`). */
export async function tigerFilesFromIso(iso: Uint8Array): Promise<TigerFiles> {
  const { root } = await parseIso(iso);
  const file = (path: string): Uint8Array => {
    let node: IsoNode = root;
    for (const part of path.split("/").filter(Boolean)) {
      const next = node.children?.find((c) => c.name === part);
      if (!next) throw new Error(`${path}: not on the disc`);
      node = next;
    }
    return iso.subarray(node.lba * 2048, node.lba * 2048 + node.size);
  };
  const blob = (path: string) => new Blob([file(path).slice()]);
  const t = tigerMeta(JSON.parse(gunzipSync(file("/meta.json")).toString()) as JsonValue);
  if (!t) throw new Error("the disc has no TIGER routing data");
  const address = Object.fromEntries(
    t.states.map((st) => [st, blob(t.address.replace("{ss}", st))]),
  );
  if (t.format === "street")
    return {
      format: "street",
      year: t.year,
      streets: blob(t.streets),
      graph: blob(t.graph),
      lines: blob(t.lines),
      places: blob(t.places),
      highways: blob(t.highways),
      address,
      classes: t.classes,
    };
  return {
    format: "pmtiles",
    year: t.year,
    graph: blob(t.graph),
    graphGeom: blob(t.graphGeom),
    local: blob(t.local),
    places: blob(t.places),
    highways: blob(t.highways),
    address,
  };
}

/** Deterministic PRNG (mulberry32), as the oracle's. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function parseTimingArgs(argv: readonly string[]): {
  street: string;
  pmtiles: string;
  routes: number;
  seed: number;
} {
  const pos: string[] = [];
  let routes = 40;
  let seed = 1;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const num = (): number => {
      const v = Number(argv[++i]);
      if (!Number.isInteger(v) || v <= 0) throw new Error(`${String(a)} needs a positive integer`);
      return v;
    };
    if (a === "--routes") routes = num();
    else if (a === "--seed") seed = num();
    else if (a?.startsWith("--")) throw new Error(`unknown option ${a}`);
    else if (a !== undefined) pos.push(a);
  }
  const [street, pmtiles] = pos;
  if (street === undefined || pmtiles === undefined || pos.length > 2)
    throw new Error("give a street disc and a pmtiles disc");
  return { street, pmtiles, routes, seed };
}

/** One plan's total ms and line-gathering ms, and its rows. */
async function timePlan(
  src: TigerSource,
  stops: { lon: number; lat: number }[],
): Promise<{
  total: number;
  lines: number;
  tiles: number;
  bytes: number;
  search: number;
  edges: number;
  failed: boolean;
}> {
  const line = src.line.bind(src);
  let lines = 0;
  let linesOpen = 0;
  let linesSince = 0;
  let edges = 0;
  // Tile reads overlap (a window asks for its ring at once): count the wall
  // time some read is outstanding, not the sum.
  let tiles = 0;
  let bytes = 0;
  let open = 0;
  let since = 0;
  const reader = src.tiles;
  const timed: TigerSource = {
    ...src,
    tiles: {
      bytes(tx, ty) {
        const t = performance.now();
        try {
          return reader.bytes(tx, ty);
        } finally {
          bytes += performance.now() - t;
        }
      },
      async tile(tx, ty) {
        if (open++ === 0) since = performance.now();
        try {
          return await reader.tile(tx, ty);
        } finally {
          if (--open === 0) tiles += performance.now() - since;
        }
      },
    },
    // Lines may be asked for together: count the wall time some line is
    // outstanding, as for tiles.
    async line(edge) {
      if (linesOpen++ === 0) linesSince = performance.now();
      try {
        return await line(edge);
      } finally {
        if (--linesOpen === 0) lines += performance.now() - linesSince;
        edges++;
      }
    },
  };
  const req: PlanRequest = {
    edition: `atlas-${String(src.year)}`,
    stops,
    options: { objective: "quickest", avoidTolls: false, avoidFerries: false },
    trip: DEFAULT_TRIP,
    roundTrip: false,
    departDate: 0,
  };
  const t0 = performance.now();
  const trace: TigerTrace = {
    windows: 0,
    tilesRead: 0,
    bytesRead: 0,
    searchMs: 0,
    settled: 0,
    legs: 0,
    approximate: 0,
    ellipseBytes: 0,
  };
  const r = await planTiger(timed, { states: [], cities: [] }, req, { trace });
  return {
    total: performance.now() - t0,
    lines,
    tiles,
    bytes,
    search: trace.searchMs,
    edges,
    failed: r.failedLeg !== undefined,
  };
}

const q = (xs: number[], f: number): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(f * s.length))] ?? NaN;
};

if (import.meta.main) {
  let args: ReturnType<typeof parseTimingArgs>;
  try {
    args = parseTimingArgs(process.argv.slice(2));
  } catch (err) {
    console.error((err as Error).message);
    console.error(
      "usage: bun scripts/atlas/tiger/stitch-timing.ts <street.iso> <pmtiles.iso> [--routes 40] [--seed 1]",
    );
    process.exit(2);
  }
  const street = await openTigerSource(
    await tigerFilesFromIso(new Uint8Array(readFileSync(args.street))),
  );
  const legacy = await openTigerSource(
    await tigerFilesFromIso(new Uint8Array(readFileSync(args.pmtiles))),
  );
  if (street.format !== "street" || legacy.format !== "pmtiles")
    throw new Error("the first disc must be street-format, the second pmtiles");
  const towns = street.places.localities;
  const rand = rng(args.seed);
  const trips: { lon: number; lat: number }[][] = [];
  for (let k = 0; trips.length < args.routes; k++) {
    if (k > 1_000_000) throw new Error("not enough towns 30 km apart");
    const a = towns[Math.floor(rand() * towns.length)];
    const b = towns[Math.floor(rand() * towns.length)];
    if (!a || !b || haversineMeters(a.lon, a.lat, b.lon, b.lat) <= 30_000) continue;
    trips.push([
      { lon: a.lon, lat: a.lat },
      { lon: b.lon, lat: b.lat },
    ]);
  }
  const fresh = () => ({
    total: [] as number[],
    lines: [] as number[],
    tiles: [] as number[],
    bytes: [] as number[],
    search: [] as number[],
    edges: 0,
    failed: 0,
  });
  const res = { street: fresh(), legacy: fresh() };
  for (const [i, stops] of trips.entries()) {
    // Alternate which disc goes first, so neither always meets a warm engine.
    const order = i % 2 === 0 ? (["legacy", "street"] as const) : (["street", "legacy"] as const);
    for (const which of order) {
      const r = await timePlan(which === "street" ? street : legacy, stops);
      const acc = res[which];
      acc.total.push(r.total);
      acc.lines.push(r.lines);
      acc.tiles.push(r.tiles);
      acc.bytes.push(r.bytes);
      acc.search.push(r.search);
      acc.edges += r.edges;
      if (r.failed) acc.failed++;
    }
  }
  const label = `${String(street.year)} ${String(trips.length)} trips over 30 km, seed ${String(args.seed)}`;
  for (const which of ["legacy", "street"] as const) {
    const a = res[which];
    console.log(
      `${which}: total p50 ${q(a.total, 0.5).toFixed(0)} ms p95 ${q(a.total, 0.95).toFixed(0)} ms; ` +
        `lines p50 ${q(a.lines, 0.5).toFixed(1)} ms p95 ${q(a.lines, 0.95).toFixed(1)} ms; ` +
        `tile reads p50 ${q(a.tiles, 0.5).toFixed(0)} ms p95 ${q(a.tiles, 0.95).toFixed(0)} ms; ` +
        `search (planTiger trace) p50 ${q(a.search, 0.5).toFixed(0)} ms p95 ${q(a.search, 0.95).toFixed(0)} ms; ` +
        `tile bytes() p50 ${q(a.bytes, 0.5).toFixed(1)} ms p95 ${q(a.bytes, 0.95).toFixed(1)} ms; ` +
        `after the search, less lines p50 ${q(
          a.total.map((t, i) => t - (a.search[i] ?? 0) - (a.lines[i] ?? 0)),
          0.5,
        ).toFixed(1)} ms ` +
        `(${String(a.edges)} edge lines, ${String(a.failed)} plans failed)  [${label}]`,
    );
  }
  const ratio = q(res.street.total, 0.95) / q(res.legacy.total, 0.95);
  console.log(`street p95 total / legacy p95 total = ${ratio.toFixed(3)} (bar 1.1)`);
  if (ratio > 1.1) {
    console.log(
      "FAIL: the street disc misses today's directions timing (see lines vs tile reads above)",
    );
    process.exit(1);
  }
  console.log("PASS");
}
