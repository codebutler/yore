// Compare two California corridors with the independent FHWA 1995 highway network.
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { strict as assert } from "node:assert";
import { readMemberFiles } from "../nhpn/load.mjs";
import { readNhpnLinks } from "../nhpn/read.ts";
import { nhpnSource } from "../nhpn/sources.ts";
import { readMap } from "./read.ts";

const [stem, zip] = process.argv.slice(2);
if (!stem || !zip) throw new Error("Pass the ANA_CA file stem and the 1995 NHPN member zip");
const source = nhpnSource(1995);
assert.equal(createHash("sha256").update(readFileSync(zip)).digest("hex"), source.sha256);
const links = readNhpnLinks(await readMemberFiles(zip, source), source.layout, "1995 NHPN");
const checks = [
  { name: "PACIFIC COAST HWY", sign: "S1" },
  { name: "405 NB", sign: "I405" },
  { name: "405 SB", sign: "I405" },
];
for (const { name, sign } of checks) {
  const segments = links
    .filter((l) => l.state === "06" && l.signs.includes(sign))
    .flatMap((link) =>
      link.line.slice(1).map((b, i) => {
        const a = link.line[i];
        assert.ok(a, "missing segment start");
        return { a, b };
      }),
    )
    .filter(
      ({ a, b }) =>
        Math.max(a[0], b[0]) > -119 &&
        Math.min(a[0], b[0]) < -117 &&
        Math.max(a[1], b[1]) > 33 &&
        Math.min(a[1], b[1]) < 34.5,
    );
  assert.ok(segments.length);
  const distances: number[] = [];
  readMap(readFileSync(stem + ".MAP"), readFileSync(stem + ".ANN"), (label, x, y) => {
    if (label.trim() !== name) return;
    const k = 111195 * Math.cos((y * Math.PI) / 180);
    let best = Infinity;
    for (const { a, b } of segments) {
      const ax = (a[0] - x) * k,
        ay = (a[1] - y) * 111195,
        dx = (b[0] - a[0]) * k,
        dy = (b[1] - a[1]) * 111195;
      const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy)));
      best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
    }
    distances.push(best);
  });
  assert.ok(distances.length);
  distances.sort((a, b) => a - b);
  console.log(
    name,
    sign,
    distances.length,
    "vertices, metres p50/p90",
    distances[Math.floor(distances.length * 0.5)],
    distances[Math.floor(distances.length * 0.9)],
  );
}
