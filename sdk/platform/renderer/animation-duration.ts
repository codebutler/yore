let provider = (baseMs: number): number => baseMs;
/** Shared policy supplies speed and reduced-motion preferences to both hosts. */
export function setAnimationDurationProvider(value: (baseMs: number) => number): void {
  provider = value;
}
export function animationDuration(baseMs: number): number {
  return provider(baseMs);
}
