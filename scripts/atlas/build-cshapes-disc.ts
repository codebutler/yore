import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { buildIso } from "../lib/iso-builder.ts";
import { douglasPeucker } from "../../apps/atlas/tiger/simplify.ts";

const pin = "384b1ea90b9419f30a858d7ec237c85a22c60d1b35b5f85f215a1204f9989d42";
type Point = [number, number];
interface RecordProperties {
  cntry_name: string;
  capname: string;
  caplong: number;
  caplat: number;
  gwsyear: number;
  gwsmonth: number;
  gwsday: number;
  gweyear: number;
  gwemonth: number;
  gweday: number;
}
interface Feature {
  properties: RecordProperties;
  geometry:
    | { type: "Polygon"; coordinates: Point[][] }
    | { type: "MultiPolygon"; coordinates: Point[][][] };
}

function outline(ring: Point[]) {
  const micro = ring.map(([x, y]): Point => [Math.round(x * 1e6), Math.round(y * 1e6)]);
  const simplified = douglasPeucker(micro, 1000);
  return (simplified.length >= 4 ? simplified : micro).map(([x, y]) => [x / 1e6, y / 1e6]);
}

export function compileRecords(features: Feature[]) {
  return features.map(({ properties: p, geometry: g }) => ({
    from: p.gwsyear * 10000 + p.gwsmonth * 100 + p.gwsday,
    through: p.gweyear * 10000 + p.gwemonth * 100 + p.gweday,
    polygons: (g.type === "Polygon" ? [g.coordinates] : g.coordinates).map((rings) => ({
      rings: rings.map(outline),
    })),
    capital: {
      name: p.capname,
      state: p.cntry_name,
      lon: p.caplong,
      lat: p.caplat,
      cap: true,
      pop: 0,
    },
  }));
}

export function snapshot(rows: ReturnType<typeof compileRecords>, date: number) {
  const active = rows.filter((r) => r.from <= date && date <= r.through);
  return { countries: active.flatMap((r) => r.polygons), capitals: active.map((r) => r.capital) };
}

if (import.meta.main) {
  const [input, output] = process.argv.slice(2);
  if (!input || !output)
    throw new Error("Usage: bun scripts/atlas/build-cshapes-disc.ts CShapes-2.0.geojson OUT.iso");
  const bytes = readFileSync(input);
  if (createHash("sha256").update(bytes).digest("hex") !== pin)
    throw new Error("CShapes 2.0 release checksum mismatch");
  const rows = compileRecords((JSON.parse(bytes.toString()) as { features: Feature[] }).features);
  const files: Record<string, string | Uint8Array> = {
    "/Sources.txt": readFileSync(new URL("./cshapes.md", import.meta.url), "utf8"),
  };
  for (let year = 1886; year <= 2019; year++) {
    files[`/${String(year)}.json.gz`] = gzipSync(
      JSON.stringify(snapshot(rows, year * 10000 + 101)),
    );
  }
  writeFileSync(output, buildIso({ volumeLabel: "Atlas CShapes", files }));
}
