// bun scripts/atlas/build-svalbard-s100-edition.ts svalbard100k-sosi.zip output.iso
// Builds the Svalbard 2009 1:100,000 road edition from Norwegian Polar Institute
// S100 Kartdata 2009 SOSI archive.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Locality } from "../../apps/atlas/tiger/format.ts";
import { buildRegionalDisc } from "./regional.ts";
import { parseSosi } from "./sosi.ts";

const [zipPath, output] = process.argv.slice(2);
if (!zipPath || !output) {
  throw new Error("Expected svalbard100k-sosi.zip output.iso");
}

const PLACE_FORMS = new Set([
  "Settlement",
  "Historic settlement",
  "Station",
  "Mine",
  "Build cluster",
]);

const work = mkdtempSync(join(tmpdir(), "atlas-svalbard-s100-"));
try {
  execFileSync("unzip", [
    "-q",
    zipPath,
    "S100_TekniskSituasjon.sos",
    "S0_Stedsnavn.sos",
    "-d",
    work,
  ]);
  const roadBytes = readFileSync(join(work, "S100_TekniskSituasjon.sos"));
  const placeBytes = readFileSync(join(work, "S0_Stedsnavn.sos"));

  let roadCount = 0;
  let trackCount = 0;

  function* records() {
    for (const feat of parseSosi(roadBytes, "S100_TekniskSituasjon.sos")) {
      if (feat.kind !== "KURVE" || feat.coords.length < 2) continue;
      const obj = feat.attrs.OBJTYPE;
      if (obj === "Veg") {
        roadCount++;
        yield { points: feat.coords, names: [], district: "SJ", draw: "S" as const };
      } else if (obj === "NP_VegrestKjørespor") {
        trackCount++;
        yield { points: feat.coords, names: [], district: "SJ", draw: "L" as const };
      }
    }
  }

  const seen = new Set<string>();
  let placeCount = 0;

  function* localities(): Generator<Locality> {
    for (const feat of parseSosi(placeBytes, "S0_Stedsnavn.sos")) {
      if (feat.kind !== "TEKST" || !feat.coords.length) continue;
      const form = feat.attrs.TERRENGFORM;
      const name = feat.attrs.NAVN?.trim();
      if (!form || !PLACE_FORMS.has(form) || !name) continue;
      const key = feat.attrs.ID ? `id:${feat.attrs.ID}` : name;
      if (seen.has(key)) continue;
      seen.add(key);
      const mid = feat.coords[Math.floor(feat.coords.length / 2)];
      if (!mid) continue;
      placeCount++;
      yield {
        kind: "place",
        state: "SJ",
        county: "",
        code: String(placeCount),
        name,
        lon: mid[0],
        lat: mid[1],
      };
    }
  }

  buildRegionalDisc(
    {
      region: "svalbard",
      year: 2009,
      volumeLabel: "Atlas SJ 2009",
      supplier: "Norwegian Polar Institute S100 Kartdata 2009 (CC BY 4.0)",
      unclassifiedOverview: true,
    },
    records(),
    output,
    localities(),
  );
  console.log(JSON.stringify({ roads: roadCount, tracks: trackCount, places: placeCount }));
} finally {
  rmSync(work, { recursive: true, force: true });
}
