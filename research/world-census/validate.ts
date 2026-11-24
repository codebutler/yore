/**
 * Checks findings files against the schema (schema.ts).
 *
 *   bun research/world-census/validate.ts                 # every file
 *   bun research/world-census/validate.ts 220-FRA x-HKG   # just these entities
 *
 * Exits 1 when any file is invalid, or (whole-tree run) when an entity has
 * no findings file or a file names no entity.
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { validateFindings } from "./schema.ts";
import type { Entity } from "./types.ts";

const HERE = dirname(new URL(import.meta.url).pathname);
const FINDINGS = join(HERE, "findings");
const entities = new Map(
  (
    JSON.parse(readFileSync(join(HERE, "entities.json"), "utf8")) as { entities: Entity[] }
  ).entities.map((e) => [e.id, e]),
);

const only = process.argv.slice(2).map((a) => a.replace(/\.json$/, "").replace(/^.*\//, ""));
const files = only.length
  ? only.map((id) => `${id}.json`)
  : readdirSync(FINDINGS).filter((f) => f.endsWith(".json"));

const errors: string[] = [];
const byStatus = new Map<string, number>();
for (const name of files) {
  const path = join(FINDINGS, name);
  if (!existsSync(path)) {
    errors.push(`${name}: no such findings file`);
    continue;
  }
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    errors.push(`${name}: not valid JSON (${(e as Error).message})`);
    continue;
  }
  errors.push(...validateFindings(json, name, entities));
  const status = (json as { status?: string }).status ?? "?";
  byStatus.set(status, (byStatus.get(status) ?? 0) + 1);
}
if (!only.length) {
  const present = new Set(files.map((f) => f.replace(/\.json$/, "")));
  for (const id of entities.keys())
    if (!present.has(id)) errors.push(`${id}: entity has no findings file`);
}

if (errors.length) {
  console.error(errors.join("\n"));
  console.error(`\n${errors.length} problem(s) in ${files.length} file(s).`);
  process.exit(1);
}
console.log(
  `${files.length} file(s) valid. ${[...byStatus].map(([s, n]) => `${s}: ${n}`).join(", ")}`,
);
