// bun scripts/atlas/build-mappoint-edition.ts <directory with EUR_{CD,HD}.mad> <output.iso> [--fixture]
// The two pinned files are in MapPoint/MSMap/PFiles/MSMap/Data on GEO13EU.
import { mkdirSync, mkdtempSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { buildRegionalDisc } from "./regional.ts";
import { europeRoads, fixtureBounds } from "./mappoint/europe.ts";
import { sha256File } from "./tiger/archive.mjs";
import { CD_BYTES } from "./tiger/disc.ts";
import type { Locality } from "../../apps/atlas/tiger/format.ts";

const [dir, target, scope, ...extra] = process.argv.slice(2);
if (!dir || !target || (scope !== undefined && scope !== "--fixture") || extra.length)
  throw new Error("Usage: build-mappoint-edition.ts <EUR MAD directory> <output.iso> [--fixture]");
const inputs = {
  "EUR_CD.mad": "a976941f7fe8d389319d5b3ccd34581f0eb46200dac065004e7279024c8ea3ba",
  "EUR_HD.mad": "08767eeeb964d48c6a3b0292575894b91d98967eb05295f3e4fddcbdf142f217",
};
for (const [file, digest] of Object.entries(inputs))
  if (sha256File(join(dir, file)) !== digest)
    throw new Error("Unexpected source digest for " + file);
const edition = {
  region: "europe",
  year: 2005,
  volumeLabel: "Atlas EUR 2005",
  supplier:
    "NAVTEQ 2005 / OS. Microsoft MapPoint Europe 2006. © 2005 NAVTEQ. Great Britain © Crown Copyright 2005, Ordnance Survey licence 100025500.",
};
const output = resolve(target);
mkdirSync(dirname(output), { recursive: true });
const work = mkdtempSync(join(dirname(output), ".mappoint-"));
const bbox = scope ? fixtureBounds : undefined;
try {
  const places: Locality[] = [];
  const seen = new Set<string>();
  const addressPlaces = new Map<string, Locality>();
  const keyFor = (district: string, name: string) => JSON.stringify([district, name]);
  const surveyedCodes = new Set<string>();
  const input = europeRoads(
    dir,
    work,
    (t) => {
      const key = JSON.stringify([t.district, t.name, ...t.point]);
      if (seen.has(key)) return;
      seen.add(key);
      const surveyed: Locality = {
        kind: "place",
        name: t.name,
        state: t.district,
        county: "",
        code: keyFor(t.district, t.name),
        lon: t.point[0],
        lat: t.point[1],
      };
      surveyedCodes.add(surveyed.code);
      addressPlaces.delete(surveyed.code);
      places.push(surveyed);
    },
    bbox,
  );
  let indexed = 0;
  let chains = 0,
    named = 0;
  function* records() {
    for (const row of input) {
      chains++;
      if (row.names.length) named++;
      if (chains % 500000 === 0) console.log(String(chains) + " chains");
      const mid = row.points[Math.floor(row.points.length / 2)];
      if (row.ranges && mid)
        for (const range of row.ranges) {
          indexed++;
          if (!range.place) continue;
          const name = range.place,
            code = keyFor(row.district, name);
          if (!addressPlaces.has(code) && !surveyedCodes.has(code))
            addressPlaces.set(code, {
              kind: "place",
              name,
              state: row.district,
              county: "",
              code,
              lon: mid[0],
              lat: mid[1],
            });
          range.place = code;
        }
      yield row;
    }
    for (const loc of addressPlaces.values()) places.push(loc);
  }
  const iso = join(work, "edition.iso");
  buildRegionalDisc(edition, records(), iso, places);
  const bytes = statSync(iso).size;
  if (bytes > CD_BYTES) throw new Error("Disc exceeds 650 MiB: " + String(bytes) + " bytes");
  const record = {
    source: "EU.ZE.CD.0905",
    inputs,
    bbox: bbox ?? null,
    indexed,
    chains,
    named,
    places: places.length,
    bytes,
    sha256: sha256File(iso),
  };
  writeFileSync(iso + ".json", JSON.stringify(record, null, 2) + "\n");
  renameSync(iso, output);
  renameSync(iso + ".json", output + ".json");
  console.log(JSON.stringify(record));
} finally {
  rmSync(work, { recursive: true, force: true });
}
