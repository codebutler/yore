// scripts/atlas/tiger/timing-bar.ts
// The directions-timing bar for a street-format disc against today's
// (Task 8, ledgered in fix round 2), as a pure function stitch-timing.ts
// judges with and timing-bar.test.ts pins.

/**
 * The ledgered timing bar on unrounded p95 totals: street ≤ legacy × 1.1, or
 * street ≤ legacy + 10 ms.
 */
export function timingVerdict(
  street: number,
  legacy: number,
): {
  street: number;
  legacy: number;
  ratio: number;
  delta: number;
  pass: boolean;
  by: "ratio" | "+10 ms" | "both" | "neither";
} {
  const ratio = street / legacy;
  const delta = street - legacy;
  const r = ratio <= 1.1;
  const d = delta <= 10;
  return {
    street,
    legacy,
    ratio,
    delta,
    pass: r || d,
    by: r && d ? "both" : r ? "ratio" : d ? "+10 ms" : "neither",
  };
}
