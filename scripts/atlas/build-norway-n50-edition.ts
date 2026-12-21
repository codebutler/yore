// bun scripts/atlas/build-norway-n50-edition.ts <n50-sosi.zip|n50.gdb> <output.iso> [year]
// Builds a Norway 1:50,000 road edition from Kartverket's N50 Kartdata
// Historiske Data archives:
//   - 2006 SOSI zip (431 municipal *samferdsel.sos / *stedsnavn.sos files)
//   - 2007+ File Geodatabase (.gdb directory, decoded via norway/decode-fgdb.py)
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  createReadStream,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import type { Locality } from "../../apps/atlas/tiger/format.ts";
import { buildRegionalDisc } from "./regional.ts";
import { parseSosi, parseSosiSsr } from "./sosi.ts";

const SETTLEMENT_NAVNTYPE = new Set(["100", "101", "102", "104"]);

export function drawClass(
  vegType: string | undefined,
  vegKlasse: string | undefined,
): "P" | "S" | "A" | "L" | "O" {
  if (vegKlasse === "MA" || vegKlasse === "MB" || vegType === "E") return "P";
  if (vegType === "R") return "S";
  if (vegType === "F") return "A";
  if (vegType === "K") return "L";
  return "O";
}

export function routeNames(vegType: string | undefined, vegNummer: string | undefined): string[] {
  const num = vegNummer?.trim();
  if (!num) return [];
  if (vegType === "E") return [`E${num}`];
  if (vegType === "R") return [`Rv ${num}`];
  if (vegType === "F") return [`Fv ${num}`];
  return [];
}

function writeBuildReport(output: string, counts: Record<string, unknown>): void {
  const bytes = statSync(output).size;
  const sha256 = createHash("sha256").update(readFileSync(output)).digest("hex");
  writeFileSync(`${output}.json`, JSON.stringify({ bytes, sha256, counts }, null, 2) + "\n");
  console.log(JSON.stringify({ output, bytes, sha256, ...counts }));
}

async function buildFromFgdb(gdbPath: string, output: string, year: number): Promise<void> {
  const work = mkdtempSync(join(tmpdir(), "atlas-norway-fgdb-"));
  try {
    const decoder = fileURLToPath(new URL("./norway/decode-fgdb.py", import.meta.url));
    execFileSync(
      "uv",
      ["run", "--with", "pyogrio", "--with", "pyproj", "python3", decoder, gdbPath, work],
      { stdio: "inherit" },
    );
    const roadsPath = join(work, "roads.ndjson");
    const roads: unknown[] = [];
    const rl = createInterface({ input: createReadStream(roadsPath, { encoding: "utf8" }) });
    for await (const line of rl) {
      if (line.length > 0) roads.push(JSON.parse(line) as unknown);
    }
    const places = JSON.parse(readFileSync(join(work, "places.json"), "utf8")) as Locality[];
    const stats = JSON.parse(readFileSync(join(work, "stats.json"), "utf8")) as Record<
      string,
      unknown
    >;
    buildRegionalDisc(
      {
        region: "norway",
        year,
        volumeLabel: `Atlas NO ${String(year)}`,
        supplier: `Kartverket N50 Kartdata Historiske Data ${String(year)} (CC BY 4.0)`,
      },
      roads,
      output,
      places,
    );
    writeBuildReport(output, stats);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function buildFromSosiZip(zipPath: string, output: string, year: number): void {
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
        year,
        volumeLabel: `Atlas NO ${String(year)}`,
        supplier: `Kartverket N50 Kartdata Historiske Data ${String(year)} (CC BY 4.0)`,
      },
      records(),
      output,
      localities(),
    );
    writeBuildReport(output, {
      municipalities: roadFiles.length,
      roads: roadCount,
      namedRoads: namedCount,
      places: placeCount,
    });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const [inputPath, output, yearArg] = process.argv.slice(2);
  if (!inputPath || !output) {
    throw new Error("Expected <n50-sosi.zip|n50.gdb> <output.iso> [year]");
  }
  const isGdb = statSync(inputPath).isDirectory() || inputPath.endsWith(".gdb");
  const year = yearArg ? Number(yearArg) : isGdb ? 2007 : 2006;
  if (!Number.isInteger(year) || year < 1900 || year > 2100) {
    throw new Error(`Invalid year: ${String(yearArg)}`);
  }
  if (isGdb) {
    await buildFromFgdb(inputPath, output, year);
  } else {
    buildFromSosiZip(inputPath, output, year);
  }
}
