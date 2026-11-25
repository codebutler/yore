/**
 * Prints the region split for PROTOCOL.md (between its BEGIN/END regions
 * markers) from entities.json:
 *
 *   bun research/world-census/print-regions.ts
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Entity } from "./types.ts";

const HERE = dirname(new URL(import.meta.url).pathname);
const { entities } = JSON.parse(readFileSync(join(HERE, "entities.json"), "utf8")) as {
  entities: Entity[];
};

const REGIONS: [string, string][] = [
  ["nam-car", "North America & Caribbean"],
  ["latam", "Latin America"],
  ["w-europe", "Western Europe"],
  ["nc-europe", "Northern & Central Europe"],
  ["e-europe", "Balkans & former USSR"],
  ["mena", "Middle East & North Africa"],
  ["africa-wc", "West & Central Africa"],
  ["africa-es", "East & Southern Africa"],
  ["asia", "Asia"],
  ["oceania", "Oceania"],
];

const lines: string[] = [];
lines.push(
  "| Region | Id | Entities | Sovereign | Other | Weight | Languages (entities) |",
  "|---|---|---:|---:|---:|---:|---|",
);
for (const [id, name] of REGIONS) {
  const list = entities.filter((e) => e.region === id);
  const langs = new Map<string, number>();
  for (const e of list) for (const l of e.langs) langs.set(l, (langs.get(l) ?? 0) + 1);
  const sov = list.filter((e) => e.statusInRange.includes("sovereign")).length;
  const w = list.reduce((a, e) => a + e.weight, 0);
  lines.push(
    `| ${name} | \`${id}\` | ${list.length} | ${sov} | ${list.length - sov} | ${w.toFixed(1)} | ${[
      ...langs,
    ]
      .sort((a, b) => b[1] - a[1])
      .map(([l, n]) => `${l} (${n})`)
      .join(", ")} |`,
  );
}
lines.push("");
for (const [id, name] of REGIONS) {
  const list = entities.filter((e) => e.region === id).sort((a, b) => a.name.localeCompare(b.name));
  lines.push(
    `**${name}** (\`${id}\`, ${list.length}): ${list.map((e) => `\`${e.id}\` ${e.name}`).join(", ")}.`,
    "",
  );
}
console.log(lines.join("\n"));
