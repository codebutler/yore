// bun scripts/atlas/build-roman-empire-edition.ts <itinere_roads.gpkg> <Hanson2016_Cities_OxREP.csv> <output.iso>
// Builds a routable regional Atlas disc for the Roman Empire (c. 150 CE) from:
//   - Itiner-e static version 2024 (Zenodo 17122148, CC BY 4.0): 14,769 named
//     Roman roads (299,171 km, EPSG:3395 WGS 84 / World Mercator).
//   - Hanson (2016) Cities of the Roman Empire (OXREP, CC BY 4.0): 1,388 Roman
//     cities with ancient toponyms, modern names, provinces, and WGS84 coords.

import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Locality } from "../../apps/atlas/tiger/format.ts";
import { buildRegionalDisc } from "./regional.ts";

const WGS84_A = 6378137.0;
const WGS84_F = 1 / 298.257223563;
const WGS84_E = Math.sqrt(2 * WGS84_F - WGS84_F * WGS84_F);

/** Exact inverse ellipsoidal Mercator (EPSG:3395 → WGS84 lon/lat degrees). */
export function epsg3395ToWgs84(x: number, y: number): [number, number] {
  const lon = ((x / WGS84_A) * 180) / Math.PI;
  const ts = Math.exp(-y / WGS84_A);
  let phi = Math.PI / 2 - 2 * Math.atan(ts);
  for (let i = 0; i < 8; i++) {
    const s = WGS84_E * Math.sin(phi);
    phi = Math.PI / 2 - 2 * Math.atan(ts * Math.pow((1 - s) / (1 + s), WGS84_E / 2));
  }
  return [lon, (phi * 180) / Math.PI];
}

const GPKG_ENV_BYTES = [0, 32, 48, 48, 64] as const;

/** Decode GeoPackage WKB LineString/MultiLineString (2D/Z/M/ZM) in EPSG:3395. */
export function decodeGpkgLines3395(blob: Uint8Array): [number, number][][] {
  const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  if (blob[0] !== 0x47 || blob[1] !== 0x50) throw new Error("Expected GeoPackage GP header");
  const envType = ((blob[3] ?? 0) >> 1) & 7;
  const envBytes = GPKG_ENV_BYTES[envType];
  if (envBytes === undefined) throw new Error(`Unsupported GeoPackage envelope ${String(envType)}`);
  let off = 8 + envBytes;
  const lines: [number, number][][] = [];

  const readLine = (): [number, number][] => {
    const le = blob[off] === 1;
    const gtype = view.getUint32(off + 1, le);
    off += 5;
    const base = gtype % 1000;
    if (base !== 2) throw new Error(`Expected LineString WKB, got ${String(gtype)}`);
    const stride = gtype === 2 ? 16 : gtype === 3002 ? 32 : 24;
    const n = view.getUint32(off, le);
    off += 4;
    const pts: [number, number][] = [];
    for (let i = 0; i < n; i++) {
      const x = view.getFloat64(off, le);
      const y = view.getFloat64(off + 8, le);
      off += stride;
      pts.push(epsg3395ToWgs84(x, y));
    }
    return pts;
  };

  const le = blob[off] === 1;
  const gtype = view.getUint32(off + 1, le);
  const base = gtype % 1000;
  if (base === 2) {
    lines.push(readLine());
  } else if (base === 5) {
    off += 5;
    const nparts = view.getUint32(off, le);
    off += 4;
    for (let i = 0; i < nparts; i++) lines.push(readLine());
  } else {
    throw new Error(`Unsupported WKB geometry type ${String(gtype)}`);
  }
  return lines;
}

/** Parse RFC-4180 CSV (supports quoted commas). */
function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] ?? "";
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n") {
      row.push(field.replace(/\r$/, ""));
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field.replace(/\r$/, ""));
    rows.push(row);
  }
  const header = rows[0] ?? [];
  return rows.slice(1).map((cols) => {
    const rec: Record<string, string> = {};
    for (let i = 0; i < header.length; i++) rec[header[i] ?? ""] = (cols[i] ?? "").trim();
    return rec;
  });
}

