// bun scripts/atlas/build-norway-n50-edition.ts n50-2006-sosi.zip output.iso
// Builds the Norway 2006 1:50,000 road edition from Kartverket's N50
// Kartdata Historiske Data 2006 SOSI archive (431 municipalities).
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Locality } from "../../apps/atlas/tiger/format.ts";
import { buildRegionalDisc } from "./regional.ts";
import { parseSosi, parseSosiSsr } from "./sosi.ts";

const [zipPath, output] = process.argv.slice(2);
if (!zipPath || !output) {
  throw new Error("Expected n50-2006-sosi.zip output.iso");
}

const SETTLEMENT_NAVNTYPE = new Set(["100", "101", "102", "104"]);

function drawClass(
  vegType: string | undefined,
  vegKlasse: string | undefined,
): "P" | "S" | "A" | "L" | "O" {
  if (vegKlasse === "MA" || vegKlasse === "MB" || vegType === "E") return "P";
  if (vegType === "R") return "S";
  if (vegType === "F") return "A";
  if (vegType === "K") return "L";
  return "O";
}

function routeNames(vegType: string | undefined, vegNummer: string | undefined): string[] {
  const num = vegNummer?.trim();
  if (!num) return [];
  if (vegType === "E") return [`E${num}`];
  if (vegType === "R") return [`Rv ${num}`];
  if (vegType === "F") return [`Fv ${num}`];
  return [];
}

const work = mkdtempSync(join(tmpdir(), "atlas-norway-n50-"));
try {
  execFileSync("unzip", ["-q", zipPath, "*samferdsel.sos", "*stedsnavn.sos", "-d", work]);
  const files = readdirSync(work).sort();
  const roadFiles = files.filter((f) => f.endsWith("samferdsel.sos"));
  const placeFiles = files.filter((f) => f.endsWith("stedsnavn.sos"));
  if (!roadFiles.length) throw new Error("No *samferdsel.sos files found in " + zipPath);

  let roadCount = 0;
  let namedCount = 0;

  function* records() {
    for (const file of roadFiles) {
      const m = file.match(/_(\d{4})samferdsel\.sos$/);
      const district = m?.[1] ? `NO${m[1]}` : "NO";
      const bytes = readFileSync(join(work, file));
      for (const feat of parseSosi(bytes, file)) {
        if (feat.kind !== "KURVE" || feat.attrs.OBJTYPE !== "SenterlinjeVeg") continue;
        if (feat.coords.length < 2) continue;
        const names = routeNames(feat.attrs.VEGTYPE, feat.attrs.VEGNUMMER);
        roadCount++;
        if (names.length) namedCount++;
        yield {
          points: feat.coords,
          names,
          district,
          draw: drawClass(feat.attrs.VEGTYPE, feat.attrs.VEGKLASSE),
        };
      }
    }
  }

  const seenPlaces = new Set<string>();
  let placeCount = 0;

  function* localities(): Generator<Locality> {
    for (const file of placeFiles) {
      const m = file.match(/_(\d{4})stedsnavn\.sos$/);
      const komm = m?.[1] ?? "";
      const bytes = readFileSync(join(work, file));
      for (const feat of parseSosi(bytes, file)) {
        if (feat.kind !== "TEKST" || feat.attrs.OBJTYPE !== "Tekst") continue;
        const nt = feat.attrs.NAVNTYPE;
        if (!nt || !SETTLEMENT_NAVNTYPE.has(nt)) continue;
        const pt = feat.coords[0];
        if (!pt) continue;
        let name = "";
        let key = "";
        if (feat.attrs.SSR) {
          const parsed = parseSosiSsr(feat.attrs.SSR);
          name = parsed.name;
          key = parsed.id ? `ssr:${parsed.id}` : `${komm}:${name}`;
        } else if (feat.attrs.STRENG) {
          name = feat.attrs.STRENG.trim();
          key = `${komm}:${name}`;
        }
        if (!name || seenPlaces.has(key)) continue;
        seenPlaces.add(key);
        placeCount++;
        yield {
          kind: "place",
          state: "NO",
          county: komm,
          code: String(placeCount),
          name,
          lon: pt[0],
          lat: pt[1],
        };
      }
    }
  }

  buildRegionalDisc(
    {
      region: "norway",
      year: 2006,
      volumeLabel: "Atlas NO 2006",
      supplier: "Kartverket N50 Kartdata Historiske Data 2006 (CC BY 4.0)",
    },
    records(),
    output,
    localities(),
  );
  console.log(
    JSON.stringify({
      municipalities: roadFiles.length,
      roads: roadCount,
      namedRoads: namedCount,
      places: placeCount,
    }),
  );
} finally {
  rmSync(work, { recursive: true, force: true });
}
