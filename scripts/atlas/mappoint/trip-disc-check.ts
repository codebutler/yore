// Verify the native end IDs against the geometry Atlas actually opens.
// bun scripts/atlas/mappoint/trip-disc-check.ts atlas-1997-trip.iso
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { tigerMeta } from "../../../apps/atlas/editions.ts";
import { chainId } from "../../../apps/atlas/tiger/codec.ts";
import { openStreetStore } from "../../../apps/atlas/tiger/streets.ts";
import { isoMeta, isoReader } from "../tiger/iso-files.ts";

const path = process.argv[2];
if (!path) throw new Error("expected ISO path");
const file = await isoReader(readFileSync(path));
const meta = tigerMeta(isoMeta(file));
if (!meta || meta.graph !== null) throw new Error("expected a display-only street disc");
const store = await openStreetStore(new Blob([file(meta.streets).slice()]), meta.classes);
const source = gunzipSync(file("/trip-links.tsv.gz")).toString().trimEnd().split("\n");
if (source.shift() !== "chain\tfrom\tto\tclass\tlength\tfactor\tflags")
  throw new Error("unexpected link table");
const links = new Map<number, [string, string]>();
for (const row of source) {
  const [chain, from, to] = row.split("\t");
  const id = Number(chain);
  if (!from || !to || !Number.isSafeInteger(id) || links.has(id))
    throw new Error("invalid chain " + String(chain));
  links.set(id, [from, to]);
}
const nodes = new Map<string, string>();
const states = new Map<string, number>();
let named = 0;
for (let t = 0; t < store.tiles; t++) {
  if (!store.entry(t).chains) continue;
  const geom = await store.geometry(t);
  const names = await store.names(t);
  for (let i = 0; i < names.primary.length; i++) {
    const id = chainId(t, i);
    const ends = links.get(id);
    if (!ends || !links.delete(id)) throw new Error("missing chain " + String(id));
    const first = geom.starts[i],
      next = geom.starts[i + 1],
      state = names.state[i];
    if (first === undefined || next === undefined || !state || next - first < 2)
      throw new Error("invalid geometry or state");
    if (names.primary[i]) named++;
    for (const [node, point] of [
      [ends[0], first],
      [ends[1], next - 1],
    ] as const) {
      const coord = String(geom.coords[point * 2]) + "," + String(geom.coords[point * 2 + 1]);
      if (nodes.has(node) && nodes.get(node) !== coord)
        throw new Error("inconsistent endpoint " + node);
      nodes.set(node, coord);
    }
    states.set(state, 1 + (states.get(state) ?? 0));
  }
}
if (links.size || states.size !== meta.states.length || meta.states.some((s) => !states.has(s)))
  throw new Error("street and graph coverage differ");
console.log(
  JSON.stringify(
    {
      roads: source.length,
      named,
      nodes: nodes.size,
      states: Object.fromEntries([...states].sort(([a], [b]) => a.localeCompare(b))),
    },
    null,
    2,
  ),
);
