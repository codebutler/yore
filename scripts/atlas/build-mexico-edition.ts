// bun scripts/atlas/build-mexico-edition.ts YEAR CATALOG CACHE OUTPUT.iso [SHEET ...]
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { buildRegionalDisc } from "./regional.ts";
import type { Locality } from "../../apps/atlas/tiger/format.ts";

const [year, catalog, cache, output, ...options] = process.argv.slice(2);
const urbanLabels = options.includes("--urban-labels");
const sheets = options.filter((arg) => arg !== "--urban-labels");
if (urbanLabels && (sheets.length || Number(year) < 2005))
  throw new Error("Urban label study requires a national edition from 2005 onward");
if (!year || !catalog || !cache || !output)
  throw new Error("Expected YEAR CATALOG CACHE OUTPUT.iso [SHEET ...]");
const work = mkdtempSync(join(tmpdir(), "atlas-mexico-"));
try {
  execFileSync(
    "python3",
    [
      "-B",
      fileURLToPath(new URL("./inegi/decode.py", import.meta.url)),
      year,
      catalog,
      cache,
      work,
      ...options,
    ],
    { stdio: "inherit" },
  );
  function* records() {
    for (const file of JSON.parse(
      readFileSync(join(work, "road-files.json"), "utf8"),
    ) as string[]) {
      for (const line of readFileSync(file, "utf8").split("\n")) {
        if (!line) continue;
        const row = JSON.parse(line) as { district: string; town?: string };
        // Six products span two frames. Preserve INEGI's printed key in Find
        // while using a filesystem-safe district ID for the street index.
        if (/^[A-Z]\d\d[A-Z]\d\d, [A-Z]\d\d[A-Z]\d\d$/.test(row.district)) {
          row.town = row.district;
          row.district = row.district.replace(", ", "_");
        }
        yield row;
      }
    }
  }
  buildRegionalDisc(
    {
      region: sheets.length ? "mexico" : "mexico-national",
      ...(existsSync(join(work, "boundaries.pmtiles"))
        ? { boundaries: join(work, "boundaries.pmtiles") }
        : {}),
      year: Number(year),
      sourceMetadata: join(work, "sources"),
      ...(existsSync(join(work, "rail.pmtiles")) ? { railTiles: join(work, "rail.pmtiles") } : {}),
      ...(existsSync(join(work, "annotations.pmtiles"))
        ? { annotationTiles: join(work, "annotations.pmtiles") }
        : {}),
      volumeLabel: (sheets.length ? "Atlas MX " : "Atlas MXN ") + year,
      supplier:
        "Fuente: INEGI, Conjunto de datos vectoriales de información topográfica. " +
        readFileSync(join(work, "sheets.txt"), "utf8") +
        (sheets.length
          ? ". Atlas reprojected and classified the lines."
          : ". Atlas selected and reprojected the features, classified road lines and tiled overlays for display."),
    },
    records(),
    output,
    JSON.parse(readFileSync(join(work, "places.json"), "utf8")) as Locality[],
  );
  const hash = createHash("sha256");
  const file = Bun.file(output);
  for await (const chunk of file.stream()) hash.update(chunk);
  writeFileSync(
    output + ".json",
    JSON.stringify({
      bytes: file.size,
      sha256: hash.digest("hex"),
      ...(!sheets.length && {
        sheetCoverage: JSON.parse(readFileSync(join(work, "coverage.json"), "utf8")) as unknown,
      }),
    }) + "\n",
  );
} finally {
  rmSync(work, { recursive: true, force: true });
}
