// selection-fanout.ts — reports a rich-text surface's selection to its
// listeners once per change.
//
// A surface whose document a shared editing session owns shows the session's
// selection on an inert projection: the browser's Selection never holds that
// range, so `selectionchange` cannot report it. The surface publishes each
// presented selection here instead, and only a change reaches the listeners.
// (Page's Cut and Copy stayed disabled with text selected until it did.)

/** A selection as character offsets. */
export interface FanoutSelection {
  readonly from: number;
  readonly to: number;
  readonly direction: "forward" | "backward" | "none";
}

export class SelectionFanout<S extends FanoutSelection> {
  readonly #listeners = new Set<(selection: S | null) => void>();
  /** The last selection published; undefined before the first. */
  #last: S | null | undefined = undefined;

  /** Adds a listener; the returned function removes it. */
  add(listener: (selection: S | null) => void): () => void {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  }

  /** Drops every listener and the last selection, when the surface's shared
   *  session ends: a later publish starts fresh. */
  clear(): void {
    this.#listeners.clear();
    this.#last = undefined;
  }

  /** Tells every listener about `selection`, unless it is the one last told. */
  publish(selection: S | null): void {
    const last = this.#last;
    if (
      last !== undefined &&
      (last === selection ||
        (last !== null &&
          selection !== null &&
          last.from === selection.from &&
          last.to === selection.to &&
          last.direction === selection.direction))
    )
      return;
    this.#last = selection;
    for (const listener of this.#listeners) listener(selection);
  }
}
