#!/usr/bin/env bun
// Gate: a workflow `paths:` filter must never match zero files.
//
// Why this exists (the bug it was written for): the four disc-rebuild
// workflows (atlas-data / atlas-terrain / atlas-vintage / omnia) auto-republish
// their disc when the shared ISO builder changes, via
//
//     paths: ["sdk/system/files/internal/iso-builder.js", …]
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
// The test is "does this pattern match at least one TRACKED file" — matched
// with Bun.Glob against `git ls-files`, the same universe GitHub draws a
// changed-file list from. It deliberately does NOT stat the filesystem:
//
//   * An earlier draft checked only a glob's fixed prefix (the part before the
//     first wildcard). That passes `js/vfs/*.js` whenever `sdk/system/files/internal/` still
//     exists — reproducing the exact silent under-trigger this gate is for,
//     one rename later. Matching real paths catches the file-level case too.
//   * Statting also validates absolute (`/etc/…`) or traversing (`../…`)
//     patterns against the runner's filesystem, so a filter that can never
//     match a repo-relative changed file would pass. Against a tracked-file
//     list those match nothing and fail, as they should.
//
// (Both refinements came from review on #909.)
//
// If a workflow legitimately names a path that isn't tracked, add it to
// ALLOWED below WITH a reason. Do not delete the check.

import { z } from "zod";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

const yamlObject = z.record(z.string(), z.unknown());
/** @param {unknown} value */
function objectFields(value) {
  const parsed = yamlObject.safeParse(value);
  return parsed.success ? parsed.data : null;
}

const WORKFLOW_DIR = ".github/workflows";

/** Patterns that intentionally match nothing. Every entry needs a reason. */
const ALLOWED = new Map([
  // Bun's binary lockfile. The repo is on the text `bun.lock`, but workflows
  // list both so the filters keep working either way if the format flips back.
  ["bun.lockb", "bun's binary lockfile — listed alongside the text bun.lock"],
]);

/** Every tracked path — the universe GitHub's changed-file list is drawn from. */
const tracked = execFileSync("git", ["ls-files", "-z"], { maxBuffer: 1 << 28 })
  .toString()
  .split("\0")
  .filter(Boolean);

/** Flatten a filter value, which may nest arrays via YAML aliases. */
/** @param {unknown} value @param {string[]} out @returns {string[]} */
function flatten(value, out = []) {
  if (Array.isArray(value)) {
    for (const v of value) flatten(v, out);
  } else if (typeof value === "string") {
    out.push(value);
  }
  return out;
}

/** Does `pattern` match any tracked path? Short-circuits on the first hit. */
/** @param {string} pattern */
function matchesAny(pattern) {
  let glob;
  try {
    glob = new Bun.Glob(pattern);
  } catch {
    return false; // an unparseable pattern matches nothing, which is the finding
  }
  for (const path of tracked) {
    if (glob.match(path)) return true;
  }
  return false;
}

const findings = [];

/** @param {string} file @param {string} where @param {string[]} patterns */
function checkPatterns(file, where, patterns) {
  for (const raw of patterns) {
    // dorny/paths-filter supports `!foo` negations; the path itself has to
    // exist either way for the rule to mean anything.
    const pattern = raw.startsWith("!") ? raw.slice(1) : raw;
    if (!pattern || ALLOWED.has(pattern)) continue;
    if (!matchesAny(pattern)) findings.push({ file, where, pattern });
  }
}

for (const name of readdirSync(WORKFLOW_DIR).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
  if (!name.endsWith(".yml") && !name.endsWith(".yaml")) continue;
  const file = join(WORKFLOW_DIR, name);
  let doc;
  try {
    doc = objectFields(Bun.YAML.parse(readFileSync(file, "utf8")));
  } catch (err) {
    findings.push({ file, where: "parse", pattern: String(err) });
    continue;
  }
  if (!doc) continue;

  // 1. on.<event>.paths / paths-ignore
  const on = doc.on ?? doc.true; // YAML 1.1 parsers can read `on:` as boolean
  if (on && typeof on === "object") {
    for (const [event, value] of Object.entries(on)) {
      const cfg = objectFields(value);
      if (!cfg) continue;
      for (const key of ["paths", "paths-ignore"]) {
        if (Array.isArray(cfg[key])) {
          checkPatterns(file, `on.${event}.${key}`, flatten(cfg[key]));
        }
      }
    }
  }

  // 2. dorny/paths-filter `with.filters`
  for (const [jobId, value] of Object.entries(objectFields(doc.jobs) ?? {})) {
    const job = objectFields(value);
    if (!job || !Array.isArray(job.steps)) continue;
    for (const value of job.steps) {
      const step = objectFields(value);
      if (!step || typeof step.uses !== "string" || !step.uses.includes("dorny/paths-filter"))
        continue;
      const filters = objectFields(step.with)?.filters;
      if (typeof filters !== "string") continue;
      let parsed;
      try {
        parsed = objectFields(Bun.YAML.parse(filters));
      } catch (err) {
        findings.push({ file, where: `jobs.${jobId} paths-filter`, pattern: String(err) });
        continue;
      }
      for (const [filterName, value] of Object.entries(parsed ?? {})) {
        checkPatterns(file, `jobs.${jobId} filters.${filterName}`, flatten(value));
      }
    }
  }
}

if (findings.length) {
  console.error("✗ workflow path filters that match no tracked file:\n");
  for (const f of findings) {
    console.error(`  ${f.file}\n    ${f.where}: ${f.pattern}`);
  }
  console.error(
    "\nA filter that matches nothing silently disables its trigger — the workflow\n" +
      "stays green while never firing. Fix the path (a rename is the usual cause),\n" +
      "or add it to ALLOWED in scripts/check-workflow-paths.mjs with a reason.",
  );
  process.exit(1);
}

console.log(`✓ workflow path filters all match tracked files (${String(tracked.length)} tracked)`);
