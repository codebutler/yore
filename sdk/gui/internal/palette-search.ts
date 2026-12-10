// palette-search.ts — a search the Command Palette offers besides its
// commands (`Window.addPaletteSearch`): a prefix, a hint, the rows it offers
// and what a pick reports. A handle, so a Wren program makes one too; its
// rows are set (and set again when they change) rather than asked for
// synchronously, since a script's block answers on its own thread.

import { signal } from "../../std/signal.ts";
import type { QuickOpenItem, QuickOpenPick } from "./widgets/quick-open.ts";
import { Listeners } from "./listeners.ts";

let fireItemsNeeded: (search: PaletteSearch) => void;
let firePick: (search: PaletteSearch, id: string) => void;

/** Asks `search` for its items: the palette began using it. */
export function paletteSearchNeeded(search: PaletteSearch): void {
  fireItemsNeeded(search);
}

/** Reports a pick of the row `id` to `search`'s handlers. */
export function paletteSearchPicked(search: PaletteSearch, id: string): void {
  firePick(search, id);
}

/**
 * A search the Command Palette offers besides its commands: a query that
 * starts with its prefix searches its items (Wrench's symbols, a file list),
 * and a pick reports the item's id. Give it to `Window.addPaletteSearch`.
 * A search whose prefix is empty takes every plain query; the commands are
 * then typed after `>`.
 *
 * The palette asks for fresh items each time the search comes into use
 * (`onItemsNeeded`); the list follows `items` whenever they are set.
 *
 * @example
 * ```wren
 * import "gui/palette" for PaletteSearch
 * var notes = PaletteSearch.new("@", "Go to a note")
 * notes.items([{"id": "a", "label": "Apples"}, {"id": "b", "label": "Bananas"}])
 * notes.onPick {|e| System.print(e.id) }
 * System.print(notes.getItems().count) //> 2
 * ```
 *
 * @example
 * ```ts
 * import { PaletteSearch } from "../../sdk/gui/toolkit.ts";
 * const notes = new PaletteSearch("@", "Go to a note")
 *   .onItemsNeeded(() => notes.items([{ id: "a", label: "Apples" }]))
 *   .onPick(({ id }) => console.log(id));
 * ```
 */
export class PaletteSearch {
  static {
    fireItemsNeeded = (search) => {
      for (const handler of search.#needed.snapshot()) handler();
    };
    firePick = (search, id) => {
      for (const handler of search.#pick.snapshot()) handler({ id });
    };
  }

  readonly #prefix: string;
  readonly #placeholder: string;
  readonly #items = signal<readonly QuickOpenItem[]>([]);
  readonly #empty = signal<string | null>(null);
  readonly #needed = new Listeners<() => void>();
  readonly #pick = new Listeners<(sample: QuickOpenPick) => void>();

  /** A search a query starting with `prefix` ("@") reaches; `placeholder`
   *  is the field's hint while it is in use. */
  constructor(prefix: string, placeholder: string) {
    this.#prefix = prefix;
    this.#placeholder = placeholder;
  }

  /** What a query starts with to reach the search. */
  getPrefix(): string {
    return this.#prefix;
  }

  /** The field's hint while the search is in use. */
  getPlaceholder(): string {
    return this.#placeholder;
  }

  /** Sets the rows the search offers; an open palette follows. */
  items(rows: readonly QuickOpenItem[]): this {
    this.#items.set(rows.slice());
    return this;
  }

  /** The rows the search offers. */
  getItems(): QuickOpenItem[] {
    return this.#items.get().slice();
  }

  /** Sets what the list says when nothing matches; null for the default. */
  empty(text: string | null): this {
    this.#empty.set(text);
    return this;
  }

  /** What the list says when nothing matches, or null for the default. */
  getEmpty(): string | null {
    return this.#empty.get();
  }

  /** The palette began using the search: set its items now if they change. */
  onItemsNeeded(handler: () => void): this {
    this.#needed.add(handler);
    return this;
  }

  /** A row was picked: its id. The palette has closed. */
  onPick(handler: (sample: QuickOpenPick) => void): this {
    this.#pick.add(handler);
    return this;
  }
}
