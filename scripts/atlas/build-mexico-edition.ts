// bun scripts/atlas/build-mexico-edition.ts YEAR CATALOG CACHE OUTPUT.iso [SHEET ...]
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { buildRegionalDisc } from "./regional.ts";
import type { Locality } from "../../apps/atlas/tiger/format.ts";

const [year, catalog, cache, output, ...sheets] = process.argv.slice(2);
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
      ...sheets,
    ],
    { stdio: "inherit" },
  );
  function* records() {
    for (const file of readdirSync(work)
      .filter((name) => name.endsWith(".ndjson"))
      .sort()) {
      for (const line of readFileSync(join(work, file), "utf8").split("\n"))
        if (line) yield JSON.parse(line) as unknown;
    }
  }
  buildRegionalDisc(
    {
      region: "mexico",
      year: Number(year),
      sourceMetadata: join(work, "sources"),
      volumeLabel: "Atlas MX " + year,
      supplier:
        "Fuente: INEGI, Conjunto de datos vectoriales de información topográfica. " +
        readFileSync(join(work, "sheets.txt"), "utf8") +
        ". Atlas reprojected and classified the lines.",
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
    JSON.stringify({ bytes: file.size, sha256: hash.digest("hex") }) + "\n",
  );
} finally {
  rmSync(work, { recursive: true, force: true });
}
