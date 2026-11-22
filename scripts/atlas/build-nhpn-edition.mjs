// scripts/atlas/build-nhpn-edition.mjs
// Builds an NHPN gap-year edition disc (atlas-1995, -1997, -1998, -2004):
// the FHWA National Highway Planning Network of a year no TIGER/Line copy
// survives for, in the compact street format every TIGER edition uses
// (docs/superpowers/specs/2026-11-18-atlas-compact-disc-design.md). Major
// roads only; no addresses, no towns (Find on it searches the built-in
// places).
//
//   bun scripts/atlas/build-nhpn-edition.mjs --year 1995|1997|1998|2004 \
//     [--states all|09,56] [--out data/atlas/_dist/atlas-1995.iso] \
//     [--mirror <root>] [--work <dir>] [--keep-work]
//
// The year's member is read from the NHPN mirror (<root>/nhpn/<year>/,
// default ~/Library/Caches/pc/tiger-sources), fetched there first by its
// pinned HTTP range and checked against its pinned sha256 (nhpn/sources.ts).
//
// Routing comes from the committed measurement (nhpn/measurements.json,
// written by nhpn/measure-years.mjs, which needs the TIGER mirror CI does
// not have): a year that passed is layered with every shared node a junction
// (NHPN has no ramps; street-pass.ts `junctions: "noded"`) and its meta says
// `routing: 1`; a year that failed is drawn only. The measurement's member
// sha256 must be the source's, so a verdict is never read for other bytes.
//
// Beside the ISO, `<out>.json` records the source, size, sha256, parts, the
// class counts, what was left out and the measurement. Tools on PATH:
// `curl`, `unzip`, `xorriso`. Never uploads anything.

import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { VOLUME_LABEL } from "../build-atlas-data-iso.mjs";
import { TILE_DEG } from "../../apps/atlas/tiger/format.ts";
import { BUCKET_DEG } from "./tiger/buckets.ts";
import { TigerDiscBuild, cdVerdict, discMeta, gzip, peakRssMb } from "./tiger/disc.ts";
import { writeIsoReplacing } from "./tiger/iso-out.mjs";
import { sha256File } from "./tiger/archive.mjs";
import { assembleNhpn } from "./nhpn/assemble.ts";
import { ensureMember, readMemberFiles } from "./nhpn/load.mjs";
import { readNhpnLinks } from "./nhpn/read.ts";
import { isNhpnYear, nhpnSource } from "./nhpn/sources.ts";

/** @param {string} msg */
const log = (msg) => {
  console.log(msg);
};
/** @param {number} n */
const mb = (n) =>
  n < 1048576 ? `${String(Math.round(n / 1024))} KB` : `${String(Math.round(n / 1048576))} MB`;

/** @param {string[]} argv */
function parseArgs(argv) {
  /** @param {string} k */
  const val = (k) => {
    const i = argv.indexOf(k);
    if (i < 0) return undefined;
    const v = argv[i + 1];
    if (v === undefined || v.startsWith("--")) throw new Error(`${k} needs a value`);
    return v;
  };
  const known = new Set(["--year", "--states", "--out", "--mirror", "--work", "--keep-work"]);
  for (const a of argv)
    if (a.startsWith("--") && !known.has(a)) throw new Error(`unknown option ${a}`);
  const year = Number(val("--year"));
  if (!isNhpnYear(year)) throw new Error(`--year must be 1995, 1997, 1998 or 2004`);
  const statesArg = val("--states") ?? "all";
  const states = statesArg === "all" ? null : new Set(statesArg.split(","));
  if (states)
    for (const s of states)
      if (!/^\d\d$/.test(s)) throw new Error(`--states: ${s} is not a FIPS code`);
  /** @param {string} p */
  const home = (p) => (p.startsWith("~/") ? join(homedir(), p.slice(2)) : p);
  return {
    year,
    states,
    statesArg,
    out: resolve(val("--out") ?? `data/atlas/_dist/atlas-${String(year)}.iso`),
    mirror: home(val("--mirror") ?? join(homedir(), "Library", "Caches", "pc", "tiger-sources")),
    work: val("--work"),
    keepWork: argv.includes("--keep-work"),
  };
}

const xorrisoVersion = () => {
  const r = spawnSync("xorriso", ["-version"], { encoding: "utf8" });
  return /xorriso (\S+)/.exec(`${r.stdout}${r.stderr}`)?.[1] ?? "missing";
};

