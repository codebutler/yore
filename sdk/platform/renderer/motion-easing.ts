/** CSS timing functions sampled on the host clock. */
export function motionEase(
  progress: number,
  easing: "linear" | "ease" | "ease-in" | "ease-out" | "ease-in-out",
): number {
  if (easing === "linear" || progress <= 0 || progress >= 1) return progress;
  const curves: Record<
    Exclude<typeof easing, "linear">,
    readonly [number, number, number, number]
  > = {
    ease: [0.25, 0.1, 0.25, 1],
    "ease-in": [0.42, 0, 1, 1],
    "ease-out": [0, 0, 0.58, 1],
    "ease-in-out": [0.42, 0, 0.58, 1],
  };
  const [x1, y1, x2, y2] = curves[easing];
  const sample = (t: number, a: number, b: number) =>
    3 * (1 - t) ** 2 * t * a + 3 * (1 - t) * t * t * b + t ** 3;
  let low = 0,
    high = 1;
  for (let i = 0; i < 24; i++) {
    const t = (low + high) / 2;
    if (sample(t, x1, x2) < progress) low = t;
    else high = t;
  }
  return sample((low + high) / 2, y1, y2);
}
