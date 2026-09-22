// One pass per key per window — a window cluster closing together fires
// before-close once per member; the ear should hear it once.
export function createThrottle(
  windowMs: number,
  now: () => number = () => performance.now(),
): (kind: string) => boolean {
  const last = new Map<string, number>();
  return (kind) => {
    const t = now();
    const prev = last.get(kind);
    if (prev !== undefined && t - prev < windowMs) return false;
    last.set(kind, t);
    return true;
  };
}
