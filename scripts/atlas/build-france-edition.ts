// With pyshp and pyproj installed for python3:
// bun scripts/atlas/build-france-edition.ts YEAR ROUTE500.7z GEOFLA.7z OUT.iso
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildRegionalDisc } from "./regional.ts";
import type { Locality } from "../../apps/atlas/tiger/format.ts";

const [year, roads, communes, output] = process.argv.slice(2);
if (!year || !roads || !communes || !output)
  throw new Error("Expected YEAR ROUTE500.7z GEOFLA.7z OUTPUT.iso");
const work = mkdtempSync(join(tmpdir(), "atlas-france-"));
try {
  execFileSync(
    "python3",
    [fileURLToPath(new URL("./france/decode.py", import.meta.url)), year, roads, communes, work],
    { stdio: "inherit" },
  );
  const lines = readFileSync(join(work, "roads.ndjson"), "utf8").trimEnd().split("\n");
  function* records() {
    for (const line of lines) yield JSON.parse(line) as unknown;
  }
  buildRegionalDisc(
    {
      region: "france",
      year: Number(year),
      volumeLabel: "Atlas FR " + year,
      supplier: "IGN ROUTE 500 and GEOFLA " + year + ", Licence Ouverte 2.0",
      routable: true,
      boundaries: join(work, "boundaries.pmtiles"),
    },
    records(),
    output,
    JSON.parse(readFileSync(join(work, "places.json"), "utf8")) as Locality[],
  );
} finally {
  rmSync(work, { recursive: true, force: true });
}
