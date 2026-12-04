// Compare two California corridors with the independent FHWA 1995 highway network.
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { strict as assert } from "node:assert";
import { readMemberFiles } from "../nhpn/load.mjs";
import { readNhpnLinks } from "../nhpn/read.ts";
import { nhpnSource } from "../nhpn/sources.ts";
import { readRecords } from "../tiger/reader.ts";
import { readMap } from "./read.ts";

const [stem, zip] = process.argv.slice(2);
if (!stem || !zip)
  throw new Error(
    "Pass the ANA_CA stem or a 1999 Census county RT1 file, then the 1995 NHPN member zip",
  );
const source = nhpnSource(1995);
assert.equal(createHash("sha256").update(readFileSync(zip)).digest("hex"), source.sha256);
const links = readNhpnLinks(await readMemberFiles(zip, source), source.layout, "1995 NHPN");
const checks = [
  { name: "PACIFIC COAST HWY", sign: "S1" },
  { name: "405 NB", sign: "I405" },
  { name: "405 SB", sign: "I405" },
];
// A reference-only control checks whether the PCH name and S1 sign agree
// between period public sources, independently of the Etak coordinate decoder.
const county = /\.rt1$/i.test(stem);
for (const { name, sign } of county ? checks.slice(0, 1) : checks) {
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
        Math.max(a[0], b[0]) > (county ? -120 : -119) &&
        Math.min(a[0], b[0]) < (county ? -116 : -117) &&
        Math.max(a[1], b[1]) > (county ? 32 : 33) &&
        Math.min(a[1], b[1]) < (county ? 35 : 34.5),
    );
  assert.ok(segments.length);
  const distances: number[] = [];
  function measure(x: number, y: number) {
    const k = 111195 * Math.cos((y * Math.PI) / 180);
    let best = Infinity;
    for (const { a, b } of segments) {
      const ax = (a[0] - x) * k,
        ay = (a[1] - y) * 111195,
        dx = (b[0] - a[0]) * k,
        dy = (b[1] - a[1]) * 111195;
      const length2 = dx * dx + dy * dy;
      const t = length2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / length2)) : 0;
      best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
    }
    distances.push(best);
  }
  if (county) {
    for (const road of readRecords(readFileSync(stem, "latin1"), "1", 1999, stem)) {
      if (!road.cfcc.startsWith("A") || [road.name, road.type].join(" ").toUpperCase() !== name)
        continue;
      for (const [x, y] of [road.from, road.to]) measure(x / 1e6, y / 1e6);
    }
  } else {
    readMap(readFileSync(stem + ".MAP"), readFileSync(stem + ".ANN"), (label, x, y) => {
      if (label.trim() === name) measure(x, y);
    });
    assert.ok(distances.length);
  }
  distances.sort((a, b) => a - b);
  console.log(
    name,
    sign,
    distances.length,
    county ? "Census endpoints, metres p50/p90" : "vertices, metres p50/p90",
    distances[Math.floor(distances.length * 0.5)] ?? null,
    distances[Math.floor(distances.length * 0.9)] ?? null,
  );
}
