// bun scripts/atlas/build-liberia-2007.ts lbr-dir geonames-LR.txt output.iso
import { createHash } from "node:crypto";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { atIndex } from "../../apps/atlas/must.ts";
import type { Locality } from "../../apps/atlas/tiger/format.ts";
import { buildRegionalDisc } from "./regional.ts";
import { assertFields } from "./shp/dbf.ts";
import { readShapefile } from "./shp/shapefile.ts";

const [lbrDir, geonamesPath, output] = process.argv.slice(2);
if (!lbrDir || !geonamesPath || !output) {
  throw new Error("Expected: lbr-dir geonames-LR.txt output.iso");
}

const roads = readShapefile(
  {
    shp: readFileSync(join(lbrDir, "lbr_rdsl_unmil.shp")),
    dbf: readFileSync(join(lbrDir, "lbr_rdsl_unmil.dbf")),
    prj: readFileSync(join(lbrDir, "lbr_rdsl_unmil.prj"), "utf8"),
    cpg: null,
  },
  { accept: [3], what: "lbr_rdsl_unmil", datums: ["WGS84"] },
);
if (roads.crs.kind !== "geographic") throw new Error("Expected geographic coordinates");
assertFields(roads.table, ["CATEGORY", "NAM"], "lbr_rdsl_unmil");

function* records() {
  for (const [i, shape] of roads.shapes.entries()) {
    const row = roads.table.row(i);
    const cat = typeof row.CATEGORY === "string" ? row.CATEGORY.trim() : "";
    const nam = typeof row.NAM === "string" ? row.NAM.trim() : "";
    const names = nam && nam.toLowerCase() !== "no entry present" ? [nam] : [];
    const draw: "P" | "S" | "O" = cat === "Paved" ? "P" : cat === "Primary Routes" ? "S" : "O";
    for (const part of shape.parts) {
      const points: [number, number][] = [];
      for (let j = 0; j < part.length; j += 2) {
        points.push([atIndex(part, j), atIndex(part, j + 1)]);
      }
      yield { points, names, district: "LR", draw };
    }
  }
}

function* localities(path: string): Generator<Locality> {
  const seen = new Set<string>();
  const lines = readFileSync(path, "utf8").split("\n");
  let idx = 0;
  for (const line of lines) {
    if (!line) continue;
    const p = line.split("\t");
    if (p.length < 15) continue;
    if (p[8] !== "LR" || p[6] !== "P") continue;
    const name = (p[1] ?? "").trim();
    const lat = Number(p[4]);
    const lon = Number(p[5]);
    if (!name || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const key = `${name.toLowerCase()}:${lat.toFixed(2)},${lon.toFixed(2)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    idx += 1;
    yield {
      kind: "place",
      state: "LR",
      county: "",
      code: String(idx),
      name,
      lon,
      lat,
    };
  }
}

buildRegionalDisc(
  {
    region: "liberia",
    year: 2007,
    volumeLabel: "Atlas LR 2007",
    supplier:
      "UNMIL / UNDP / Government of Liberia (roads, 2007) & GeoNames (populated places, CC BY 4.0)",
  },
  records(),
  output,
  localities(geonamesPath),
);

const bytes = statSync(output).size;
const sha256 = createHash("sha256").update(readFileSync(output)).digest("hex");
writeFileSync(`${output}.json`, JSON.stringify({ bytes, sha256 }, null, 2) + "\n");
console.log(JSON.stringify({ output, bytes, sha256 }));
