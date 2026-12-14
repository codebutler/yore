// bun scripts/atlas/build-rnf-edition.ts YEAR decoded-directory output.iso
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Locality } from "../../apps/atlas/tiger/format.ts";
import { buildRegionalDisc } from "./regional.ts";

const [year, dir, output] = process.argv.slice(2);
if (!year || !["2001", "2005", "2006", "2007"].includes(year) || !dir || !output)
  throw new Error("Expected 2001/2005/2006/2007, decoded RNF directory, and output ISO");
const read = (name: string) => readFileSync(join(dir, name), "utf8");
const meta = JSON.parse(read("sources/edition.json")) as { year: string };
if (meta.year !== year) throw new Error("RNF reference year differs from requested edition");
const batches = Number(read("count"));
const measureRouting = process.argv.includes("--measure-routing");
function* roads() {
  for (let i = 0; i < batches; i++) {
    const batch = JSON.parse(read("roads-" + String(i) + ".json")) as {
      routingClass: string | null;
    }[];
    for (const road of batch) {
      if (!measureRouting) road.routingClass = null;
      yield road;
    }
  }
}
buildRegionalDisc(
  {
    region: "canada",
    year: Number(year),
    supplier:
      "Statistics Canada, Road Network File " + year + " and 2006 Census geographic attributes",
    volumeLabel: "Atlas CA " + year,
    routable: measureRouting,
    sourceMetadata: join(dir, "sources"),
  },
  roads(),
  output,
  JSON.parse(read("places.json")) as Locality[],
);
