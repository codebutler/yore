import { createHash } from "node:crypto";
import { createInterface } from "node:readline";
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync, renameSync } from "node:fs";
import { basename, join } from "node:path";
import { deflateRawSync, gzipSync } from "node:zlib";
import { historyWriter, type HistoryFeature } from "../../apps/atlas/history/format.ts";
import { buildIso } from "../lib/iso-builder.ts";

const [mirror, part, out] = process.argv.slice(2);
if (!mirror || !out || !["combined", "boundaries", "transport"].includes(part ?? ""))
  throw new Error(
    "usage: bun scripts/atlas/build-japan-history.ts MIRROR combined|boundaries|transport OUT.iso",
  );
const pins = readFileSync(join(import.meta.dir, "mlit/releases.sha256"), "utf8")
  .trim()
  .split("\n");
const inputs: Record<string, string> = {};
const counts: Record<string, number> = {};
async function* features(dir: string): AsyncGenerator<HistoryFeature> {
  const groups = new Map<string, string[]>();
  for (const row of pins) {
    const [hash, release] = row.split("  ");
    const name = basename(release ?? "");
    if (!name || !hash) throw new Error("Invalid MLIT release pin");
    if (part !== "combined" && (part === "boundaries") !== name.startsWith("N03")) continue;
    const path = join(dir, name);
    if (createHash("sha256").update(readFileSync(path)).digest("hex") !== hash)
      throw new Error(`MLIT archive differs from release pin: ${name}`);
    inputs[name] = hash;
    const key = /^N03-\d+_(\d{2})_GML\.zip$/.exec(name)?.[1] ?? name;
    const group = groups.get(key) ?? [];
    group.push(path);
    groups.set(key, group);
  }
  for (const paths of groups.values()) {
    const child = spawn("python3", [join(import.meta.dir, "mlit/read.py"), ...paths], {
      stdio: ["ignore", "pipe", "inherit"],
    });
    const exit = new Promise<number | null>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });
    for await (const line of createInterface({ input: child.stdout })) {
      const f = JSON.parse(line) as HistoryFeature;
      counts[f.layer] = (counts[f.layer] ?? 0) + 1;
      yield f;
    }
    if ((await exit) !== 0) throw new Error("MLIT reader failed for " + paths.join(", "));
  }
}
const writer = historyWriter(deflateRawSync);
for await (const feature of features(mirror)) writer.add(feature);
const bin = writer.finish();
const history = { file: "history.bin", places: "places.json.gz", layers: Object.keys(counts) };
const iso = buildIso({
  volumeLabel: "Atlas Japan",
  joliet: true,
  rockRidge: true,
  files: {
    "/history.bin": bin,
    "/places.json.gz": gzipSync("[]"),
    "/meta.json": gzipSync(JSON.stringify({ format: "history", history })),
    "/Sources.txt": readFileSync(join(import.meta.dir, "mlit/README.md")),
  },
});
writeFileSync(out + ".tmp", iso);
writeFileSync(
  out + ".json.tmp",
  JSON.stringify(
    {
      part,
      bytes: iso.length,
      sha256: createHash("sha256").update(iso).digest("hex"),
      counts,
      inputs,
    },
    null,
    2,
  ) + "\n",
);
renameSync(out + ".json.tmp", out + ".json");
renameSync(out + ".tmp", out);
