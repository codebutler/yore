// bun scripts/atlas/build-nwb-edition.ts YEAR Wegvakken-directory output.iso
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { editionById } from "../../apps/atlas/catalog.ts";
import { atIndex } from "../../apps/atlas/must.ts";
import type { Locality } from "../../apps/atlas/tiger/format.ts";
import { buildRegionalDisc } from "./regional.ts";
import { readDbf, assertFields } from "./shp/dbf.ts";
import { readShp } from "./shp/shp.ts";
import { rdToWgs84 } from "./nwb/projection.ts";

const [year, dir, output] = process.argv.slice(2);
if (!dir || !output || !year || !/^\d{4}$/.test(year))
  throw new Error("Expected YEAR Wegvakken-directory output.iso");
const edition = editionById("atlas-netherlands-" + year);
if (!edition) throw new Error("Unknown NWB edition " + year);
const routable = edition.routable || process.argv.includes("--measure-routing");
const definition = readFileSync(join(dir, "Definitie.txt"), "latin1");
if (/Peildatum\s*:\s*01-01-(\d{4})/.exec(definition)?.[1] !== year)
  throw new Error("Reference date differs from requested edition");
const source = (ext: string) => join(dir, "Wegvakken." + ext);
if (!readFileSync(source("prj"), "utf8").includes('PROJCS["RD_New",GEOGCS["GCS_Amersfoort"'))
  throw new Error("Expected RD New / Amersfoort");
const dbf = readDbf(readFileSync(source("dbf")), { encoding: "windows-1252", what: source("dbf") });
assertFields(
  dbf,
  [
    "JTE_ID_BEG",
    "JTE_ID_END",
    "STT_NAAM",
    "WPSNAAM",
    "WEGBEHSRT",
    "RIJRICHTNG",
    "BST_CODE",
    "HNRSTRLNKS",
    "HNRSTRRHTS",
    "WEGNR_AW",
    "E_HNR_LNKS",
    "L_HNR_LNKS",
    "E_HNR_RHTS",
    "L_HNR_RHTS",
  ],
  source("dbf"),
);
const shapes = readShp(readFileSync(source("shp")), { what: source("shp"), accept: [3] }).records;
if (dbf.count !== shapes.length) throw new Error("Wegvakken record counts differ");
const towns = new Map<string, Locality>();
// Choose a real street endpoint near the mean of the locality's sections.
// Source row order can start in a suburb several kilometres from the centre.
const centres = new Map<string, { lon: number; lat: number; count: number; nearest: number }>();
function townName(value: unknown): string {
  return typeof value === "string" && value !== "#" ? value : "";
}
// The street pass joins exact microdegree endpoints. Exclude coincident endpoints
// with different NWB junction IDs from routing, preserving their drawn geometry.
const owners = new Map<number, number>();
const ambiguous = new Set<number>();
function key([x, y]: [number, number]) {
  return Math.round(x * 1e6) * 1e8 + Math.round(y * 1e6);
}
function point(line: Float64Array, i: number) {
  return rdToWgs84(atIndex(line, i), atIndex(line, i + 1));
}
for (const [i, shape] of shapes.entries()) {
  if (!shape.parts.length) continue;
  const line = atIndex(shape.parts, 0);
  if (shape.parts.length !== 1 || line.length < 4)
    throw new Error("Expected single-part Wegvak at row " + String(i + 1));
  const row = dbf.row(i);
  const first = point(line, 0);
  const town = townName(row.WPSNAAM);
  if (town) {
    const centre = centres.get(town) ?? { lon: 0, lat: 0, count: 0, nearest: Infinity };
    centre.lon += first[0];
    centre.lat += first[1];
    centre.count++;
    centres.set(town, centre);
  }
  for (const [k, id] of [
    [key(first), row.JTE_ID_BEG],
    [key(point(line, line.length - 2)), row.JTE_ID_END],
  ] as const) {
    if (typeof id !== "number" || id <= 0 || (owners.has(k) && owners.get(k) !== id))
      ambiguous.add(k);
    else owners.set(k, id);
  }
}
console.log("NWB junction endpoints", owners.size, "ambiguous", ambiguous.size);
owners.clear();
for (const centre of centres.values()) {
  centre.lon /= centre.count;
  centre.lat /= centre.count;
}
// Motor carriageways and their connecting/service roads in both coding eras.
// The empty subtype is the historic default, replaced by RB in modern NWB.
const carriageways = new Set([
  "",
  "RB",
  "HR",
  "PAR",
  "VWG",
  "ERF",
  "OPR",
  "AFR",
  "VBD",
  "VBI",
  "VBS",
  "VBR",
  "VBK",
  "VBW",
  "PKP",
  "BST",
  "BVP",
  "PKB",
  "TN",
  "PP",
  "PC",
  "PR",
  "DST",
  "MRB",
  "NRB",
  "GRB",
  "TRB",
]);
function* roads() {
  for (const [i, shape] of shapes.entries()) {
    const line = shape.parts[0];
    if (!line) continue;
    const r = dbf.row(i);
    const points: [number, number][] = [];
    for (let j = 0; j < line.length; j += 2) points.push(point(line, j));
    const first = atIndex(points, 0);
    const town = townName(r.WPSNAAM);
    const centre = centres.get(town);
    if (centre) {
      const distance =
        ((first[0] - centre.lon) * Math.cos((centre.lat * Math.PI) / 180)) ** 2 +
        (first[1] - centre.lat) ** 2;
      if (distance < centre.nearest) {
        centre.nearest = distance;
        towns.set(town, {
          kind: "place",
          state: "NL",
          county: "",
          code: town,
          name: town,
          lon: first[0],
          lat: first[1],
        });
      }
    }
    const draw = r.WEGBEHSRT === "R" ? "P" : r.WEGBEHSRT === "P" ? "S" : "L";
    const routingClass =
      routable &&
      r.RIJRICHTNG === "B" &&
      carriageways.has(String(r.BST_CODE)) &&
      !ambiguous.has(key(first)) &&
      !ambiguous.has(key(atIndex(points, points.length - 1)))
        ? ({ P: "A1", S: "A2", L: "A4" } as const)[draw]
        : null;
    const ranges = [];
    for (const [suffix, side] of [
      ["LNKS", "L"],
      ["RHTS", "R"],
    ] as const) {
      const from = r["E_HNR_" + suffix],
        to = r["L_HNR_" + suffix];
      if (typeof from !== "number" || from <= 0 || typeof to !== "number" || to <= 0) continue;
      // Atlas selects ranges by the parity of their first number. NWB B
      // numbers both parities on this side, including descending ranges.
      ranges.push({ from, to, side, place: town });
      if (r["HNRSTR" + suffix] === "B" && from !== to)
        ranges.push({ from: from + Math.sign(to - from), to, side, place: town });
    }
    const names = [r.STT_NAAM, r.WEGNR_AW].filter(
      (v): v is string => typeof v === "string" && !!v && v !== "#",
    );
    yield {
      district: "NL",
      town: town || undefined,
      points,
      names: [...new Set(names)],
      draw,
      ranges,
      routingClass,
    };
  }
}
buildRegionalDisc(
  {
    region: "netherlands",
    year: Number(year),
    supplier: "Rijkswaterstaat NWB-Wegen, 1 January " + year,
    volumeLabel: "Atlas NL " + year,
    routable,
  },
  roads(),
  output,
  towns.values(),
);
