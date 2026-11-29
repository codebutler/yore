#!/usr/bin/env bun
// Informational report (NEVER a gate — Decision 7, § 4.3 of
// docs/superpowers/plans/2026-09-23-wrench-coverage-track.md): how many of
// the 64 in-scope apps could be rebuilt as Wrench projects today, and what
// each remaining phase (§ 6) still needs to close.
//
// Supersedes scripts/report-wren-binding-coverage.mjs (renamed here in G8):
// that script's widget/service tables answered "what can Wren reach" from a
// hand-descriptor era that no longer exists (every Wrench control is now a
// generated `@wren-control` widget, G1). This script answers the coverage
// track's actual question — "which apps are unblocked" — over the checked-in
// ledger docs/wrench/app-coverage.json, which is reviewed like
// docs/wren/SIGNATURES.md: it says what each app NEEDS (curated, from the
// 2026-09-23 gap analysis, corrected as phases land); this script computes
// what is still OPEN, mechanically, via scripts/wrench-coverage/detectors.mjs.
//
//   bun scripts/report-wrench-app-coverage.mjs          Markdown
//   bun scripts/report-wrench-app-coverage.mjs --json    machine-readable
//
// Also printed (best-effort, non-fatal) by .github/workflows/rebuild-catalogs.yml
// so the phase/coverage numbers show up in CI output without being gated on.

import { readFileSync } from "node:fs";
import { createDetectors } from "./wrench-coverage/detectors.mjs";
import {
  openGapIds,
  phaseReport,
  overallSummary,
  ledgerSchema,
  coveredApps,
} from "./wrench-coverage/closure.mjs";

// § 6's schedule order (the table's "#" column), plus the two standing
// non-phases (P2 closes by architecture at G0's generator; P3 never closes).
const PHASE_ORDER = ["G0", "G2", "G3", "G4", "G5", "G6a", "G6b", "G6c", "G6d", "G7"];
/** @type {Record<string, string | undefined>} */
const PHASE_TITLE = {
  G0: "generator + stdlib services",
  G2: "chrome, data and content widgets",
  G3: "the made-app contract",
  G4: "drawing v2 + Frame",
  G5: "wallpapers, savers, games",
  G6a: "identity, fetch, formats",
  G6b: "YoreNet",
  G6c: "audio, MIDI, speech",
  G6d: "system preferences",
  G7: "documents + domain editors",
};

const root = process.cwd();
const ledger = ledgerSchema.parse(
  JSON.parse(readFileSync(`${root}/docs/wrench/app-coverage.json`, "utf8")),
);
const detectors = createDetectors(root);
const open = openGapIds(ledger, detectors);
const phases = phaseReport(ledger, open, PHASE_ORDER);
const overall = overallSummary(ledger, open);
const covered = coveredApps(ledger, open);

// Gap ids the ledger's phase list doesn't cover at all (P3 "never" — kept
// for completeness so a reader sees why it never shows as closeable).
const otherGaps = ledger.gaps.filter((g) => !PHASE_ORDER.includes(g.phase));

if (process.argv.includes("--json")) {
  console.log(
    JSON.stringify(
      {
        overall,
        phases,
        covered: covered.map((a) => a.app),
        otherGaps: otherGaps.map((g) => ({ ...g, open: open.get(g.id) })),
      },
      null,
      2,
    ),
  );
} else {
  const lines = [
    "# Wrench app coverage",
    "",
    `${String(overall.covered)} of ${String(overall.total)} in-scope apps covered today.`,
    "",
    "Covered means every gap the ledger declares for that app has a closed",
    "detector (docs/wrench/app-coverage.json + scripts/wrench-coverage/). This",
    "report is informational only — never a CI gate (Decision 7).",
    "",
    "## Covered",
    "",
    covered.length ? covered.map((a) => `- ${a.app}`).join("\n") : "(none)",
    "",
    "## By phase",
    "",
    "| Phase | What | Needs | Unlocks | Open gaps |",
    "| --- | --- | --- | --- | --- |",
    ...phases.map(
      (p) =>
        `| ${p.phase} | ${String(PHASE_TITLE[p.phase])} | ${String(p.needs.length)} | ${String(p.unlocks.length)} | ${
          p.openGapIds.join(", ") || "—"
        } |`,
    ),
    "",
  ];
  if (otherGaps.length) {
    lines.push(
      "## Not tied to a phase",
      "",
      ...otherGaps.map(
        (g) =>
          `- ${g.id}: ${open.get(g.id) ? "open" : "closed"} (${g.phase})${g.note ? ` — ${g.note}` : ""}`,
      ),
      "",
    );
  }
  console.log(lines.join("\n"));
}
