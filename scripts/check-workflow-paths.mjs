#!/usr/bin/env bun
// Gate: a workflow `paths:` filter must never name a file that doesn't exist.
//
// Why this exists (the bug it was written for): the four disc-rebuild
// workflows (atlas-data / atlas-terrain / atlas-vintage / omnia) auto-republish
// their disc when the shared ISO builder changes, via
//
//     paths: ["js/vfs/iso-builder.js", …]
//
// The 389-file mega-convert (#624) renamed that module to `iso-builder.ts`.
// Nothing failed. The workflows stayed green, the YAML stayed valid, and the
// trigger simply stopped matching anything — for four weeks a change to the
// ISO builder silently republished no disc at all. A path filter that matches
// nothing is indistinguishable from one that's merely quiet, which is exactly
// why it needs a gate instead of a reader noticing.
//
// What it checks, per `.github/workflows/*.yml`:
//   1. `on.<event>.paths` / `paths-ignore` entries.
//   2. `dorny/paths-filter` `with.filters` entries (the e2e job scoping) —
//      same rot, one layer down in a nested YAML string. Anchors/aliases
//      (`&shared` / `*shared`) are expanded by the parser and flattened here.
//
// For a literal path, the file or directory must exist. For a glob, the fixed
// prefix before the first wildcard segment must exist — so `js/apps/atlas/**`
// still catches an app rename, while `**/*.js` is (correctly) unconstrained.
//
// If a workflow legitimately names a path that isn't in the tree, add it to
// ALLOWED below WITH a reason. Do not delete the check.

import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const WORKFLOW_DIR = ".github/workflows";

/** Paths that intentionally don't exist. Every entry needs a reason. */
const ALLOWED = new Map([
  // Bun's binary lockfile. The repo is on the text `bun.lock`, but workflows
  // list both so the filters keep working either way if the format flips back.
  ["bun.lockb", "bun's binary lockfile — listed alongside the text bun.lock"],
]);

const WILDCARD = /[*?[\]]/;

/** The fixed prefix of a glob: everything before the first wildcard segment. */
function fixedPrefix(pattern) {
  const parts = pattern.split("/");
  const out = [];
  for (const part of parts) {
    if (WILDCARD.test(part)) break;
    out.push(part);
  }
  return out.join("/");
}

/** Flatten a filter value, which may nest arrays via YAML aliases. */
function flatten(value, out = []) {
  if (Array.isArray(value)) {
    for (const v of value) flatten(v, out);
  } else if (typeof value === "string") {
    out.push(value);
  }
  return out;
}

const findings = [];

/** @param {string} file @param {string} where @param {string[]} patterns */
function checkPatterns(file, where, patterns) {
  for (const raw of patterns) {
    // dorny/paths-filter supports `!foo` negations; the path itself is what
    // has to exist either way.
    const pattern = raw.startsWith("!") ? raw.slice(1) : raw;
    if (!pattern || ALLOWED.has(pattern)) continue;
    const target = WILDCARD.test(pattern) ? fixedPrefix(pattern) : pattern;
    if (!target) continue; // leading wildcard, e.g. `**/*.ts` — nothing to pin
    if (!existsSync(target)) {
      findings.push({ file, where, pattern, target });
    }
  }
}

for (const name of readdirSync(WORKFLOW_DIR).sort()) {
  if (!name.endsWith(".yml") && !name.endsWith(".yaml")) continue;
  const file = join(WORKFLOW_DIR, name);
  let doc;
  try {
    doc = Bun.YAML.parse(readFileSync(file, "utf8"));
  } catch (err) {
    findings.push({ file, where: "parse", pattern: String(err), target: "" });
    continue;
  }
  if (!doc || typeof doc !== "object") continue;

  // 1. on.<event>.paths / paths-ignore
  const on = doc.on ?? doc.true; // YAML 1.1 parsers can read `on:` as boolean
  if (on && typeof on === "object") {
    for (const [event, cfg] of Object.entries(on)) {
      if (!cfg || typeof cfg !== "object") continue;
      for (const key of ["paths", "paths-ignore"]) {
        if (Array.isArray(cfg[key])) {
          checkPatterns(file, `on.${event}.${key}`, flatten(cfg[key]));
        }
      }
    }
  }

  // 2. dorny/paths-filter `with.filters`
  for (const [jobId, job] of Object.entries(doc.jobs ?? {})) {
    for (const step of job?.steps ?? []) {
      if (!String(step?.uses ?? "").includes("dorny/paths-filter")) continue;
      const filters = step?.with?.filters;
      if (typeof filters !== "string") continue;
      let parsed;
      try {
        parsed = Bun.YAML.parse(filters);
      } catch (err) {
        findings.push({
          file,
          where: `jobs.${jobId} paths-filter`,
          pattern: String(err),
          target: "",
        });
        continue;
      }
      for (const [filterName, value] of Object.entries(parsed ?? {})) {
        checkPatterns(file, `jobs.${jobId} filters.${filterName}`, flatten(value));
      }
    }
  }
}

if (findings.length) {
  console.error("✗ workflow path filters reference files that do not exist:\n");
  for (const f of findings) {
    const via = f.target && f.target !== f.pattern ? `  (prefix: ${f.target})` : "";
    console.error(`  ${f.file}\n    ${f.where}: ${f.pattern}${via}`);
  }
  console.error(
    "\nA filter that matches nothing silently disables its trigger — the workflow\n" +
      "stays green while never firing. Fix the path (a rename is the usual cause),\n" +
      "or add it to ALLOWED in scripts/check-workflow-paths.mjs with a reason.",
  );
  process.exit(1);
}

console.log("✓ workflow path filters all resolve");