function loadHansonCities(csvPath: string): Locality[] {
  const raw = new TextDecoder("windows-1252").decode(readFileSync(csvPath));
  const rows = parseCsv(raw);
  const localities: Locality[] = [];
  const seen = new Set<string>();
  let idx = 0;
  for (const r of rows) {
    const ancient = (r["Ancient Toponym"] ?? "").trim();
    const province = (r["Province"] ?? "").trim();
    const lon = Number(r["Longitude (X)"]);
    const lat = Number(r["Latitude (Y)"]);
    if (!ancient || !Number.isFinite(lon) || !Number.isFinite(lat)) continue;
    const dedupeKey = `${ancient.toLowerCase()}|${province.toLowerCase()}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    localities.push({
      kind: "place",
      state: "ROM",
      county: province,
      code: String(++idx),
      name: ancient,
      lon,
      lat,
    });
  }
  return localities;
}

if (import.meta.main) {
  const [gpkgPath, citiesCsvPath, outputIso] = process.argv.slice(2);
  if (!gpkgPath || !citiesCsvPath || !outputIso) {
    throw new Error(
      "Usage: bun scripts/atlas/build-roman-empire-edition.ts <itinere_roads.gpkg> <Hanson2016_Cities_OxREP.csv> <output.iso>",
    );
  }

  const db = new Database(gpkgPath, { readonly: true });
  const rows = db
    .query<{ geom: Uint8Array; Name: string | null; Type: string | null }, []>(
      "SELECT geom, Name, Type FROM itinere_roads_simplify",
    )
    .all();
  db.close();

  const localities = loadHansonCities(citiesCsvPath);
  const roads: {
    points: [number, number][];
    names: string[];
    district: string;
    draw: "P" | "S";
    routingClass: "A1" | "A2";
  }[] = [];

  let mainCount = 0;
  let secondaryCount = 0;
  for (const row of rows) {
    const main = row.Type === "Main Road";
    const name = (row.Name ?? "").trim();
    const parts = decodeGpkgLines3395(row.geom);
    for (const pts of parts) {
      if (pts.length < 2) continue;
      if (main) mainCount++;
      else secondaryCount++;
      roads.push({
        points: pts,
        names: name ? [name] : [],
        district: "ROM",
        draw: main ? "P" : "S",
        routingClass: main ? "A1" : "A2",
      });
    }
  }

  const metaDir = mkdtempSync(join(tmpdir(), "atlas-roman-meta-"));
  try {
    const sourcesDir = join(metaDir, "sources");
    mkdirSync(sourcesDir);
    writeFileSync(
      join(sourcesDir, "edition.json"),
      JSON.stringify(
        {
          region: "roman-empire",
          year: 150,
          roads: {
            source:
              "Itiner-e static version 2024 (de Soto, Pažout, Brughmans et al., Nature Scientific Data 2025)",
            url: "https://zenodo.org/records/17122148",
            licence: "CC BY 4.0",
            mainRoads: mainCount,
            secondaryRoads: secondaryCount,
            totalSegments: roads.length,
          },
          cities: {
            source: "Hanson (2016) Cities of the Roman Empire (OXREP)",
            url: "https://doi.org/10.5287/bodleian:eqapevAn8",
            licence: "CC BY 4.0",
            count: localities.length,
          },
        },
        null,
        2,
      ) + "\n",
    );

    buildRegionalDisc(
      {
        region: "roman-empire",
        year: 150,
        supplier: "Itiner-e (2024) & Hanson OXREP (2016) · CC BY 4.0",
        volumeLabel: "Atlas Rome 150",
        routable: true,
        sourceMetadata: sourcesDir,
      },
      roads,
      outputIso,
      localities,
    );
  } finally {
    rmSync(metaDir, { recursive: true, force: true });
  }

  const bytes = statSync(outputIso).size;
  const sha256 = createHash("sha256").update(readFileSync(outputIso)).digest("hex");
  writeFileSync(
    `${outputIso}.json`,
    JSON.stringify(
      {
        bytes,
        sha256,
        counts: { mainRoads: mainCount, secondaryRoads: secondaryCount, cities: localities.length },
      },
      null,
      2,
    ) + "\n",
  );
  console.log(
    `Wrote ${outputIso}: ${String(bytes)} bytes, sha256=${sha256}, roads=${String(roads.length)} (${String(mainCount)} main, ${String(secondaryCount)} secondary), cities=${String(localities.length)}`,
  );
}
