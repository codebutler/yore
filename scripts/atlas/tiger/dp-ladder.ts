// scripts/atlas/tiger/dp-ladder.ts
// The one size lever of a shapefile year (plan ruling 11), as a decision a
// national driver takes one rung at a time: build at Douglas-Peucker 4 m;
// a disc over the CD is built again at 8 m; a disc still over is not
// shipped, and its part sizes go to the owner. A driver that already knows a
// year is over at 4 m (its row's `dpMeters` is 8: the workflow, through
// vintage-ladder.ts) starts the ladder there instead. Pure and headless.

import { CD_BYTES } from "./disc.ts";

/** The tolerances tried, in order. */
export const DP_LADDER: readonly number[] = [4, 8];

/** The ladder's rungs from `start` on; throws when `start` is not a rung. */
export function ladderFrom(start: number): number[] {
  const i = DP_LADDER.indexOf(start);
  if (i === -1)
    throw new Error(
      `DP ${String(start)} m is not on the ladder (${DP_LADDER.map(String).join(", ")} m)`,
    );
  return DP_LADDER.slice(i);
}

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
 * What to do next, given the rungs built so far (in ladder order, from
 * `start`, the first rung tried: 4 m by default): build the first rung when
 * none is built; ship the last rung when it fits the CD
 * (`CD_BYTES`); else build the next rung, or report the year unshippable when
 * the ladder has none left. Throws when the rungs are not the ladder's own,
 * in order, or a rung after one that fits.
 */
export function nextLadderStep(
  done: readonly Rung[],
  cdBytes = CD_BYTES,
  start = DP_LADDER[0] ?? 4,
): LadderStep {
  const ladder = ladderFrom(start);
  done.forEach((r, i) => {
    if (r.dpMeters !== ladder[i])
      throw new Error(
        `rung ${String(i + 1)} is DP ${String(r.dpMeters)} m, not the ladder's ${String(ladder[i])} m`,
      );
    if (i < done.length - 1 && r.isoBytes <= cdBytes)
      throw new Error(`DP ${String(r.dpMeters)} m already fits; nothing is built after it`);
  });
  const last = done.at(-1);
  if (last === undefined) return { kind: "build", dpMeters: start };
  if (last.isoBytes <= cdBytes) return { kind: "ship", ...last };
  const next = ladder[done.length];
  return next === undefined
    ? { kind: "unshippable", tried: done }
    : { kind: "build", dpMeters: next };
}
