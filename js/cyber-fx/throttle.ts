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

/**
 * Whether this cue should sound. `allow` runs last, so a cue that is muted,
 * still inside the boot reveal, or dropped because audio isn't primed does
 * not consume the throttle window.
 */
export function acceptCue(
  kind: string,
  gates: { enabled: boolean; openReady: boolean; primed: boolean },
  allow: (kind: string) => boolean,
): boolean {
  if (!gates.enabled) return false;
  if (kind === "open" && !gates.openReady) return false;
  if (!gates.primed) return false;
  return allow(kind);
}
