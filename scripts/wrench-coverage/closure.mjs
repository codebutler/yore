import { z } from "zod";

// Pure closure math over the coverage ledger (docs/wrench/app-coverage.json)
// and a set of already-run detector results. No filesystem, no TypeScript —
// so it is trivial to unit-test with a fake ledger and a fake open-set.
//
// The ledger's per-app `gaps` list is curated data (reviewed like
// docs/wren/SIGNATURES.md): which capabilities a real app needs to be
// rebuildable as a Wrench project. Whether each gap is still OPEN is a
// mechanical question answered by a detector (detectors.mjs). "Covered"
// closes the loop: an in-scope app is covered when none of its declared
// gaps are still open.

/**
 * @typedef {{ id: string, phase: string, detector: string, args?: readonly (string | boolean)[], note?: string }} GapDef
 * @typedef {{ app: string, kind: string, bucket: "in-scope" | "impossible" | "out-of-scope", gaps: readonly string[] }} AppRow
 * @typedef {{ gaps: readonly GapDef[], apps: readonly AppRow[] }} Ledger
 */

/** Validate the reviewed ledger at its serialized-data boundary. */
export const ledgerSchema = z.object({
  gaps: z.array(
    z.object({
      id: z.string(),
      phase: z.string(),
      detector: z.string(),
      args: z.array(z.union([z.string(), z.boolean()])).optional(),
      note: z.string().optional(),
    }),
  ),
  apps: z.array(
    z.object({
      app: z.string(),
      kind: z.string(),
      bucket: z.enum(["in-scope", "impossible", "out-of-scope"]),
      gaps: z.array(z.string()),
    }),
  ),
});

/** Runs every gap's detector once; returns { id → open (boolean) }. Throws
 *  the detector's own error if a gap names a detector that isn't on the
 *  table (a stale ledger entry), so a rename is caught, not silently
 *  reported as "open". */
/** @param {Ledger} ledger
 * @param {Readonly<Record<string, unknown>>} detectors */
export function openGapIds(ledger, detectors) {
  /** @type {Map<string, boolean>} */
  const open = new Map();
  for (const gap of ledger.gaps) {
    const fn = detectors[gap.detector];
    if (typeof fn !== "function")
      throw new Error(
        `wrench-coverage: ledger gap ${gap.id} names unknown detector ${gap.detector}`,
      );
    /** @type {unknown} */
    const closed = Reflect.apply(fn, undefined, gap.args ?? []);
    if (typeof closed !== "boolean")
      throw new Error(`wrench-coverage: detector ${gap.detector} did not return a boolean`);
    open.set(gap.id, !closed);
  }
  return open;
}

/** The in-scope apps whose every declared gap is closed. */
/** @param {Ledger} ledger
 * @param {ReadonlyMap<string, boolean>} open */
export function coveredApps(ledger, open) {
  return ledger.apps.filter(
    (row) => row.bucket === "in-scope" && row.gaps.every((id) => !open.get(id)),
  );
}

/** An in-scope app's still-open gaps (empty = covered). */
/** @param {AppRow} row
 * @param {ReadonlyMap<string, boolean>} open */
export function openGapsFor(row, open) {
  return row.gaps.filter((id) => open.get(id));
}

/**
 * Per-phase and overall stats for the report.
 *
 * `needs`   — in-scope apps that declare at least one gap this phase closes
 *             (whether or not it is the last one they need — matches the
 *             schedule table's "Needs" column).
 * `unlocks` — in-scope apps for which this phase's gaps are the ONLY open
 *             ones remaining: closing this phase alone finishes the app
 *             ("Unlocks" in the schedule table).
 * `openGapIds` / `closedGapIds` — this phase's own gap ids, split by the
 *             detector's current answer.
 */
/** @param {Ledger} ledger
 * @param {ReadonlyMap<string, boolean>} open
 * @param {readonly string[]} phaseOrder */
export function phaseReport(ledger, open, phaseOrder) {
  /** @type {Map<string, {needs: string[], unlocks: string[]}>} */
  const phases = new Map(phaseOrder.map((phase) => [phase, { needs: [], unlocks: [] }]));
  const gapPhase = new Map(ledger.gaps.map((g) => [g.id, g.phase]));
  for (const row of ledger.apps) {
    if (row.bucket !== "in-scope") continue;
    const remaining = openGapsFor(row, open);
    const phasesNeeded = new Set(row.gaps.map((id) => gapPhase.get(id)));
    for (const phase of phasesNeeded) {
      const bucket = phase === undefined ? undefined : phases.get(phase);
      if (!bucket) continue; // a gap phase not in phaseOrder is reported separately
      bucket.needs.push(row.app);
      if (remaining.length > 0 && remaining.every((id) => gapPhase.get(id) === phase))
        bucket.unlocks.push(row.app);
    }
  }
  const out = [];
  for (const phase of phaseOrder) {
    const gapsThisPhase = ledger.gaps.filter((g) => g.phase === phase);
    out.push({
      phase,
      needs: phases.get(phase)?.needs ?? [],
      unlocks: phases.get(phase)?.unlocks ?? [],
      openGapIds: gapsThisPhase.filter((g) => open.get(g.id)).map((g) => g.id),
      closedGapIds: gapsThisPhase.filter((g) => !open.get(g.id)).map((g) => g.id),
    });
  }
  return out;
}

/** "N of M in-scope apps covered." */
/** @param {Ledger} ledger
 * @param {ReadonlyMap<string, boolean>} open */
export function overallSummary(ledger, open) {
  const inScope = ledger.apps.filter((row) => row.bucket === "in-scope");
  const covered = coveredApps(ledger, open);
  return { covered: covered.length, total: inScope.length };
}
