// bun scripts/atlas/build-groads-edition.ts <groads_dir> <geonames_allCountries_zip> <output.iso>
// Builds the World c. 2005 global transport disc (`atlas-world-2005`) from
// SEDAC/CIESIN Global Roads Open Access Data Set (gROADS) v1 (CC BY 4.0) and
// GeoNames populated places (CC BY 4.0), tiled into transport.pmtiles via tippecanoe.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { writeIsoReplacing } from "./tiger/iso-out.mjs";

/** Map gROADS v1 FCLASS (1..6, 0=unspecified) to Atlas (cls, minzoom). */
export function classifyGroads(fclass: number): { cls: "P" | "S" | "O"; minzoom: number } {
  if (fclass === 1 || fclass === 2) return { cls: "P", minzoom: 3 };
  if (fclass === 3) return { cls: "S", minzoom: 5 };
  if (fclass === 0 || fclass === 4) return { cls: "O", minzoom: 6 };
  return { cls: "O", minzoom: 8 };
}

if (import.meta.main) {
  const [groadsDir, geonamesZip, output] = process.argv.slice(2);
  if (!groadsDir || !geonamesZip || !output) {
    throw new Error(
      "Usage: bun scripts/atlas/build-groads-edition.ts <groads_dir> <geonames_allCountries_zip> <output.iso>",
    );
  }
  const volumeLabel = "Atlas World 2005";
  const work = mkdtempSync(join(tmpdir(), "atlas-groads-"));
  try {
    const disc = join(work, "disc");
    mkdirSync(disc);
    const decoder = fileURLToPath(new URL("./groads/decode.py", import.meta.url));
    execFileSync(
      "uv",
      ["run", "--with", "pyogrio", "python3", decoder, groadsDir, geonamesZip, work],
      {
        stdio: "inherit",
      },
    );
    copyFileSync(join(work, "cities.json.gz"), join(disc, "cities.json.gz"));
    const stats = JSON.parse(readFileSync(join(work, "stats.json"), "utf8")) as Record<
      string,
      unknown
    >;

    execFileSync(
      "tippecanoe",
      [
        "-q",
        "--drop-rate=1",
        "-Z0",
        "-z8",
        "--no-feature-limit",
        "--no-tile-size-limit",
        "--coalesce",
        "-o",
        "disc/transport.pmtiles",
        "transport.jsonl",
      ],
      { stdio: "inherit", cwd: work, env: { ...process.env, TIPPECANOE_MAX_THREADS: "4" } },
    );

    writeFileSync(
      join(disc, "meta.json"),
      JSON.stringify({
        format: "transport",
        volumeLabel,
        bbox: [-180, -90, 180, 90],
        builtFrom: "CIESIN / ITOS gROADS v1 (CC BY 4.0) & GeoNames (CC BY 4.0)",
        counts: stats,
      }),
    );

    writeIsoReplacing({ volumeLabel, dir: disc, out: output });
    const image = readFileSync(output);
    const report = {
      bytes: image.length,
      sha256: createHash("sha256").update(image).digest("hex"),
      counts: stats,
    };
    writeFileSync(`${output}.json`, JSON.stringify(report, null, 2) + "\n");
    console.log(JSON.stringify({ output, ...report }));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
