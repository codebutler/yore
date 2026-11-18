// National survey of a TIGER/Line release in a source mirror: reads every
// county's record files with the strict reader and lists EVERY failure at
// once, where a build stops at the first. Read-only: the mirror, its
// manifest and its archives are never written.
//
//   bun scripts/atlas/tiger/survey.ts --year 1999 --mirror <root> --out <file.json>
//       [--states 01,02|all] [--pool 4]
//
// For each county archive: its bytes against the manifest, every record
// file the build reads (missing required files fail), every line of each
// file with the reader the build uses (`readRecords`, one line at a time
// once a file has failed, so every bad line is listed; only a line's FIRST
// failing field is), then the county assembled from the lines that read
// (`assembleCounty`) for cross-file failures and the accepted quirks. Writes
// every failure (NDJSON beside --out) and a summary by class (--out).
// Failures are classified, never ruled on: the strict reader is unchanged.
//
// Then the cross-county pass: a TLID filed by two counties (a chain on
// their boundary) is merged by the build (county.ts `mergeDuplicate`), which
// throws where the copies disagree in a way it does not resolve. The survey
// compares every pair of copies field by field (cfcc, pts, ranges per side,
// primary name, side states) and lists every disagreement, each marked as
// the build's: "fails" (unresolved), "resolved" (the T18 rules) or "not
// compared" (the build files only routable chains, so it never sees a pair
// unless both copies route). Copies are spooled to --out's .spool directory
// by TLID shard (every TLID, and the full chain for those whose RT1 sides
// are not both this county), then compared shard by shard; the spool goes.
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { member, sha256File } from "./archive.mjs";
import {
  assembleCounty,
  majorClassCode,
  reversed,
  sameClassCode,
  type TigerChain,
} from "./county.ts";
import { checkStateCounties } from "./expected-counties.ts";
import { RELEASE_TYPES } from "./layouts.ts";
import {
  readRecords,
  recordFileName,
  TigerFormatError,
  type RecordType,
  type RT1,
} from "./reader.ts";
import {
  isSourceYear,
  manifestCountyPaths,
  manifestEntry,
  manifestKey,
  mirrorKey,
  parseManifest,
  type SourceYear,
} from "./sources.ts";
import { ALL_STATES, stateAbbr } from "./states.ts";

export interface Failure {
  /** Where it was found: a line, a whole file, a county, a state's listing. */
  scope: "line" | "file" | "county" | "listing" | "duplicate";
  /** A duplicate's two states (`DE/MD`), counted in place of `state`. */
  pair?: string;
  state: string;
  county: string;
  file: string;
  line: number;
  field: string;
  /** The field's bytes (latin-1 code units) as hex, when the failure names a value. */
  hex: string;
  reason: string;
  /** A failing line's whole record, as filed (latin-1): its other fields for context. */
  text?: string;
  /** The failure with values and numbers taken out: what classes it. */
  cls: string;
}

/** A reason's quoted value, if it names one. */
function quoted(reason: string): string | null {
  const m = /"((?:[^"\\]|\\.)*)"/.exec(reason);
  return m ? (m[1] ?? "") : null;
}

/** What kind of bytes a value holds: the subclass a ruling needs. */
export function valueShape(v: string | null): string {
  if (v === null) return "";
  if (v === "") return "blank";
  if (/^\xff+$/.test(v)) return "all 0xFF";
  if (v.includes("\xff")) return "contains 0xFF";
  if (/[^\x20-\x7e]/.test(v)) return "other non-ASCII";
  if (/^[A-Za-z]+$/.test(v)) return "letters";
  return "other ASCII";
}

/** Latin-1 text's bytes as hex (one code unit is one byte). */
const hexOf = (v: string): string =>
  Array.from({ length: v.length }, (_, i) => v.charCodeAt(i).toString(16).padStart(2, "0")).join(
    " ",
  );

/** A failure's class: its record type and reason, values and numbers generalised. */
export function classify(type: string, reason: string): string {
  const shape = valueShape(quoted(reason));
  const template = reason
    .replace(/"((?:[^"\\]|\\.)*)"/g, '"…"')
    .replace(/TGR\d{5}/g, "TGRsscc")
    .replace(/\b(TLID|FEAT|line) \d+/g, "$1 N");
  return `${type ? `RT${type} ` : ""}${template}${shape ? ` [${shape}]` : ""}`;
}

