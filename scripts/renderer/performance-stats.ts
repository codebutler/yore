/** Nearest-rank percentiles; retain raw samples so reports can be reanalyzed. */
export function summarize(values: readonly number[]) {
  if (!values.length || values.some((value) => !Number.isFinite(value) || value < 0))
    throw new Error("Expected nonempty, finite, nonnegative samples");
  const sorted = [...values].sort((a, b) => a - b);
  const percentile = (p: number) => sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)]!;
  return {
    count: values.length,
    min: sorted[0]!,
    median: percentile(0.5),
    p95: percentile(0.95),
    p99: percentile(0.99),
    max: sorted.at(-1)!,
    mean: values.reduce((sum, value) => sum + value, 0) / values.length,
  };
}

/** A triangular wave: each step moves, even in arbitrarily long runs. */
export function scrollStep(step: number, rows = 40, rowHeight = 22): number {
  const phase = step % (2 * rows);
  return (phase <= rows ? phase : 2 * rows - phase) * rowHeight;
}
