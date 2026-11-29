/** Structural controls represent a small set of simultaneous choices or panes.
 * Reject accidental collection-sized input before constructing any children. */
export class StructuralInputLimitError extends RangeError {
  constructor(
    readonly widget: string,
    readonly count: number,
    readonly limit: number,
  ) {
    super(`${widget} accepts at most ${String(limit)} items; received ${String(count)}`);
  }
}

export function structuralLimit(widget: string, count: number, limit: number): void {
  if (count > limit) throw new StructuralInputLimitError(widget, count, limit);
}
