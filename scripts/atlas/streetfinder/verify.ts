// bun scripts/atlas/streetfinder/verify.ts <extracted-disc>/MAPDATA [...]
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readMap, readMnt, verifyIndex } from "./read.ts";

const roots = process.argv.slice(2);
if (!roots.length) throw new Error("Pass one or more extracted map directories");
for (const root of roots) {
  const totals: Record<string, number> = {};
  const paths = readdirSync(root, { recursive: true, encoding: "utf8" });
  const originalCase = new Map(paths.map((file) => [file.toLowerCase(), file]));
  const maps = paths.filter((f) => /\.(?:map|mnt)$/i.test(f)).sort();
  if (!maps.length) throw new Error("No MAP or MNT files in " + root);
  let rejected = 0;
  for (const file of maps) {
    const stem = file.slice(0, -4);
    let member = file;
    try {
      const packed = file.toLowerCase().endsWith(".mnt");
      const counts = packed
        ? readMnt(readFileSync(join(root, file)))
        : readMap(
            readFileSync(join(root, file)),
            readFileSync(
              join(root, originalCase.get(stem.toLowerCase() + ".ann") ?? stem + ".ANN"),
            ),
          );
      for (const [k, v] of Object.entries(counts)) totals[k] = (totals[k] ?? 0) + v;
      member = originalCase.get(stem.toLowerCase() + ".idx") ?? stem + ".IDX";
      totals.idxPages = (totals.idxPages ?? 0) + verifyIndex(readFileSync(join(root, member)));
    } catch (cause) {
      console.error(member, String(cause));
      rejected++;
      process.exitCode = 1;
    }
  }
  console.log(root, maps.length, rejected, totals);
}
