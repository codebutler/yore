/** Editing click sequence for hosts whose pointer samples omit click counts. */
export class EditorClicks {
  #last: { x: number; y: number; time: number; count: number } | null = null;
  press(x: number, y: number, time: number): number {
    const prior = this.#last;
    const count =
      prior &&
      time >= prior.time &&
      time - prior.time <= 500 &&
      Math.hypot(x - prior.x, y - prior.y) <= 4
        ? (prior.count % 3) + 1
        : 1;
    this.#last = { x, y, time, count };
    return count;
  }
  reset(): void {
    this.#last = null;
  }
}
