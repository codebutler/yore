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

/** Callback cadence is a scheduling proxy, not a measurement of display presentation. */
export function frameCadence(timestamps: readonly number[], refreshHz: number) {
  if (!Number.isFinite(refreshHz) || refreshHz <= 0)
    throw new Error("Expected a positive refresh rate");
  if (
    timestamps.length < 2 ||
    timestamps.some((time, i) => !Number.isFinite(time) || (i > 0 && time <= timestamps[i - 1]!))
  )
    throw new Error("Expected at least two increasing frame timestamps");
  const interval = 1000 / refreshHz;
  const gaps = timestamps.slice(1).map((time, i) => time - timestamps[i]!);
  return {
    refreshHz,
    gaps: summarize(gaps),
    lateIntervals: gaps.filter((gap) => gap > interval * 1.5).length,
    estimatedMissedCallbacks: gaps.reduce(
      (sum, gap) => sum + Math.max(0, Math.round(gap / interval) - 1),
      0,
    ),
  };
}