/** The field a reader failure names (`COUSUBR is not numeric: …`), or the check it failed. */
function fieldOf(reason: string): string {
  if (reason.startsWith("record is ")) return "(record length)";
  if (reason.startsWith("record type is")) return "(record type)";
  if (reason.includes("U+FFFD")) return "(encoding)";
  return /^(\w+) is /.exec(reason)?.[1] ?? "";
}

interface Counts {
  counties: number;
  archives: number;
  lines: number;
  badLines: number;
  quirks: Record<string, number>;
  unknownCfcc: Record<string, number>;
  /** Optional record files a county does not have (build: "0 records"). */
  absentOptional: Record<string, number>;
}

/** Reads one file's lines, every bad line a failure; returns the text of the lines that read. */
function surveyFile(
  text: string,
  type: RecordType,
  year: SourceYear,
  file: string,
  where: { state: string; county: string },
  fail: (f: Failure) => void,
  counts: Counts,
): string {
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  counts.lines += lines.length;
  try {
    readRecords(text, type, year, file);
    return text;
  } catch (e) {
    if (!(e instanceof TigerFormatError)) throw e;
  }
  const kept: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string;
    try {
      readRecords(`${line}\n`, type, year, file);
      kept.push(line);
    } catch (e) {
      if (!(e instanceof TigerFormatError)) throw e;
      counts.badLines++;
      const v = quoted(e.reason);
      fail({
        scope: "line",
        ...where,
        file,
        line: i + 1,
        field: fieldOf(e.reason),
        hex: v === null ? "" : hexOf(v),
        reason: e.reason,
        text: line.endsWith("\r") ? line.slice(0, -1) : line,
        cls: classify(type, e.reason),
      });
    }
  }
  return kept.length ? `${kept.join("\n")}\n` : "";
}

async function surveyCounty(
  year: SourceYear,
  mirror: string,
  path: string,
  st: string,
  c: string,
  fail: (f: Failure) => void,
  counts: Counts,
  spool: Spool,
): Promise<void> {
  const where = { state: st, county: c };
  const at = join(mirror, mirrorKey(year, path));
  const archiveFail = (reason: string, cls: string): void => {
    fail({ scope: "file", ...where, file: path, line: 0, field: "", hex: "", reason, cls });
  };
  try {
    const entry = manifestEntry(parseManifestCached(mirror, year), path);
    const size = statSync(at).size;
    const sha = sha256File(at);
    if (size !== entry.bytes || sha !== entry.sha256)
      archiveFail(
        `${String(size)} bytes, sha256 ${sha}; the manifest says ${String(entry.bytes)}, ${entry.sha256}`,
        "archive differs from the manifest",
      );
  } catch (e) {
    archiveFail(e instanceof Error ? e.message : String(e), "archive unreadable");
    return;
  }
  counts.archives++;
  const cc = c.slice(2);
  const files: Partial<Record<RecordType, string>> = {};
  let dropped = 0;
  for (const t of RELEASE_TYPES[year] ?? []) {
    if (t === "NAM") continue;
    const name = recordFileName(t, year, st, cc);
    let text: string | undefined;
    try {
      text = await member(at, name);
    } catch (e) {
      archiveFail(e instanceof Error ? e.message : String(e), "archive member unreadable");
      continue;
    }
    if (text === undefined) {
      if (t === "1" || t === "C")
        fail({
          scope: "file",
          ...where,
          file: name,
          line: 0,
          field: "",
          hex: "",
          reason: `${path} has no ${name}`,
          cls: `RT${t} required file missing`,
        });
      else counts.absentOptional[`RT${t}`] = (counts.absentOptional[`RT${t}`] ?? 0) + 1;
      continue;
    }
    const before = counts.badLines;
    files[t] = surveyFile(text, t, year, name, where, fail, counts);
    dropped += counts.badLines - before;
  }
  if (files["1"] === undefined || files.C === undefined) return;
  counts.counties++;
  try {
    const { chains, stats } = assembleCounty(files, year, st, cc, {
      unknownCfcc: counts.unknownCfcc,
    });
    spool.county(c, chains, readRecords(files["1"], "1", year, recordFileName("1", year, st, cc)));
    for (const [q, n] of Object.entries(stats.quirks))
      counts.quirks[q] = (counts.quirks[q] ?? 0) + n;
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    const after = dropped ? ` (after dropping ${String(dropped)} bad lines)` : "";
    fail({
      scope: "county",
      ...where,
      file: "",
      line: 0,
      field: "",
      hex: "",
      reason: reason + after,
      cls: `county: ${classify("", reason)}${dropped ? " (county had bad lines)" : ""}`,
    });
  }
}

