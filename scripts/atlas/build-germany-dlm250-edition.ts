// bun scripts/atlas/build-germany-dlm250-edition.ts <dlm250_ebenen_dir|dlm250.zip> <output.iso> [year]
// Builds a routable national Atlas disc for Germany from BKG's DLM250
// (Digitales Landschaftsmodell 1:250 000, dl-de/by-2-0):
//   - ver02_l.shp (OBA=3101 operational roads: Bundesautobahn, Bundesstraße,
//     Landesstraße/Staatsstraße, Kreisstraße, and connecting roads)
//   - geb06_f.shp + geb02_f.shp (inhabited municipalities with Bundesland & EWZ)
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  createReadStream,
  existsSync,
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

/** Map ATKIS DLM250 Widmung (WDM) to Atlas draw + routing classes. */
export function dlm250RoadClass(wdm: number): {
  draw: "P" | "S" | "A" | "L";
  routingClass: "A1" | "A2" | "A3" | "A4";
} {
  if (wdm === 1301) return { draw: "P", routingClass: "A1" };
  if (wdm === 1303) return { draw: "S", routingClass: "A2" };
  if (wdm === 1305) return { draw: "A", routingClass: "A3" };
  return { draw: "L", routingClass: "A4" };
}

/** Parse ATKIS KN/GN designations, placing German highway numbers before E-routes. */
export function parseDlm250RouteNames(kn: string | null, gn: string | null): string[] {
  const national: string[] = [];
  const euro: string[] = [];
  const other: string[] = [];
  const seen = new Set<string>();
  if (kn) {
    for (const rawPart of kn.split(/[:;]/)) {
      const part = rawPart.trim();
      if (!part || part === "NNNN" || seen.has(part)) continue;
      seen.add(part);
      if (/^E\d+/.test(part)) euro.push(part);
      else national.push(part);
    }
  }
  if (gn) {
    const name = gn.trim();
    if (name && name !== "NNNN" && !seen.has(name)) {
      seen.add(name);
      other.push(name);
    }
  }
  return [...national, ...euro, ...other];
}

function findEbenenDir(root: string): string {
  if (existsSync(join(root, "ver02_l.shp"))) return root;
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const found = findEbenenDir(join(root, entry.name));
    if (found) return found;
  }
  return "";
}

if (import.meta.main) {
  const [inputPath, output, yearArg] = process.argv.slice(2);
  if (!inputPath || !output) {
    throw new Error(
      "Usage: bun scripts/atlas/build-germany-dlm250-edition.ts <dlm250_ebenen_dir|dlm250.zip> <output.iso> [year]",
    );
  }
  const year = yearArg ? Number(yearArg) : 2007;
  if (!Number.isInteger(year) || year < 1990 || year > 2100) {
    throw new Error(`Invalid year: ${String(yearArg)}`);
  }

  const work = mkdtempSync(join(tmpdir(), "atlas-germany-dlm250-"));
  try {
    let ebenenDir = inputPath;
    if (!statSync(inputPath).isDirectory()) {
      const unpack = join(work, "unpack");
      execFileSync("unzip", [
        "-q",
        inputPath,
        "*ver02_l.*",
        "*geb02_f.*",
        "*geb06_f.*",
        "-d",
        unpack,
      ]);
      ebenenDir = findEbenenDir(unpack);
      if (!ebenenDir) throw new Error("Could not find ver02_l.shp in " + inputPath);
    }

    const decoded = join(work, "decoded");
    const decoder = fileURLToPath(new URL("./germany/decode-dlm250.py", import.meta.url));
    execFileSync(
      "uv",
      [
        "run",
        "--with",
        "pyogrio",
        "--with",
        "pyproj",
        "--with",
        "shapely",
        "python3",
        decoder,
        ebenenDir,
        decoded,
      ],
      { stdio: "inherit" },
    );

    const roads: unknown[] = [];
    const rl = createInterface({
      input: createReadStream(join(decoded, "roads.ndjson"), { encoding: "utf8" }),
    });
    for await (const line of rl) {
      if (line.length > 0) roads.push(JSON.parse(line) as unknown);
    }
    const places = JSON.parse(readFileSync(join(decoded, "places.json"), "utf8")) as Locality[];
    const stats = JSON.parse(readFileSync(join(decoded, "stats.json"), "utf8")) as Record<
      string,
      unknown
    >;

    buildRegionalDisc(
      {
        region: "germany",
        year,
        volumeLabel: `Atlas DE ${String(year)}`,
        supplier: `BKG DLM250 ${String(year)} (dl-de/by-2-0)`,
        routable: true,
      },
      roads,
      output,
      places,
    );

    const bytes = statSync(output).size;
    const sha256 = createHash("sha256").update(readFileSync(output)).digest("hex");
    writeFileSync(
      `${output}.json`,
      JSON.stringify({ bytes, sha256, counts: stats }, null, 2) + "\n",
    );
    console.log(JSON.stringify({ output, bytes, sha256, ...stats }));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
