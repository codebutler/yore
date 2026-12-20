// bun scripts/atlas/build-canada-vmap1-edition.ts <vmap1_shp_dir> <output.iso>
// Builds the Canada 1997 1:250,000 road edition (`atlas-canada-1997`) from
// NRCan's 24 VMap Level 1 shapefile libraries (Open Government Licence – Canada).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  createReadStream,
  mkdtempSync,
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

/** Map VMap1 RTT code to Atlas draw class. */
export function vmap1DrawClass(rtt: number | null): "P" | "S" | "L" {
  if (rtt === 15 || rtt === 13) return "P";
  if (rtt === 14) return "S";
  return "L";
}

if (import.meta.main) {
  const [vmap1Dir, output] = process.argv.slice(2);
  if (!vmap1Dir || !output) {
    throw new Error(
      "Usage: bun scripts/atlas/build-canada-vmap1-edition.ts <vmap1_shp_dir> <output.iso>",
    );
  }
  const work = mkdtempSync(join(tmpdir(), "atlas-canada-vmap1-"));
  try {
    const decoder = fileURLToPath(new URL("./canada/decode-vmap1.py", import.meta.url));
    execFileSync(
      "uv",
      ["run", "--with", "pyogrio", "--with", "shapely", "python3", decoder, vmap1Dir, work],
      { stdio: "inherit" },
    );

    const roads: unknown[] = [];
    const rl = createInterface({
      input: createReadStream(join(work, "roads.ndjson"), { encoding: "utf8" }),
    });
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
        region: "canada",
        year: 1997,
        volumeLabel: "Atlas CA 1997",
        supplier: "NRCan VMap Level 1 (1:250,000, Open Government Licence – Canada)",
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
