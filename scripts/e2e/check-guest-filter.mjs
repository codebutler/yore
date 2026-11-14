#!/usr/bin/env bun
// Regression check for .github/workflows/e2e.yml's `guest` paths-filter.
//
// paths-filter's default predicate (`some`) treats `!foo` as "match every file
// that isn't foo". A guest filter that included `!shell/tray/yorenet.ts` therefore
// matched blog/docs/CSS and ran the Machines emulator suite on every PR.
// This script parses the guest rules out of e2e.yml and asserts:
//   1. no `!` negation rules (unless someone later opts into some-with-excludes)
//   2. known unrelated paths do NOT match
//   3. known fabric / machines paths DO match
//   4. every path in those two lists exists — a probe that names a deleted
//      or moved file "passes" as a non-match forever, which is how this
//      check went red on a rename nobody could see (#940 deleted
//      guest-connect*.ts; the lists kept naming them)
//
// Run: bun scripts/e2e/check-guest-filter.mjs

import { existsSync, readFileSync } from "node:fs";
import { minimatch } from "./lib/minimatch-lite.mjs";

const yml = readFileSync(new URL("../../.github/workflows/e2e.yml", import.meta.url), "utf8");

/** Pull shared + guest path rules from the embedded paths-filter YAML. */
export function parseGuestRules(src = yml) {
  const filtersIdx = src.indexOf("filters: |");
  if (filtersIdx < 0) throw new Error("e2e.yml: no filters: | block");
  const block = src.slice(filtersIdx);

  // Resolve the YAML anchor `shared: &shared` — guest includes it via `*shared`.
  const shared = [];
  const sharedStart = block.search(/^\s+shared:\s*&shared\s*$/m);
  if (sharedStart < 0) throw new Error("e2e.yml: no shared: &shared anchor");
  for (const line of block.slice(sharedStart).split("\n").slice(1)) {
    if (/^\s+\w+:/.test(line) && !/^\s+-\s+/.test(line)) break;
    const m = line.match(/^\s+-\s+'([^']+)'\s*$/);
    if (m) shared.push(m[1]);
  }

  const guestIdx = block.search(/^\s+guest:\s*$/m);
  if (guestIdx < 0) throw new Error("e2e.yml: no guest: filter");
  const rules = [...shared];
  for (const line of block.slice(guestIdx).split("\n").slice(1)) {
    if (/^\s+wine:\s*$/.test(line)) break;
    if (/^\s+-\s+\*shared\s*$/.test(line)) continue; // already expanded
    const m = line.match(/^\s+-\s+'([^']+)'\s*$/);
    if (m) rules.push(m[1]);
  }
  if (!rules.length) throw new Error("e2e.yml: guest filter has no path rules");
  return rules;
}

/** Default paths-filter `some` predicate: any rule matches (incl. bare `!`). */
/** @param {string} path @param {string[]} rules */
export function matchesSome(path, rules) {
  return rules.some((rule) => {
    if (rule.startsWith("!")) {
      // Footgun under `some`: negated rule matches everything that does NOT
      // match the inner pattern — i.e. almost the whole diff.
      return !minimatch(path, rule.slice(1));
    }
    return minimatch(path, rule);
  });
}

const MUST_MATCH = [
  "apps/machines/store.ts",
  "sdk/system/yorenet.ts",
  "sdk/system/yorenet/internal/fabric.ts",
  "sdk/system/presence/internal/protocol.ts",
  "sdk/system/vnet.ts",
  "sdk/system/neighbors/identity.ts",
  "sdk/system/neighbors/internal/overlay.ts",
  "sdk/system/neighbors/internal/hello.ts",
  "sdk/system/web/internal/lobby.ts",
  "vendor/v86/libv86.js",
  "scripts/e2e/machines-guest-services.mjs",
  "scripts/e2e/lib/quiet-desktop.mjs",
  "package.json",
];

const MUST_NOT_MATCH = [
  "blog/2026-08-12-blue-was-a-constant-not-a-choice.md",
  "docs/superpowers/specs/2026-08-12-627-phase5-text-input.md",
  "sdk/platform/renderer/dom/theme-vars.js",
  "sdk/system/appearance/internal/accent-prefs.ts",
  "apps/settings-display/view.ts",
  "shell/tray/yorenet.ts",
  "shell/tray/yorenet-status.ts",
  "sdk/system/neighbors/internal/peer-names.ts",
  "sdk/system/neighbors/hostnames.ts",
  "sdk/lib/emulator.ts",
  ".github/workflows/ci.yml",
  ".github/workflows/rebuild-catalogs.yml",
];

const ROOT = new URL("../../", import.meta.url);

/** Probe paths that name no file in the tree. A probe must be a real file:
 *  a missing one reads as a non-match whichever list it is in. */
export function staleProbes() {
  return [...MUST_MATCH, ...MUST_NOT_MATCH].filter((p) => !existsSync(new URL(p, ROOT)));
}

function main() {
  const rules = parseGuestRules();
  const negations = rules.filter((r) => r.startsWith("!"));
  let failed = false;

  if (negations.length) {
    console.error("✗ guest filter still has `!` negation rules under default `some` predicate:");
    for (const r of negations) console.error("   ", r);
    console.error("  List explicit positives, or set predicate-quantifier: some-with-excludes.");
    failed = true;
  }

  for (const p of staleProbes()) {
    console.error(`✗ probe path does not exist (moved or deleted?): ${p}`);
    failed = true;
  }

  for (const p of MUST_MATCH) {
    if (!matchesSome(p, rules)) {
      console.error(`✗ expected guest match: ${p}`);
      failed = true;
    }
  }
  for (const p of MUST_NOT_MATCH) {
    if (matchesSome(p, rules)) {
      console.error(`✗ guest must NOT match: ${p}`);
      failed = true;
    }
  }

  if (failed) {
    console.error("\nrules:", rules);
    process.exit(1);
  }
  console.log(
    `✓ guest filter: ${String(rules.length)} rules; fabric-only network; no bare negations.`,
  );
}

if (import.meta.main) main();
