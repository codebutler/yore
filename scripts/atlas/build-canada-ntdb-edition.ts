// bun scripts/atlas/build-canada-ntdb-edition.ts ntdb-250k-dir output.iso
// Builds the Canada 2001 1:250,000 road edition from Natural Resources Canada's
// National Topographic Data Base (NTDB) 1:250,000 shapefile archive (981 NTS tiles).
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { atIndex } from "../../apps/atlas/must.ts";
import type { Locality } from "../../apps/atlas/tiger/format.ts";
import { buildRegionalDisc } from "./regional.ts";
import { toLonLat } from "./shp/albers.ts";
import { readShapefile } from "./shp/shapefile.ts";

const [ntdbRoot, output] = process.argv.slice(2);
if (!ntdbRoot || !output) {
  throw new Error("Expected ntdb-250k-dir output.iso");
}

function collectZips(root: string): { block: string; path: string }[] {
  const out: { block: string; path: string }[] = [];
  for (const blk of readdirSync(root).sort()) {
    const bp = join(root, blk);
    if (!statSync(bp).isDirectory()) continue;
    for (const sub of readdirSync(bp).sort()) {
      const sp = join(bp, sub);
      if (!statSync(sp).isDirectory()) continue;
      for (const file of readdirSync(sp).sort()) {
        if (file.endsWith(".zip")) out.push({ block: blk, path: join(sp, file) });
      }
    }
  }
  return out;
}

function roadDrawClass(
  classifica: unknown,
  surface: unknown,
  lanes: unknown,
): "P" | "S" | "A" | "L" | "O" {
  const cls = Number(classifica);
  if (cls === 1) return "P";
  if (cls === 2) return "S";
  if (Number(surface) === 1) {
    return Number(lanes) >= 3 ? "A" : "L";
  }
  return "O";
}

function formatRoadNames(row: Record<string, string | number | boolean | null>): string[] {
  const seen = new Set<string>();
  const names: string[] = [];
  for (const key of ["FIR_ROADNO", "SEC_ROADNO", "THI_ROADNO"]) {
    const raw = row[key];
    if (typeof raw !== "string") continue;
    const clean = raw.trim();
    if (!clean || clean === "0" || seen.has(clean)) continue;
    seen.add(clean);
    names.push(/^\d/.test(clean) ? `Hwy ${clean}` : clean);
  }
  return names;
}

const zips = collectZips(ntdbRoot);
if (!zips.length) throw new Error("No NTDB tile zips found in " + ntdbRoot);

const localitiesList: Locality[] = [];
const seenCgndb = new Set<string>();
let tilesWithRoads = 0;
let roadCount = 0;
let limitedRoadCount = 0;
let namedCount = 0;

function readExtractedLayer(
  dir: string,
  files: string[],
  suffix: string,
  accept: readonly number[],
) {
  const re = new RegExp(`^[^_]+${suffix}\\.shp$`, "i");
  const shpFile = files.find((f) => re.test(f));
  if (!shpFile) return null;
  const stem = shpFile.slice(0, -4);
  const dbfFile = files.find((f) => f.toLowerCase() === (stem + ".dbf").toLowerCase());
  const prjFile = files.find((f) => f.toLowerCase() === (stem + ".prj").toLowerCase());
  if (!dbfFile || !prjFile) return null;
  return readShapefile(
    {
      shp: readFileSync(join(dir, shpFile)),
      dbf: readFileSync(join(dir, dbfFile)),
      prj: readFileSync(join(dir, prjFile), "utf8"),
      cpg: null,
    },
    { accept, what: shpFile },
  );
}

function* records() {
  const work = mkdtempSync(join(tmpdir(), "atlas-ntdb-"));
  try {
    for (const [idx, { block, path: zipPath }] of zips.entries()) {
      const tileDir = join(work, `t${String(idx)}`);
      try {
        execFileSync(
          "unzip",
          ["-qq", "-o", zipPath, "*_road_l.*", "*_li_road_l.*", "*_toponym_p.*", "-d", tileDir],
          { stdio: "ignore" },
        );
      } catch {
        // Unzip exits 11 when none of the requested layers exist in an Arctic/water tile.
      }
      let files: string[];
      try {
        files = readdirSync(tileDir);
      } catch {
        continue;
      }
      const district = `CA${block}`;
      let hadRoad = false;

      const roads = readExtractedLayer(tileDir, files, "_road_l", [3]);
      if (roads) {
        hadRoad = true;
        const project = toLonLat(roads.crs);
        for (const [i, shape] of roads.shapes.entries()) {
          const row = roads.table.row(i);
          const draw = roadDrawClass(row.CLASSIFICA, row.SURFACE, row.NB_LANES);
          const names = formatRoadNames(row);
          for (const part of shape.parts) {
            if (part.length < 4) continue;
            const points: [number, number][] = [];
            for (let j = 0; j < part.length; j += 2) {
              points.push(project(atIndex(part, j), atIndex(part, j + 1)));
            }
            roadCount++;
            if (names.length) namedCount++;
            yield { points, names, district, draw };
          }
        }
      }

      const limited = readExtractedLayer(tileDir, files, "_li_road_l", [3]);
      if (limited) {
        hadRoad = true;
        const project = toLonLat(limited.crs);
        for (const shape of limited.shapes) {
          for (const part of shape.parts) {
            if (part.length < 4) continue;
            const points: [number, number][] = [];
            for (let j = 0; j < part.length; j += 2) {
              points.push(project(atIndex(part, j), atIndex(part, j + 1)));
            }
            limitedRoadCount++;
            yield { points, names: [], district, draw: "O" as const };
          }
        }
      }

      if (hadRoad) tilesWithRoads++;

      const toponyms = readExtractedLayer(tileDir, files, "_toponym_p", [1]);
      if (toponyms) {
        const project = toLonLat(toponyms.crs);
        for (const [i, shape] of toponyms.shapes.entries()) {
          const row = toponyms.table.row(i);
          if (Number(row.TYPE) !== 1) continue;
          const rawName = row.NAME;
          const pt = shape.parts[0];
          if (typeof rawName !== "string" || !rawName.trim() || !pt) continue;
          const name = rawName.trim();
          const [lon, lat] = project(atIndex(pt, 0), atIndex(pt, 1));
          const cgndb = typeof row.CGNDB_ID === "string" ? row.CGNDB_ID.trim() : "";
          const key = cgndb || `${name}:${lon.toFixed(3)},${lat.toFixed(3)}`;
          if (seenCgndb.has(key)) continue;
          seenCgndb.add(key);
          localitiesList.push({
            kind: "place",
            state: "CA",
            county: block,
            code: String(localitiesList.length + 1),
            name,
            lon,
            lat,
          });
        }
      }

      rmSync(tileDir, { recursive: true, force: true });
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

buildRegionalDisc(
  {
    region: "canada",
    year: 2001,
    volumeLabel: "Atlas CA 2001",
    supplier:
      "Natural Resources Canada National Topographic Data Base (NTDB) 1:250,000 (Open Government Licence – Canada)",
  },
  records(),
  output,
  localitiesList,
);
console.log(
  JSON.stringify({
    totalTiles: zips.length,
    tilesWithRoads,
    roads: roadCount,
    limitedRoads: limitedRoadCount,
    namedRoads: namedCount,
    places: localitiesList.length,
  }),
);