async function main() {
  const o = parseArgs(process.argv.slice(2));
  const s = nhpnSource(o.year);
  const measured =
    /** @type {Record<string, {sha256: string, routable: boolean, reasons: string[]}>} */ (
      JSON.parse(readFileSync(new URL("./nhpn/measurements.json", import.meta.url), "utf8"))
    )[String(o.year)];
  if (!measured)
    throw new Error(`nhpn ${String(o.year)}: not measured (run nhpn/measure-years.mjs)`);
  if (measured.sha256 !== s.sha256)
    throw new Error(
      `nhpn ${String(o.year)}: the measurement is of other bytes (${measured.sha256})`,
    );
  const routable = measured.routable;
  log(
    `[nhpn ${String(o.year)}] ${s.version}; ${routable ? "routes (measured)" : `draws only: ${measured.reasons.join("; ")}`}`,
  );

  const zip = await ensureMember(o.mirror, s, log);
  const links = readNhpnLinks(await readMemberFiles(zip, s), s.layout, `NHPN ${String(o.year)}`);
  const asm = assembleNhpn(links, o.states);
  if (!asm.units.size) throw new Error(`nhpn ${String(o.year)}: no links in states ${o.statesArg}`);
  log(
    `[nhpn ${String(o.year)}] ${String(links.length)} links; ${String(asm.leftOut.notOpen)} not open to traffic; outside the states: ${JSON.stringify(asm.leftOut.byState)}`,
  );

  const work = o.work
    ? resolve(o.work)
    : mkdtempSync(join(tmpdir(), `atlas-nhpn-${String(o.year)}-`));
  mkdirSync(work, { recursive: true });
  const build = new TigerDiscBuild({
    year: o.year,
    work,
    junctions: routable ? "noded" : "layered",
    bucketDeg: BUCKET_DEG,
    tileDeg: TILE_DEG,
  });
  const states = [...asm.units.keys()];
  for (const [st, unit] of asm.units) build.addAssembled(st, "000", unit);
  build.endCounties();

  const disc = join(work, "disc");
  rmSync(disc, { recursive: true, force: true });
  mkdirSync(disc, { recursive: true });
  const r = build.buildStreets(disc, states, log);
  const volumeLabel = `${VOLUME_LABEL} ${String(o.year)}`;
  const meta = discMeta({
    format: "street",
    year: o.year,
    volumeLabel,
    bbox: build.bbox,
    builtFrom: `FHWA ${s.version} (NTAD ${String(s.ntad)}), states ${o.statesArg}; every shared node a junction`,
    states,
    classes: r.classes,
    routing: routable,
  });
  writeFileSync(join(disc, "meta.json"), gzip(new TextEncoder().encode(JSON.stringify(meta))));

  mkdirSync(dirname(o.out), { recursive: true });
  rmSync(`${o.out}.json`, { force: true });
  writeIsoReplacing({ volumeLabel, dir: disc, out: o.out });
  const bytes = statSync(o.out).size;
  const sha256 = sha256File(o.out);
  const record = {
    year: o.year,
    source: {
      kind: "nhpn",
      version: s.version,
      ntad: s.ntad,
      url: s.url,
      member: s.member.name,
      sha256: s.sha256,
    },
    states: o.statesArg,
    routing: routable,
    junctions: routable ? "noded" : "layered",
    bytes,
    sha256,
    parts: r.parts,
    counts: {
      links: links.length,
      chains: r.pass.chains,
      graphNodes: r.graph.nodes,
      graphEdges: r.graph.edges,
      streetTiles: r.pass.tiles,
      highways: r.highways,
      leftOut: asm.leftOut,
      classes: asm.classes,
    },
    measurement: measured,
    peakRssMb: peakRssMb(),
    tools: { xorriso: xorrisoVersion() },
  };
  writeFileSync(`${o.out}.json`, JSON.stringify(record, null, 2) + "\n");
  log(
    `[nhpn ${String(o.year)}] WROTE ${o.out} ${mb(bytes)} sha256 ${sha256}; streets.bin ${mb(r.parts.streets)}, graph.bin ${mb(r.parts.graph)}, lines.bin ${mb(r.parts.lines)}`,
  );
  const cd = cdVerdict(bytes, false);
  if (!cd.ok) {
    console.error(cd.line ?? "over a CD");
    rmSync(o.out, { force: true });
    process.exit(1);
  }
  if (o.keepWork) log(`kept ${work}`);
  else rmSync(work, { recursive: true, force: true });
}

if (import.meta.main) {
  try {
    await main();
  } catch (e) {
    console.error(e);
    process.exit(1);
  }
}
