import { now } from "../../std/time.ts";
import { requiredItem } from "../../std/array.ts";

/** A longer pause starts a new search. */
const PAUSE = 750;

/** One collection's prefix search, shared by grids, lists, columns and menus. */
export class ListTypeAhead {
  #prefix = "";
  #at = 0;

  constructor(private readonly clock: () => number = now) {}

  /** The next item whose label starts with what was typed without a pause, or
   *  -1. More letters of a label stay on the item that has them already; a
   *  letter that does not go on from the ones before starts a new search, so
   *  one again and again goes through the items that begin with it. */
  find<T>(
    key: string,
    items: readonly T[],
    current: number,
    label: (item: T) => string | undefined,
    selectable: (item: T) => boolean = () => true,
  ): number {
    const time = this.clock();
    const letter = key.toLowerCase();
    this.#prefix = time - this.#at < PAUSE ? this.#prefix + letter : letter;
    this.#at = time;
    const seek = (prefix: string, from: number) =>
      seekLabel(prefix, items, from, label, selectable);
    const more = this.#prefix !== letter;
    const found = seek(this.#prefix, more ? Math.max(0, current) : current + 1);
    if (found >= 0 || !more) return found;
    this.#prefix = letter;
    return seek(letter, current + 1);
  }

  /** The same for Space, which picks a row in a menu: the item whose label has
   *  it after what was just typed ("Save " of "Save As"), or -1, and then the
   *  key is no part of the search. */
  findSpace<T>(
    items: readonly T[],
    current: number,
    label: (item: T) => string | undefined,
  ): number {
    const time = this.clock();
    if (!this.#prefix || time - this.#at >= PAUSE) return -1;
    const prefix = `${this.#prefix} `;
    const found = seekLabel(prefix, items, Math.max(0, current), label);
    if (found < 0) return -1;
    this.#prefix = prefix;
    this.#at = time;
    return found;
  }
}

/** The first item from `from` on, round the end, whose label starts so. */
function seekLabel<T>(
  prefix: string,
  items: readonly T[],
  from: number,
  label: (item: T) => string | undefined,
  selectable: (item: T) => boolean = () => true,
): number {
  for (let step = 0; step < items.length; step++) {
    const index = (from + step) % items.length;
    const item = requiredItem(items, index);
    if (selectable(item) && label(item)?.toLowerCase().startsWith(prefix)) return index;
  }
  return -1;
}
