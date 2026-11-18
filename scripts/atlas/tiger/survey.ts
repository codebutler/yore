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
import { appendFileSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { member, sha256File } from "./archive.mjs";
import { assembleCounty } from "./county.ts";
import { checkStateCounties } from "./expected-counties.ts";
import { RELEASE_TYPES } from "./layouts.ts";
import { readRecords, recordFileName, TigerFormatError, type RecordType } from "./reader.ts";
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
  scope: "line" | "file" | "county" | "listing";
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
    const { stats } = assembleCounty(files, year, st, cc, { unknownCfcc: counts.unknownCfcc });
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
    const abbr = stateAbbr(f.state);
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
      await surveyCounty(year, mirror, t.path, t.st, t.c, fail, counts);
      if (++done % 200 === 0 || done === tasks.length)
        console.log(
          `[survey ${String(year)}] ${String(done)}/${String(tasks.length)}; ${String(failures)} failures; rss ${String(Math.round(process.memoryUsage.rss() / 1048576))} MB`,
        );
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, poolSize) }, worker));

  const summary: SurveySummary = {
    year,
    mirror,
    states,
    counts,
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
