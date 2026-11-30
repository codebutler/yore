// Build a draw-only highway edition from the verified Trip Planner 98 CD.
// bun scripts/atlas/build-trip-planner-edition.ts TPUSA6.iso output.iso [CT|WY]
import { spawnSync } from "node:child_process";
import {
  closeSync,
  createReadStream,
  mkdirSync,
  mkdtempSync,
  openSync,
  rmSync,
  writeSync,
  statSync,
  readFileSync,
  createWriteStream,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { STATE_ABBR, STATE_FIPS } from "../../apps/atlas/states.ts";
import { TILE_DEG } from "../../apps/atlas/tiger/format.ts";
import { sha256File } from "./tiger/archive.mjs";
import { BUCKET_DEG } from "./tiger/buckets.ts";
import type { TigerChain } from "./tiger/county.ts";
import { TigerDiscBuild, discMeta, gzip } from "./tiger/disc.ts";
import { writeIsoReplacing } from "./tiger/iso-out.mjs";
import { emptyStats } from "./mappoint/expedia.ts";

const [iso, output, scope = "all"] = process.argv.slice(2);
if (!iso || !output || !["all", "CT", "WY"].includes(scope))
  throw new Error("usage: build-trip-planner-edition.ts TPUSA6.iso output.iso [CT|WY]");
const digest = "c020c320f7e0a9f38b0ed1f12f4526e0a15ad0e0be4fbb2726a44f3bf84a9095";
if (sha256File(iso) !== digest) throw new Error("TPUSA6 ISO checksum mismatch");
const work = mkdtempSync(join(tmpdir(), "atlas-trip-planner-"));
const volumeLabel = "Atlas Trip 1997";
const fips = new Map(Object.entries(STATE_FIPS).map(([code, name]) => [STATE_ABBR[name], code]));
interface SourceRoad {
  line: [number, number][];
  start: string;
  finish: string;
  roadClass: number;
  length: number;
  factor: number;
  flags: number;
  category: number;
  names: string[];
  state: string | null;
}
try {
  const files = [
    "USARoute.NDX",
    "USARoute.DAT",
    "USAGeom.DAT",
    "USARoute.DCT",
    "USARoute.VLF",
    "USARoads.DAT",
  ];
  const extract = spawnSync(
    "xorriso",
    [
      "-osirrox",
      "on",
      "-indev",
      resolve(iso),
      ...files.flatMap((file) => ["-extract", "/data/" + file, join(work, file)]),
    ],
    { stdio: "inherit" },
  );
  if (extract.status !== 0) throw extract.error ?? new Error("could not extract TPUSA6 files");
  const routes = readFileSync(join(work, "USARoute.DAT"));
  const roadTable = readFileSync(join(work, "USARoads.DAT"));
  const metersPerUnit = routes.readUInt16LE(526) / routes.readUInt16LE(524);
  const categories = roadTable.readUInt32LE(520);
  const speedTable = roadTable.readUInt32LE(524);
  const categoryDefaults = Array.from({ length: categories }, (_, i) =>
    roadTable.readUInt8(speedTable + 2 * i),
  );
  const rows = join(work, "roads.ndjson");
  const fd = openSync(rows, "wx");
  try {
    const decoder = fileURLToPath(new URL("./mappoint/trip-planner.py", import.meta.url));
    const read = spawnSync("python3", ["-B", decoder, work, scope, "--details"], {
      stdio: ["ignore", fd, "inherit"],
    });
    if (read.status !== 0) throw read.error ?? new Error("route decode failed");
  } finally {
    closeSync(fd);
  }
  const build = new TigerDiscBuild({
    year: 1997,
    work,
    codes: "expedia",
    bucketDeg: BUCKET_DEG,
    tileDeg: TILE_DEG,
  });
  const states = new Set<string>();
  const batches = new Map<string, TigerChain[]>();
  let tlid = 0;
  let batch = 0;
  function flush(state: string, chains: TigerChain[]) {
    const stats = emptyStats();
    stats.chains = stats.roads = chains.length;
    for (const chain of chains) stats.byCfcc[chain.cfcc] = (stats.byCfcc[chain.cfcc] ?? 0) + 1;
    build.addAssembled(state, String(++batch), {
      chains,
      stats,
      landmarks: [],
      localities: [],
      counties: {},
    });
    batches.delete(state);
  }
  // TLIDs join the compressed street geometry to the original graph and cost fields.
  const sourceTable = join(work, "links.tsv");
  const links = openSync(sourceTable, "wx");
  try {
    for await (const record of createInterface({
      input: createReadStream(rows),
      crlfDelay: Infinity,
    })) {
      const road = JSON.parse(record) as SourceRoad;
      const { line, category } = road;
      const region = scope === "all" ? road.state : scope;
      const state = region && fips.get(region);
      if (!state) throw new Error("missing state for " + String(region));
      states.add(state);
      const pts = line.map(([x, y]): [number, number] => [
        Math.round(x * 1e6),
        Math.round(y * 1e6),
      ]);
      const names = road.names.map((name) => ({ name, dirp: "", dirs: "", type: "" }));
      const cfcc =
        category <= 2 ? "EXP-P" : category === 3 ? "EXP-S" : category === 4 ? "EXP-A" : "EXP";
      const chain: TigerChain = {
        tlid: ++tlid,
        pts,
        cfcc,
        cls: null,
        primary: names[0] ?? null,
        alts: names.slice(1),
        stateL: state,
        stateR: state,
        ranges: [],
        skippedRanges: 0,
        addressed: true,
      };
      writeSync(
        links,
        [tlid, road.start, road.finish, road.roadClass, road.length, road.factor, road.flags].join(
          "\t",
        ) + "\n",
      );
      const chains = batches.get(state) ?? [];
      chains.push(chain);
      batches.set(state, chains);
      if (chains.length >= 2000) flush(state, chains);
    }
  } finally {
    closeSync(links);
  }
  for (const [state, chains] of batches) flush(state, chains);
  if (!tlid) throw new Error("empty edition");
  build.endCounties();
  const disc = join(work, "disc");
  mkdirSync(disc);
  const coverage = [...states].sort();
  const streets = build.buildStreets(disc, coverage, console.log, true);
  const map = streets.pass.tlidOfChain;
  if (map?.size !== tlid) throw new Error("missing source links in the street file");
  // A national street directory can have more than 65,536 tiles.
  const packed = new Float64Array(tlid + 1);
  for (const [chain, source] of map) packed[source] = chain;
  async function* diskLinks() {
    yield "chain\tfrom\tto\tclass\tlength\tfactor\tflags\n";
    let chunk = "";
    for await (const row of createInterface({
      input: createReadStream(sourceTable),
      crlfDelay: Infinity,
    })) {
      const tab = row.indexOf("\t");
      const ordinal = Number(row.slice(0, tab));
      chunk += String(packed[ordinal]) + row.slice(tab) + "\n";
      if (chunk.length >= 65536) {
        yield chunk;
        chunk = "";
      }
    }
    if (chunk) yield chunk;
  }
  await pipeline(diskLinks(), createGzip(), createWriteStream(join(disc, "trip-links.tsv.gz")));
  const meta = discMeta({
    format: "street",
    year: 1997,
    volumeLabel,
    bbox: build.bbox,
    builtFrom: "Microsoft Expedia Trip Planner 98, August 1997 highway network",
    states: coverage,
    classes: streets.classes,
    codes: "expedia",
    routing: false,
  });
  writeFileSync(join(disc, "meta.json"), gzip(new TextEncoder().encode(JSON.stringify(meta))));
  mkdirSync(dirname(resolve(output)), { recursive: true });
  writeIsoReplacing({ volumeLabel, dir: disc, out: resolve(output) });
  writeFileSync(
    output + ".json",
    JSON.stringify(
      {
        sourceSha256: digest,
        metersPerUnit,
        categoryDefaults,
        sha256: sha256File(output),
        bytes: statSync(output).size,
        scope,
        states: coverage,
        roads: tlid,
        routing: false,
        parts: streets.parts,
      },
      null,
      2,
    ) + "\n",
  );
} finally {
  rmSync(work, { recursive: true, force: true });
}
