// scripts/atlas/tiger/survey-shp.ts
// A report-only survey of one TIGER/Line Shapefile year in a source mirror,
// run before a national build (the RT years' survey.ts is the same idea for
// the record years). For every county it counts, independently, each
// condition county-shp.ts's strict reader fails on or counts — a .prj other
// than TIGER_PRJ, a missing field, a road edge with no S code, an S code the
// class table does not know, a multipart or off-grid road edge, a TNID with
// two endpoints, FEATNAMES or ADDR rows naming no edge, a .cpg value — and
// then runs the real `assembleShpCounty`, as the build calls it, recording
// anything it still throws. A national build that would fail on one county
// after an hour is found here first.
//
//   bun scripts/atlas/tiger/survey-shp.ts --year <y> --mirror <root> \
//     --out <report.json> [--states all|09,44]
//
// Prints a summary and writes the full report (national tallies, per county,
// the five largest EDGES and FACES .dbf, every error). Exit 0 when no county
// throws, 1 when any does (the build would stop on it), 2 on bad arguments.
// Reads the mirror only; writes only the report.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MTFCC_ROADS } from "../../../apps/atlas/tiger/classes.ts";
import { encodingFromCpg, readDbf, type DbfTable } from "../shp/dbf.ts";
import { readShp } from "../shp/shp.ts";
import { memberBytes } from "./archive.mjs";
import {
  ADDR_FIELDS,
  assembleShpCounty,
  EDGES_FIELDS,
  FEATNAMES_FIELDS,
  readShpNames,
  TNID_FIELDS,
  type DbfInput,
  type ShpNames,
} from "./county-shp.ts";
import { manifestKey, mirrorKey, parseManifest } from "./sources.ts";
import { shpCountyListPath, shpStateCountyPath, shpStateFiles } from "./shp-paths.ts";
import { isShpYear, shpYear, TIGER_PRJ } from "./shp-years.ts";
import { ALL_STATES } from "./states.ts";

type Tally = Record<string, number>;

/** Every tally of one survey: national, and per county. */
export class SurveyTally {
  readonly national: Record<string, Tally> = {};
  readonly byCounty: Record<string, Record<string, Tally>> = {};
  bump(county: string, cond: string, key = "", n = 1): void {
    if (n === 0) return;
    const nat = (this.national[cond] ??= {});
    nat[key] = (nat[key] ?? 0) + n;
    const c = ((this.byCounty[county] ??= {})[cond] ??= {});
    c[key] = (c[key] ?? 0) + n;
  }
}

/** An error message with its numbers and file names folded, so errors of one kind count together. */
export function errorClass(message: string): string {
  return message
    .replace(/(?:tl|fe)_\d{4}_\d+/g, "<file>")
    .replace(/\d+/g, "N")
    .slice(0, 200);
}

