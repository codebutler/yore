// The Cyber FX panel build: when a window arrives, its controls flicker on
// one by one in reading order. This is the pure timing half — rectangles in,
// an ordered start schedule out, and the opacity of a control at any moment —
// so it tests headless. Which controls take part is shared window policy
// (sdk/gui/internal/panel-build.ts); each renderer only realizes the result
// (dom/window-effects-flicker.ts, skia-window-effects.ts).

/** One control's flicker (opacity 0 → 1 → 0.2 → 1), before animation scaling. */
export const FLICKER_MS = 180;
/** Gap between consecutive controls' starts. */
export const FLICKER_STEP_MS = 22;
/** Past this many controls the step compresses so the sweep stays short. */
export const FLICKER_COMPRESS_AFTER = 25;
/** When compressed, the last animated control starts by this offset. */
export const FLICKER_LAST_START_MS = 420;
/** At most this many controls animate; the rest appear with the last group. */
export const FLICKER_CAP = 48;

export interface FlickerRect {
  readonly left: number;
  readonly top: number;
}

export interface FlickerSlot {
  /** Index into the input rectangles. */
  readonly index: number;
  /** Start offset in ms (unscaled). */
  readonly delay: number;
  /** False for controls past the cap: they appear at `delay` without flickering. */
  readonly animate: boolean;
}

/**
 * Reading-order start times for `rects` (top first, then left). Up to
 * `FLICKER_COMPRESS_AFTER` controls are `FLICKER_STEP_MS` apart; beyond that
 * the step shrinks so the last animated control starts at
 * `FLICKER_LAST_START_MS`. Controls past `FLICKER_CAP` share the last
 * animated control's delay and only appear.
 */
export function flickerSchedule(rects: readonly FlickerRect[]): FlickerSlot[] {
  const order = rects
    .map((rect, index) => ({ rect, index }))
    .sort((a, b) => a.rect.top - b.rect.top || a.rect.left - b.rect.left || a.index - b.index);
  const animated = Math.min(order.length, FLICKER_CAP);
  const step =
    animated > FLICKER_COMPRESS_AFTER
      ? Math.min(FLICKER_STEP_MS, FLICKER_LAST_START_MS / (animated - 1))
      : FLICKER_STEP_MS;
  const lastDelay = Math.max(0, animated - 1) * step;
  return order.map(({ index }, slot) =>
    slot < FLICKER_CAP
      ? { index, delay: slot * step, animate: true }
      : { index, delay: lastDelay, animate: false },
  );
}

/** When the whole sweep has finished, in unscaled ms (0 for no controls). */
export function flickerSweepMs(
  slots: readonly { readonly delay: number; readonly animate: boolean }[],
): number {
  let end = 0;
  for (const slot of slots) end = Math.max(end, slot.delay + (slot.animate ? FLICKER_MS : 0));
  return end;
}

/**
 * The flicker's stepped keyframes. Each opacity holds from `at` (a fraction
 * of the flicker's duration) until the next one — a tube catching, not a
 * fade. Every renderer realizes these same steps (DOM as CSS keyframes, Skia
 * through `flickerOpacity`).
 */
export const FLICKER_KEYFRAMES: readonly { readonly at: number; readonly opacity: number }[] = [
  { at: 0, opacity: 0 },
  { at: 0.2, opacity: 1 },
  { at: 0.55, opacity: 0.2 },
  { at: 0.75, opacity: 1 },
];

/**
 * A control's opacity `elapsed` ms after its window's sweep started. Before
 * its `delay` it is held at 0; an `animate: false` control (past the cap)
 * then simply appears; an animated one steps through `FLICKER_KEYFRAMES` over
 * `duration` and rests at 1. All three times are in the same (scaled) unit.
 */
export function flickerOpacity(
  delay: number,
  animate: boolean,
  elapsed: number,
  duration: number = FLICKER_MS,
): number {
  const t = elapsed - delay;
  if (t < 0) return 0;
  if (!animate || t >= duration) return 1;
  let value = 0;
  for (const frame of FLICKER_KEYFRAMES) if (t >= frame.at * duration) value = frame.opacity;
  return value;
}
