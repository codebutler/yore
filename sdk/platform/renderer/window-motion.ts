export const WINDOW_MORPH_CURVE = [0.2, 0.85, 0.3, 1] as const;
/** Invert the curve's time axis, matching the browser transition. */
export function windowMorphProgress(progress: number): number {
  const [x1, y1, x2, y2] = WINDOW_MORPH_CURVE;
  const sample = (t: number, a: number, b: number) =>
    3 * (1 - t) * (1 - t) * t * a + 3 * (1 - t) * t * t * b + t * t * t;
  if (progress <= 0) return 0;
  if (progress >= 1) return 1;
  let low = 0,
    high = 1;
  for (let i = 0; i < 24; i++) {
    const t = (low + high) / 2;
    if (sample(t, x1, x2) < progress) low = t;
    else high = t;
  }
  return sample((low + high) / 2, y1, y2);
}