const stem = (p: string): string => p.slice(p.lastIndexOf("/") + 1).replace(/\.zip$/i, "");

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const arg = (k: string): string | undefined => {
    const i = argv.indexOf(k);
    return i < 0 ? undefined : argv[i + 1];
  };
  const yearArg = Number(arg("--year"));
  const root = arg("--mirror");
  const out = arg("--out");
  const statesArg = arg("--states") ?? "all";
  if (!root || !out || !isShpYear(yearArg)) {
    console.error(
      "usage: bun scripts/atlas/tiger/survey-shp.ts --year <y> --mirror <root> --out <report.json> [--states all|09,44]",
    );
    process.exit(2);
  }
  const year = yearArg;
  const spec = shpYear(year);
  const manifest = parseManifest(readFileSync(join(root, manifestKey(year)), "utf8"), year);
  const paths = manifest.files.map((f) => f.path);
  const at = (p: string): string => join(root, mirrorKey(year, p));
  const states = statesArg === "all" ? [...ALL_STATES] : statesArg.split(",");

  const member = async (p: string, ext: string): Promise<Uint8Array | undefined> =>
    memberBytes(at(p), `${stem(p)}.${ext}`);
  const text = async (p: string, ext: string): Promise<string | null> => {
    const b = await member(p, ext);
    return b === undefined ? null : new TextDecoder().decode(b);
  };
  const input = async (p: string): Promise<DbfInput> => {
    const dbf = await member(p, "dbf");
    if (dbf === undefined) throw new Error(`${p}: no .dbf`);
    return { dbf, cpg: await text(p, "cpg") };
  };

  const t = new SurveyTally();
  const assembleErrors: { county: string; message: string }[] = [];
  const readErrors: { county: string; message: string }[] = [];
  const largest: { edges: [string, number][]; faces: [string, number][] } = {
    edges: [],
    faces: [],
  };
  const roadMtfcc: Tally = {};
  const unknownMtfcc: Tally = {};

  /** A layer's table, with its .cpg and a scan for UTF-8 pairs in a file that says Latin-1. */
  const table = async (
    c: string,
    p: string,
    layer: string,
  ): Promise<{ in: DbfInput; table: DbfTable }> => {
    const i = await input(p);
    t.bump(c, "cpg", `${layer}:${i.cpg === null ? "(none)" : JSON.stringify(i.cpg.trim())}`);
    if (i.cpg === null) {
      let pairs = 0;
      for (let k = 0; k + 1 < i.dbf.length; k++) {
        const b = i.dbf[k] ?? 0;
        if (b >= 0xc2 && b <= 0xf4 && ((i.dbf[k + 1] ?? 0) & 0xc0) === 0x80) pairs++;
      }
      t.bump(c, "latin1-file-with-utf8-pairs", layer, pairs);
    }
    return { in: i, table: readDbf(i.dbf, { encoding: encodingFromCpg(i.cpg, p), what: p }) };
  };
  const fieldSet = (tb: DbfTable): Set<string> => new Set(tb.fields.map((f) => f.name));
  const need = (c: string, tb: DbfTable, layer: string, names: readonly string[]): void => {
    const have = fieldSet(tb);
    for (const n of names) if (!have.has(n)) t.bump(c, "missing-field", `${layer}:${n}`);
  };

  const national = shpCountyListPath(spec, paths);
  const nationalCounty = national === null ? null : await input(national);
  let done = 0;
  for (const st of states) {
    let files;
    let names: ShpNames | null = null;
    let place: DbfInput;
    let county: DbfInput;
    try {
      files = shpStateFiles(spec, st, paths);
      place = await input(files.state.place);
      const countyPath = shpStateCountyPath(spec, st, national, files.state);
      county =
        countyPath === national && nationalCounty !== null
          ? nationalCounty
          : await input(countyPath);
      if (files.state.cousub !== null)
        names = readShpNames(spec, st, { place, cousub: await input(files.state.cousub), county });
    } catch (e) {
      readErrors.push({ county: st, message: `state files: ${(e as Error).message}` });
      continue;
    }
    for (const [c, l] of files.counties) {
      try {
        const n =
          names ??
          readShpNames(spec, st, {
            place,
            county,
            cousub: await input(l.cousub ?? "(no county cousub file)"),
          });
        if (n.counties[c.slice(2)] === undefined) t.bump(c, "county-not-in-county-layer");
        const prj = (await text(l.edges, "prj")) ?? "(no .prj)";
        if (prj !== TIGER_PRJ) t.bump(c, "prj-not-TIGER_PRJ", prj.slice(0, 120));
        const e = await table(c, l.edges, "edges");
        largest.edges.push([c, e.in.dbf.length]);
        need(c, e.table, "edges", [...EDGES_FIELDS, ...(spec.tnid ? TNID_FIELDS : [])]);
        const shpBytes = await member(l.edges, "shp");
        if (shpBytes === undefined) throw new Error(`${l.edges}: no .shp`);
        let shapes: { parts: readonly Float64Array[] }[] = [];
        try {
          const shp = readShp(shpBytes, { accept: [3], what: `${stem(l.edges)}.shp` });
          shapes = [...shp.records];
          if (shp.records.length !== e.table.count) t.bump(c, "shp-dbf-count-mismatch");
        } catch (err) {
          t.bump(c, "shp-read-error", errorClass((err as Error).message));
        }
        const tlids = new Set<number>();
        const tlidRoad = new Map<number, boolean>();
        for (let i = 0; i < e.table.count; i++) {
          const row = e.table.row(i);
          const tlid = Number(row.TLID);
          if (tlids.has(tlid)) t.bump(c, "edges-dup-tlid");
          tlids.add(tlid);
          tlidRoad.set(tlid, row.ROADFLG === "Y");
        }
        const primary = new Map<number, string>();
        if (l.featnames !== null) {
          const f = await table(c, l.featnames, "featnames");
          need(c, f.table, "featnames", FEATNAMES_FIELDS);
          const pCount = new Map<number, number>();
          for (let i = 0; i < f.table.count; i++) {
            const row = f.table.row(i);
            const tlid = Number(row.TLID);
            if (!tlids.has(tlid)) t.bump(c, "featnames-tlid-not-in-edges");
            const flag = String(row.PAFLAG);
            if (flag !== "P" && flag !== "A") t.bump(c, "featnames-paflag", JSON.stringify(flag));
            if (flag === "P") {
              pCount.set(tlid, (pCount.get(tlid) ?? 0) + 1);
              if (pCount.get(tlid) === 2) t.bump(c, "featnames-second-P");
              primary.set(tlid, String(row.MTFCC));
            }
          }
        } else t.bump(c, "no-featnames-file");
        if (l.addr !== null) {
          const a = await table(c, l.addr, "addr");
          need(c, a.table, "addr", ADDR_FIELDS);
          for (let i = 0; i < a.table.count; i++) {
            const row = a.table.row(i);
            const tlid = Number(row.TLID);
            if (!tlids.has(tlid)) t.bump(c, "addr-tlid-not-in-edges");
            else if (tlidRoad.get(tlid) !== true) t.bump(c, "addr-on-roadflg-not-Y");
            const side = String(row.SIDE);
            if (side !== "L" && side !== "R") t.bump(c, "addr-side", JSON.stringify(side));
            for (const k of ["FROMTYP", "TOTYP"]) {
              const v = row[k];
              if (v !== "" && v !== "I") t.bump(c, "addr-type", `${k}=${JSON.stringify(v)}`);
            }
          }
        } else t.bump(c, "no-addr-file");
        const fa = await table(c, l.faces, "faces");
        largest.faces.push([c, fa.in.dbf.length]);
        const ff = spec.fields.faces;
        need(c, fa.table, "faces", [ff.tfid, ff.state, ff.county, ff.place, ff.cousub]);
        const tnidAt = new Map<number, string>();
        const atTnid = new Map<string, number>();
        for (let i = 0; i < e.table.count; i++) {
          const row = e.table.row(i);
          const mtfcc = String(row.MTFCC);
          if (row.ROADFLG !== "Y") {
            if (mtfcc.startsWith("S")) t.bump(c, "s-code-roadflg-not-Y", mtfcc);
            continue;
          }
          const p = primary.get(Number(row.TLID));
          const code = mtfcc.startsWith("S1") ? mtfcc : p?.startsWith("S1") ? p : null;
          if (code === null) {
            t.bump(c, "road-without-s-code", `${mtfcc}/${p ?? "(no P)"}`);
            continue;
          }
          roadMtfcc[code] = (roadMtfcc[code] ?? 0) + 1;
          if (!Object.hasOwn(MTFCC_ROADS, code)) {
            t.bump(c, "unknown-mtfcc", code);
            unknownMtfcc[code] = (unknownMtfcc[code] ?? 0) + 1;
            continue;
          }
          const shape = shapes[i];
          if (shape === undefined) continue;
          if (shape.parts.length !== 1) t.bump(c, "road-parts", String(shape.parts.length));
          const part = shape.parts[0];
          if (part === undefined || part.length < 4) {
            t.bump(c, "road-under-2-points");
            continue;
          }
          let off = 0;
          for (const v of part) if (Math.abs(v * 1e6 - Math.round(v * 1e6)) > 1e-6) off++;
          if (off) t.bump(c, "road-off-grid-edges");
          if (!spec.tnid) continue;
          const end = (k: number): string =>
            `${String(Math.round((part[k] ?? 0) * 1e6))},${String(Math.round((part[k + 1] ?? 0) * 1e6))}`;
          for (const [tnid, pt] of [
            [Number(row.TNIDF), end(0)],
            [Number(row.TNIDT), end(part.length - 2)],
          ] as const) {
            const had = tnidAt.get(tnid);
            if (had === undefined) tnidAt.set(tnid, pt);
            else if (had !== pt) t.bump(c, "tnid-coordinate");
            const by = atTnid.get(pt);
            if (by === undefined) atTnid.set(pt, tnid);
            else if (by !== tnid) t.bump(c, "tnid-coordinate");
          }
        }
        // The real reader, as the build calls it.
        try {
          const a = assembleShpCounty(
            {
              edges: { ...e.in, shp: shpBytes, prj },
              faces: fa.in,
              featnames: l.featnames === null ? null : await input(l.featnames),
              addr: l.addr === null ? null : await input(l.addr),
            },
            spec,
            st,
            c.slice(2),
            n,
            { unknownCfcc: {} },
          );
          for (const [k, v] of Object.entries(a.stats.quirks)) t.bump(c, `quirk:${k}`, "", v);
          t.bump(c, "skippedRanges", "", a.stats.skippedRanges);
        } catch (err) {
          assembleErrors.push({ county: c, message: (err as Error).message.slice(0, 400) });
          t.bump(c, "assemble-throws", errorClass((err as Error).message));
        }
      } catch (err) {
        readErrors.push({ county: c, message: (err as Error).message.slice(0, 400) });
        t.bump(c, "read-throws", errorClass((err as Error).message));
      }
      done++;
      if (done % 100 === 0) console.log(`[survey ${String(year)}] ${String(done)} counties`);
    }
  }
  largest.edges.sort((a, b) => b[1] - a[1]);
  largest.faces.sort((a, b) => b[1] - a[1]);
  const summary = {
    year,
    counties: done,
    national: t.national,
    roadMtfcc,
    unknownMtfcc,
    assembleErrors: assembleErrors.length,
    readErrors: readErrors.length,
    largest: { edges: largest.edges.slice(0, 5), faces: largest.faces.slice(0, 5) },
  };
  writeFileSync(
    out,
    JSON.stringify({ ...summary, assembleErrors, readErrors, byCounty: t.byCounty }, null, 1) +
      "\n",
  );
  console.log(JSON.stringify(summary, null, 1));
  for (const e of [...readErrors, ...assembleErrors].slice(0, 20))
    console.error(`  ${e.county}: ${e.message}`);
  process.exit(assembleErrors.length || readErrors.length ? 1 : 0);
}

if (import.meta.main) await main();
