import { required as requirePresent } from "../sdk/std/testing/required.ts";
// Shared only by the optional performance harnesses. Preserve raw samples so
// reports cannot silently reduce noisy results to the fastest observation.
export function positiveInteger(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < 1)
    throw new Error(`${name} must be a positive integer`);
  return value;
}
export function summarize(raw: readonly number[]) {
  if (!raw.length || raw.some((x) => !Number.isFinite(x) || x < 0))
    throw new Error("Invalid timing samples");
  const sorted = [...raw].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2
      ? requirePresent(sorted[middle], "expected sorted[middle]")
      : (requirePresent(sorted[middle - 1], "expected sorted[middle - 1]") +
          requirePresent(sorted[middle], "expected sorted[middle]")) /
        2;
  return {
    median,
    min: requirePresent(sorted[0], "expected sorted[0]"),
    max: requirePresent(sorted.at(-1), "expected sorted.at(-1)"),
    raw: [...raw],
  };
}