const manifests = new Map<string, ReturnType<typeof parseManifest>>();
function parseManifestCached(mirror: string, year: SourceYear): ReturnType<typeof parseManifest> {
  const k = `${mirror}:${String(year)}`;
  let m = manifests.get(k);
  if (!m) {
    m = parseManifest(readFileSync(join(mirror, manifestKey(year)), "utf8"), year);
    manifests.set(k, m);
  }
  return m;
}

/** What the cross-county pass found. */
export interface DuplicateStats {
  /** TLIDs filed by two or more counties. */
  duplicated: number;
  /** Pairs of copies compared. */
  pairs: number;
  /** Pairs that disagree in at least one field. */
  disagreeing: number;
  /** Disagreements by field and the build's verdict. */
  byField: Record<string, number>;
}

const SHARDS = 64;

/** One field two copies disagree in, and what the build does about it. */
export interface CopyDifference {
  field: string;
  verdict: "fails" | "resolved" | "not compared";
  /** The class: the field, the kind of difference and the verdict. */
  kind: string;
  detail: string;
}

/**
 * Every field the build's `mergeDuplicate` compares, compared independently
 * (the build throws at the first unresolved one). `a` is the lower county's
 * copy, as the build merges them.
 */
export function compareCopies(a: TigerChain, bIn: TigerChain): CopyDifference[] {
  const same = (x: unknown, y: unknown): boolean => JSON.stringify(x) === JSON.stringify(y);
  const b = !same(a.pts, bIn.pts) && same(a.pts, [...bIn.pts].reverse()) ? reversed(bIn) : bIn;
  // The build files only routable chains (disc.ts): it never compares a pair
  // unless both copies route.
  const compared = a.cls !== null && b.cls !== null;
  const out: CopyDifference[] = [];
  const add = (field: string, rule: "fails" | "resolved", kind: string, detail: string): void => {
    const verdict = compared ? rule : "not compared";
    out.push({ field, verdict, kind: `${field}: ${kind} [${verdict}]`, detail });
  };
  if (a.cfcc !== b.cfcc) {
    if (sameClassCode(a.cfcc, b.cfcc))
      add("cfcc", "resolved", "P/A prefix only", `${a.cfcc} vs ${b.cfcc}`);
    else {
      const pair = [a.cfcc, b.cfcc].sort().join(" vs ");
      const major = majorClassCode(a.cfcc, b.cfcc);
      add(
        "cfcc",
        major === null ? "fails" : "resolved",
        major === null ? pair : `${pair}, ${major} kept`,
        `${a.cfcc} vs ${b.cfcc}`,
      );
    }
  }
  if (!same(a.pts, b.pts))
    add(
      "pts",
      "fails",
      a.pts.length === b.pts.length
        ? "same point count, coordinates differ"
        : "point counts differ",
      `${String(a.pts.length)} vs ${String(b.pts.length)} points`,
    );
  const owns = (rs: TigerChain["ranges"]): boolean =>
    rs.every((r) => r.place !== "" || r.cousub !== "");
  for (const s of ["L", "R"] as const) {
    const ra = a.ranges.filter((r) => r.side === s);
    const rb = b.ranges.filter((r) => r.side === s);
    if (ra.length && rb.length && !same(ra, rb)) {
      const o = Number(owns(ra)) + Number(owns(rb));
      add(
        `ranges ${s}`,
        "resolved",
        o === 1
          ? "one copy carries place/cousub codes"
          : o === 2
            ? "both carry codes (first county's kept)"
            : "neither carries codes (first county's kept)",
        `${JSON.stringify(ra)} vs ${JSON.stringify(rb)}`,
      );
    }
  }
  if (a.primary !== null && b.primary !== null && !same(a.primary, b.primary)) {
    const caseOnly =
      JSON.stringify(a.primary).toLowerCase() === JSON.stringify(b.primary).toLowerCase();
    add(
      "primary",
      "resolved",
      caseOnly ? "case only" : "names differ (alternate kept)",
      `${JSON.stringify(a.primary)} vs ${JSON.stringify(b.primary)}`,
    );
  }
  for (const f of ["stateL", "stateR"] as const)
    if (a[f] !== "" && b[f] !== "" && a[f] !== b[f])
      add(f, "resolved", "states differ", `${a[f]} vs ${b[f]}`);
  return out;
}

