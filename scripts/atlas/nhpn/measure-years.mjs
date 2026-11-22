// scripts/atlas/nhpn/measure-years.mjs
// Runs the NHPN topology measurement (measure.ts) for every gap year and
// writes the verdicts to scripts/atlas/nhpn/measurements.json, the committed
// record the build and the catalog test read (CI has no TIGER mirror to
// measure against).
//
//   bun scripts/atlas/nhpn/measure-years.mjs [--mirror <root>] [--tiger <root>] [--years 1995,1997]
//
// --mirror  the NHPN member mirror (default ~/Library/Caches/pc/tiger-sources;
//           a missing member is fetched)
// --tiger   the TIGER source mirror holding 1999 (default the NAS's,
//           /Volumes/mediaz/Data/GIS/tiger-sources): CT's and WY's ramps.
//
// Each year's `oracle` (the CT and WY results of tiger/oracle-iso.ts on a
// `--states 09` / `--states 56` build) and `review` (the junctions with no
// ramp near, looked at by hand) are kept from the file as they are: this
// script measures, it does not judge those.

/** @import {NhpnYear} from "./sources.ts" */
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { newClassStats, nhpnCode } from "./classify.ts";
import { ensureMember, readMemberFiles, tigerRamps1999 } from "./load.mjs";
import { PointIndex, measureNhpn } from "./measure.ts";
import { readNhpnLinks } from "./read.ts";
import { NHPN_YEARS, nhpnSource } from "./sources.ts";

const OUT = new URL("./measurements.json", import.meta.url).pathname;
const args = process.argv.slice(2);
/** @param {string} k @param {string} d */
const arg = (k, d) => {
  const i = args.indexOf(k);
  const v = i >= 0 ? args[i + 1] : undefined;
  return v === undefined ? d : v.startsWith("~/") ? join(homedir(), v.slice(2)) : v;
};
const root = arg("--mirror", join(homedir(), "Library", "Caches", "pc", "tiger-sources"));
const tiger = arg("--tiger", "/Volumes/mediaz/Data/GIS/tiger-sources");
const years = arg("--years", NHPN_YEARS.join(",")).split(",").map(Number);

const ramps = new Map([
  ["09", new PointIndex(await tigerRamps1999(tiger, "CT"))],
  ["56", new PointIndex(await tigerRamps1999(tiger, "WY"))],
]);

/** @type {Record<string, unknown>} */
let record = {};
try {
  record = /** @type {Record<string, unknown>} */ (JSON.parse(readFileSync(OUT, "utf8")));
} catch {
  record = {};
}
for (const year of years) {
  const s = nhpnSource(/** @type {NhpnYear} */ (year));
  const zip = await ensureMember(root, s, console.log);
  const links = readNhpnLinks(await readMemberFiles(zip, s), s.layout, `NHPN ${String(year)}`);
  const stats = newClassStats();
  const open = links.filter((l) => l.open).map((link) => ({ link, code: nhpnCode(link, stats) }));
  const m = measureNhpn(open, ramps, s.layout === "lin" ? "FCLASS" : "ACONTROL");
  const before = /** @type {Record<string, unknown> | undefined} */ (record[String(year)]);
  record[String(year)] = {
    ...(before?.oracle ? { oracle: before.oracle } : {}),
    ...(before?.review ? { review: before.review } : {}),
    member: s.member.name,
    sha256: s.sha256,
    rampSource: "TIGER/Line 1999 A63 chains (ends and shape points)",
    links: links.length,
    closedLinks: links.length - open.length,
    classes: stats,
    ...m,
  };
  console.log(
    `${String(year)}: routable ${String(m.routable)}; CONUS ${String(m.conus.largestShare)}; ` +
      Object.entries(m.states)
        .map(
          ([st, x]) =>
            `${st} conn ${String(x.connectivity.largestShare)} junctions ${String(x.junctions.withRamp)}/${String(x.junctions.junctions)} (${String(x.junctions.share)} vs base ${String(x.junctions.baseShare)}) nodeless ${String(x.nodelessFreewayCrossings)}`,
        )
        .join("; ") +
      (m.reasons.length ? ` — ${m.reasons.join("; ")}` : ""),
  );
}
writeFileSync(OUT, JSON.stringify(record, null, 2) + "\n");
console.log(`wrote ${OUT}`);
