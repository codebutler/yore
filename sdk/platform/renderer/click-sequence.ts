/** The toolkit's click sequence: a press within this long after the last
 *  one, and this close to it, continues it (a double or triple click). Hosts
 *  that report their own counts (a browser's `detail`) keep them; every place
 *  a renderer counts presses itself asks `continuesClickSequence`. */
export const CLICK_SEQUENCE_MS = 500;
export const CLICK_SEQUENCE_SLOP_PX = 4;

export interface ClickPoint {
  readonly x: number;
  readonly y: number;
  readonly time: number;
}

/** Whether a press at `next` continues the sequence `prior` began. */
export function continuesClickSequence(prior: ClickPoint | null, next: ClickPoint): boolean {
  return (
    prior !== null &&
    next.time >= prior.time &&
    next.time - prior.time <= CLICK_SEQUENCE_MS &&
    withinClickSlop(prior, next)
  );
}

/** Whether `next` is still where the sequence `prior` began. */
export function withinClickSlop(
  prior: Pick<ClickPoint, "x" | "y">,
  next: Pick<ClickPoint, "x" | "y">,
): boolean {
  return Math.hypot(next.x - prior.x, next.y - prior.y) <= CLICK_SEQUENCE_SLOP_PX;
}

/** Editing click sequence for hosts whose pointer samples omit click counts:
 *  1, 2, 3 (character, word, line), then round again. */
export class EditorClicks {
  #last: (ClickPoint & { count: number }) | null = null;
  press(x: number, y: number, time: number): number {
    const prior = this.#last;
    const count =
      prior && continuesClickSequence(prior, { x, y, time }) ? (prior.count % 3) + 1 : 1;
    this.#last = { x, y, time, count };
    return count;
  }
  reset(): void {
    this.#last = null;
  }
}
