#!/usr/bin/env bun
// Generates apps/help/sdk-index.json — the unified API reference catalog the
// Help app's Reference section reads (apps/help/reference-catalog.ts): every
// public module of the SDK tree, each export and member in TypeScript and in
// Wren, built from the TypeScript source and the Wren bindings generator's IR
// by scripts/help-reference.ts.
//
// No build step runs in CI for the site itself. A `rebuild-catalogs` job on
// main (and wrench-integration) regenerates this file after merge — do not
// commit it from a PR. `bun run build:help-index` builds it for local use.
// The output is deterministic (sorted), so re-running on a clean tree
// produces no diff.

import { writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { buildReferenceCatalog } from "./help-reference.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "apps/help/sdk-index.json");

const catalog = buildReferenceCatalog(ROOT);
// Compact: the catalog is ~1.7 MB of text Help fetches on open, and nobody
// reads the JSON by hand (.oxfmtrc.json ignores it).
writeFileSync(OUT, JSON.stringify(catalog) + "\n");
const modules = catalog.areas.reduce((n, a) => n + a.modules.length, 0);
const classes = catalog.areas.reduce(
  (n, a) => n + a.modules.reduce((k, m) => k + m.classes.length, 0),
  0,
);
console.log(
  `Wrote ${relative(ROOT, OUT)} — ${String(modules)} modules, ${String(classes)} classes and types across ${String(catalog.areas.length)} areas.`,
);
