// scripts/atlas/tiger/dp-ladder.ts
// The one size lever of a shapefile year (plan ruling 11), as a decision a
// national driver takes one rung at a time: build at Douglas-Peucker 4 m;
// a disc over the CD is built again at 8 m; a disc still over is not
// shipped, and its part sizes go to the owner. Pure and headless.

import { CD_BYTES } from "./disc.ts";

/** The tolerances tried, in order. */
export const DP_LADDER: readonly number[] = [4, 8];

/** One finished rung: the tolerance and the ISO's size its record gives. */
export interface Rung {
  dpMeters: number;
  isoBytes: number;
}

export type LadderStep =
  | { kind: "build"; dpMeters: number }
  | { kind: "ship"; dpMeters: number; isoBytes: number }
  | { kind: "unshippable"; tried: readonly Rung[] };

/**
 * What to do next, given the rungs built so far (in ladder order): build the
 * first rung when none is built; ship the last rung when it fits the CD
 * (`CD_BYTES`); else build the next rung, or report the year unshippable when
 * the ladder has none left. Throws when the rungs are not the ladder's own,
 * in order, or a rung after one that fits.
 */
export function nextLadderStep(done: readonly Rung[], cdBytes = CD_BYTES): LadderStep {
  done.forEach((r, i) => {
    if (r.dpMeters !== DP_LADDER[i])
      throw new Error(
        `rung ${String(i + 1)} is DP ${String(r.dpMeters)} m, not the ladder's ${String(DP_LADDER[i])} m`,
      );
    if (i < done.length - 1 && r.isoBytes <= cdBytes)
      throw new Error(`DP ${String(r.dpMeters)} m already fits; nothing is built after it`);
  });
  const last = done.at(-1);
  if (last === undefined) return { kind: "build", dpMeters: DP_LADDER[0] ?? 4 };
  if (last.isoBytes <= cdBytes) return { kind: "ship", ...last };
  const next = DP_LADDER[done.length];
  return next === undefined
    ? { kind: "unshippable", tried: done }
    : { kind: "build", dpMeters: next };
}
