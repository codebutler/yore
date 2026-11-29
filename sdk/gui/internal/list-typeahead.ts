import { now } from "../../std/time.ts";
import { requiredItem } from "../../std/array.ts";

/** One collection's prefix search, shared by grid and column navigation. */
export class ListTypeAhead {
  #prefix = "";
  #at = 0;

  constructor(private readonly clock: () => number = now) {}

  find<T>(
    key: string,
    items: readonly T[],
    current: number,
    label: (item: T) => string,
    selectable: (item: T) => boolean = () => true,
  ): number {
    const time = this.clock();
    this.#prefix = time - this.#at < 750 ? this.#prefix + key.toLowerCase() : key.toLowerCase();
    this.#at = time;
    for (let step = 1; step <= items.length; step++) {
      const index = (current + step) % items.length;
      const item = requiredItem(items, index);
      if (selectable(item) && label(item).toLowerCase().startsWith(this.#prefix)) return index;
    }
    return -1;
  }
}