/**
 * Chains spooled by TLID shard: every TLID with its county, and the whole
 * chain where its RT1 sides are not both this county (a boundary chain).
 */
class Spool {
  constructor(readonly dir: string) {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
  }
  county(c: string, chains: TigerChain[], rt1: RT1[]): void {
    const sides = new Map<number, [string, string]>();
    for (const r of rt1) sides.set(r.tlid, [r.stateL + r.countyL, r.stateR + r.countyR]);
    const ids: string[][] = Array.from({ length: SHARDS }, () => []);
    const full: string[][] = Array.from({ length: SHARDS }, () => []);
    for (const ch of chains) {
      const k = ch.tlid % SHARDS;
      ids[k]?.push(`${String(ch.tlid)} ${c}\n`);
      const sd = sides.get(ch.tlid);
      if (!sd || sd[0] !== c || sd[1] !== c) full[k]?.push(JSON.stringify({ c, chain: ch }) + "\n");
    }
    for (let k = 0; k < SHARDS; k++) {
      const i = ids[k] ?? [];
      if (i.length) appendFileSync(join(this.dir, `${String(k)}.ids`), i.join(""));
      const f = full[k] ?? [];
      if (f.length) appendFileSync(join(this.dir, `${String(k)}.ndjson`), f.join(""));
    }
  }
  compare(fail: (f: Failure) => void): DuplicateStats {
    const stats: DuplicateStats = { duplicated: 0, pairs: 0, disagreeing: 0, byField: {} };
    const dupFail = (ca: string, cb: string, tlid: number, kind: string, reason: string): void => {
      fail({
        scope: "duplicate",
        state: ca.slice(0, 2),
        pair: `${stateAbbr(ca.slice(0, 2))}/${stateAbbr(cb.slice(0, 2))}`,
        county: `${ca},${cb}`,
        file: `TLID ${String(tlid)}`,
        line: 0,
        field: "",
        hex: "",
        reason: `TLID ${String(tlid)} (counties ${ca}, ${cb}): ${reason}`,
        cls: `duplicate ${kind}`,
      });
    };
    for (let k = 0; k < SHARDS; k++) {
      const idsFile = join(this.dir, `${String(k)}.ids`);
      if (!existsSync(idsFile)) continue;
      const counties = new Map<number, string[]>();
      for (const line of readFileSync(idsFile, "utf8").split("\n")) {
        if (!line) continue;
        const [t, c] = line.split(" ") as [string, string];
        const tlid = Number(t);
        const l = counties.get(tlid);
        if (l) l.push(c);
        else counties.set(tlid, [c]);
      }
      const dups = new Map<number, string[]>();
      for (const [t, cs] of counties) if (cs.length > 1) dups.set(t, cs.sort());
      counties.clear();
      if (!dups.size) continue;
      const chains = new Map<string, TigerChain>();
      const fullFile = join(this.dir, `${String(k)}.ndjson`);
      if (existsSync(fullFile))
        for (const line of readFileSync(fullFile, "utf8").split("\n")) {
          if (!line) continue;
          const { c, chain } = JSON.parse(line) as { c: string; chain: TigerChain };
          if (dups.has(chain.tlid)) chains.set(`${String(chain.tlid)} ${c}`, chain);
        }
      for (const [tlid, cs] of dups) {
        stats.duplicated++;
        const first = cs[0] as string;
        for (let i = 1; i < cs.length; i++) {
          const ci = cs[i] as string;
          if (ci === cs[i - 1]) {
            dupFail(first, ci, tlid, "TLID filed twice by one county", "filed twice by one county");
            continue;
          }
          const a = chains.get(`${String(tlid)} ${first}`);
          const b = chains.get(`${String(tlid)} ${ci}`);
          if (!a || !b) {
            dupFail(
              first,
              ci,
              tlid,
              "TLID in two counties, not on a boundary in RT1 (not compared)",
              "a copy's RT1 sides are both its own county",
            );
            continue;
          }
          stats.pairs++;
          const diffs = compareCopies(a, b);
          if (diffs.length) stats.disagreeing++;
          for (const d of diffs) {
            stats.byField[`${d.field} [${d.verdict}]`] =
              (stats.byField[`${d.field} [${d.verdict}]`] ?? 0) + 1;
            dupFail(first, ci, tlid, d.kind, `${d.field}: ${d.detail}`);
          }
        }
      }
    }
    return stats;
  }
  remove(): void {
    rmSync(this.dir, { recursive: true, force: true });
  }
}

