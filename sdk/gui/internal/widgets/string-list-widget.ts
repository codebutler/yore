// What a ListBox and a ComboBox share: a list of one-line texts and which one
// is selected (string-list.ts), read and changed by index or by text. The
// subclass shows the state and reports the user's picks through `picked`.

import { signal, type ReadSignal } from "../../../std/signal.ts";
import {
  EMPTY_STRING_LIST,
  addItem,
  insertItem,
  itemIndex,
  removeItemAt,
  replaceItems,
  selectIndex,
  selectItem,
  setItem,
  setSorted,
  type StringListState,
} from "../string-list.ts";
import { Widget } from "./widget.ts";

export abstract class StringListWidget extends Widget {
  readonly #state = signal<StringListState>(EMPTY_STRING_LIST);
  readonly #change: ((selectedIndex: number | null) => void)[] = [];

  /** The list as the subclass shows it. */
  protected get listState(): ReadSignal<StringListState> {
    return this.#state;
  }

  /** The class name errors are spelled with (`ListBox.addOption: …`). */
  protected abstract readonly owner: string;

  /** The user picked a row: select it and report it. */
  protected picked(index: number | null): void {
    this.#state.set({ ...this.#state.get(), selectedIndex: index });
    for (const fn of this.#change) fn(index);
  }

  /**
   * Replaces the options (the selection is cleared).
   *
   * @wren-design row=list
   */
  options(options: string[]): this {
    return this.#apply(replaceItems(this.#state.get(), options, `${this.owner}.options`));
  }

  /** The options, in the order shown. */
  getOptions(): string[] {
    return [...this.#state.get().items];
  }

  /** How many options there are. */
  getOptionCount(): number {
    return this.#state.get().items.length;
  }

  /** The option at an index. */
  getOption(index: number): string {
    const items = this.#state.get().items;
    return items[itemIndex(index, items.length, `${this.owner}.getOption`)]!;
  }

  /** Where an option is, or -1. */
  indexOfOption(option: string): number {
    return this.#state.get().items.indexOf(option);
  }

  /** Adds an option at the end (where sorting puts it, when sorted). */
  addOption(option: string): this {
    return this.#apply(addItem(this.#state.get(), option, `${this.owner}.addOption`));
  }

  /** Inserts an option at an index. */
  insertOption(index: number, option: string): this {
    return this.#apply(insertItem(this.#state.get(), index, option, `${this.owner}.insertOption`));
  }

  /** Replaces the option at an index. */
  setOption(index: number, option: string): this {
    return this.#apply(setItem(this.#state.get(), index, option, `${this.owner}.setOption`));
  }

  /** Removes the option at an index (the selection stays on its option, or clears). */
  removeOptionAt(index: number): this {
    return this.#apply(removeItemAt(this.#state.get(), index, `${this.owner}.removeOptionAt`));
  }

  /** Removes every option. */
  clearOptions(): this {
    return this.#apply({ ...this.#state.get(), items: [], selectedIndex: null });
  }

  /**
   * Shows the options in alphabetical order (or, given false, as added).
   *
   * @wren-design
   */
  sorted(value = true): this {
    return this.#apply(setSorted(this.#state.get(), value));
  }

  /** Whether the options are shown in alphabetical order. */
  isSorted(): boolean {
    return this.#state.get().sorted;
  }

  /** Selects the option at an index (null: none). Raises no change event. */
  selectedIndex(index: number | null): this {
    return this.#apply(selectIndex(this.#state.get(), index, `${this.owner}.selectedIndex`));
  }

  /** Which option is selected, counting from 0; null when none is. */
  getSelectedIndex(): number | null {
    return this.#state.get().selectedIndex;
  }

  /** Selects the option with that text (null: none). Raises no change event. */
  selectedOption(option: string | null): this {
    return this.#apply(selectItem(this.#state.get(), option, `${this.owner}.selectedOption`));
  }

  /** The selected option's text, or null. */
  getSelectedOption(): string | null {
    const { items, selectedIndex } = this.#state.get();
    return selectedIndex === null ? null : items[selectedIndex]!;
  }

  /**
   * The user picked an option: its index (null when the pick cleared it).
   *
   * @wren-design
   */
  onChange(handler: (selectedIndex: number | null) => void): this {
    this.#change.push(handler);
    return this;
  }

  #apply(next: StringListState): this {
    this.#state.set(next);
    return this;
  }
}