export interface ClassSummary {
  cls: string;
  count: number;
  byState: Record<string, number>;
  examples: Failure[];
}

export interface SurveySummary {
  year: SourceYear;
  mirror: string;
  states: string[];
  counts: Counts;
  duplicates: DuplicateStats;
  failures: number;
  classes: ClassSummary[];
  seconds: number;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const arg = (k: string, d = ""): string => {
    const i = argv.indexOf(k);
    return i !== -1 && argv[i + 1] ? (argv[i + 1] as string) : d;
  };
  const year = Number(arg("--year"));
  const mirror = arg("--mirror");
  const out = arg("--out");
  if (!isSourceYear(year) || !mirror || !out) {
    console.error(
      "usage: bun scripts/atlas/tiger/survey.ts --year <y> --mirror <root> --out <file.json> [--states <fips,…|all>] [--pool 4]",
    );
    process.exit(2);
  }
  const statesArg = arg("--states", "all");
  const states = statesArg === "all" ? [...ALL_STATES] : statesArg.split(",");
  const poolSize = Number(arg("--pool", "4"));
  const started = performance.now();
  const spool = new Spool(out.replace(/\.json$/, "") + ".spool");
  const ndjson = out.replace(/\.json$/, "") + ".failures.ndjson";
  rmSync(ndjson, { force: true });

  const classes = new Map<string, ClassSummary>();
  let failures = 0;
  const fail = (f: Failure): void => {
    failures++;
    appendFileSync(ndjson, JSON.stringify(f) + "\n");
    let s = classes.get(f.cls);
    if (!s) classes.set(f.cls, (s = { cls: f.cls, count: 0, byState: {}, examples: [] }));
    s.count++;
    const abbr = f.pair ?? stateAbbr(f.state);
    s.byState[abbr] = (s.byState[abbr] ?? 0) + 1;
    // Examples from different counties where there are any.
    if (
      s.examples.length < 3 &&
      !s.examples.some((x) => x.county === f.county && x.file === f.file)
    )
      s.examples.push(f);
  };
  const counts: Counts = {
    counties: 0,
    archives: 0,
    lines: 0,
    badLines: 0,
    quirks: {},
    unknownCfcc: {},
    absentOptional: {},
  };

  const manifest = parseManifestCached(mirror, year);
  const tasks: { st: string; c: string; path: string }[] = [];
  for (const st of states) {
    let listed: Map<string, string>;
    try {
      listed = manifestCountyPaths(manifest, st);
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      fail({
        scope: "listing",
        state: st,
        county: "",
        file: "",
        line: 0,
        field: "",
        hex: "",
        reason,
        cls: "state has no counties in the manifest",
      });
      continue;
    }
    try {
      checkStateCounties(year, st, [...listed.keys()], "the source mirror's manifest");
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      fail({
        scope: "listing",
        state: st,
        county: "",
        file: "",
        line: 0,
        field: "",
        hex: "",
        reason,
        cls: "state's county list differs from the expected counties",
      });
    }
    for (const [c, path] of listed) tasks.push({ st, c, path });
  }
  console.log(
    `[survey ${String(year)}] ${String(tasks.length)} county archives in ${String(states.length)} states`,
  );

  let next = 0;
  let done = 0;
  const worker = async (): Promise<void> => {
    while (next < tasks.length) {
      const t = tasks[next++];
      if (!t) break;
      await surveyCounty(year, mirror, t.path, t.st, t.c, fail, counts, spool);
      if (++done % 200 === 0 || done === tasks.length)
        console.log(
          `[survey ${String(year)}] ${String(done)}/${String(tasks.length)}; ${String(failures)} failures; rss ${String(Math.round(process.memoryUsage.rss() / 1048576))} MB`,
        );
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, poolSize) }, worker));
  console.log(`[survey ${String(year)}] comparing boundary copies…`);
  const dups = spool.compare((f) => {
    fail(f);
  });
  spool.remove();

  const summary: SurveySummary = {
    year,
    mirror,
    states,
    counts,
    duplicates: dups,
    failures,
    classes: [...classes.values()].sort((a, b) => b.count - a.count),
    seconds: Math.round((performance.now() - started) / 1000),
  };
  writeFileSync(out, JSON.stringify(summary, null, 2) + "\n");
  console.log(
    `[survey ${String(year)}] ${String(failures)} failures in ${String(classes.size)} classes; wrote ${out}`,
  );
}

if (import.meta.main) await main();
