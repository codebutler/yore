// Retained Select widget (#950; toolkit consolidation PR 5 folded ComboBox in:
// the classic string-options face over the same drop-down).

import { Style } from "../style.ts";
import { requiredItem } from "../../../std/array.ts";
import type { MenuHandle, MenuItem } from "../menu-engine.ts";
import { effect, signal, untrack, type ReadSignal } from "../../../std/signal.ts";
import { Icon } from "./icon.ts";
import { Text } from "./text.ts";
import { isSelectOption, type SelectEntry } from "./select-types.ts";
import {
  EMPTY_STRING_LIST,
  addItem,
  insertItem,
  removeItemAt,
  replaceItems,
  selectIndex,
  selectItem,
  setItem,
  setSorted,
  type StringListState,
} from "../string-list.ts";
import { Widget, accentColor, foregroundColor } from "./widget.ts";

/**
 * A drop-down list: the user picks one of its entries. Its entries are
 * values with labels (`entries`), or one-line texts through the classic
 * options face (`options`, `addOption`, `sorted`, `selectedIndex`, …),
 * whose values are their indexes.
 *
 * @example
 * ```wren
 * import "gui/lists" for Select
 * var size = Select.new().options(["Small", "Medium", "Large"])
 * size.selectedIndex = 2
 * System.print(size.selectedOption) //> Large
 * var unit = Select.new([{"value": "mm", "label": "Millimetres"}, {"value": "in", "label": "Inches"}])
 * System.print(unit.value) //> mm
 * ```
 *
 * @wren-control icon=chevron-down size=120x26 min=40x20 event=Change
 * @wren-category Lists
 */
export class Select extends Widget {
  readonly #entries = signal<readonly SelectEntry[]>([]);
  readonly #value = signal("");
  readonly #open = signal(false);
  readonly #changeHandlers: Array<(value: string) => void> = [];
  readonly #label: Text;
  readonly #caret: Icon;
  #handle: MenuHandle | null = null;
  #disabled = false;
  #popupStyle: "select" | "context" = "select";
  #request = 0;
  // The classic string-options face, when used.
  readonly #options = signal<StringListState>(EMPTY_STRING_LIST);
  #optionsWired = false;

  /** Makes a drop-down list of options. */
  constructor(entries: readonly SelectEntry[] = []) {
    super("box", "select");
    // Basis auto, not grow()'s 0: a Select that hugs its content sizes from
    // the label's text. A browser measures the text even at basis 0, but
    // Yoga (the Skia renderer's layout) sizes the row from the basis and
    // gave the label no width at all.
    this.#label = new Text().style("inline").growAuto().minW(0).nowrap().ellipsis().noPointer();
    this.#caret = new Icon("chevron-down-2").w(14).h(14).flexNone().noPointer().opacity(0.55);
    this.semantics({ role: "button", focusable: true, tabIndex: 0, expanded: false })
      .bindSelected(this.#open)
      .paintState("selected", new Style().outline(accentColor(0.6), 1, -1))
      .onClick((event) => {
        this.#toggle(event.bounds);
      })
      .onKeyEvent((event) => {
        if (
          event.kind !== "down" ||
          (event.key !== "Enter" && event.key !== " ") ||
          event.composing
        ) {
          return;
        }
        this.#toggle(this.measure());
        return { type: "consume" };
      })
      .onChangeEvent((event) => {
        this.#pick(event.value);
      });
    this.children([this.#label, this.#caret]);
    // A Select is a `box`, so the kernel's pointer-owning kinds
    // (`pointer-ownership.ts`) do not cover it: its press opens the list and
    // must never start a drag of the window or row around it.
    this.flexRow().minW(0).padR(3).noDrag();
    this.own(
      effect(() => {
        const value = this.#value.get();
        const selected = this.#entries
          .get()
          .filter(isSelectOption)
          .find((entry) => entry.value === value);
        this.#label.text(selected?.label ?? "");
      }),
    );
    this.entries(entries);
    this.own(() => {
      this.#close();
    });
  }

  /** Open 11px disclosure chevron used by low-emphasis form selectors. */
  subtleCaret(): this {
    this.#caret.w(11).h(11).foreground(foregroundColor(0.55)).opacity(1).name("chevron-down");
    return this;
  }

  /**
   * Shows the disclosure chevron (true, the default) or hides it. A dense
   * inspector (PropertyGrid) shows it on the row the user is on and nowhere
   * else.
   */
  caretVisible(on: boolean): this {
    this.#caret.hidden(!on);
    return this;
  }

  /** Whether the disclosure chevron shows. */
  isCaretVisible(): boolean {
    return !this.#caret.isHidden();
  }

  /** Follows a signal with whether the disclosure chevron shows. */
  bindCaretVisible(value: ReadSignal<boolean>): this {
    return this.own(effect(() => this.caretVisible(value.get())));
  }

  /** Preserve controls whose historical dropdown used the context-menu presentation. */
  popupStyle(value: "select" | "context"): this {
    this.#popupStyle = value;
    return this;
  }

  /** Sets the entries the list offers: options (a value and its label) and headers. */
  entries(entries: readonly SelectEntry[]): this {
    this.#entries.set(entries);
    const selectable = entries.filter(isSelectOption);
    const current = untrack(() => this.#value.get());
    const value = selectable.some((entry) => entry.value === current)
      ? current
      : (selectable[0]?.value ?? "");
    this.#value.set(value);
    this.control({ value });
    return this;
  }

  /** The entries the list offers. */
  getEntries(): readonly SelectEntry[] {
    return this.#entries.get();
  }

  /** Follows a signal with the entries the list offers. */
  bindEntries(entries: ReadSignal<readonly SelectEntry[]>): this {
    return this.own(effect(() => this.entries(entries.get())));
  }

  /** Picks the option with this value. */
  value(value: string): this {
    this.#value.set(value);
    this.control({ value });
    return this;
  }

  /** Follows a signal with the picked option. */
  bindValue(value: ReadSignal<string>): this {
    return this.own(effect(() => this.value(value.get())));
  }

  /**
   * The user picked an option: its value.
   *
   * @wren-design
   */
  onChange(handler: (value: string) => void): this {
    this.#changeHandlers.push(handler);
    return this;
  }

  /** The picked option's value. */
  getValue(): string {
    return this.#value.get();
  }

  /** Lets the user change the pick (or, given false, greys the list out). */
  override enabled(value = true): this {
    this.#disabled = !value;
    if (!value) this.#close();
    return super
      .enabled(value)
      .semantics({ disabled: !value, focusable: value, tabIndex: value ? 0 : -1 })
      .opacity(value ? 1 : 0.55)
      .cursor(value ? "pointer" : "default")
      .pointerEvents(value ? "auto" : "none");
  }

  #close(): void {
    this.#request += 1;
    const handle = this.#handle;
    this.#handle = null;
    this.#open.set(false);
    this.semantics({ expanded: false });
    handle?.close();
  }

  #toggle(bounds: { left: number; top: number; right: number; bottom: number }): void {
    if (this.#open.get()) {
      this.#close();
      return;
    }
    if (this.#disabled) return;
    const entries = this.#entries.get();
    if (!entries.some(isSelectOption)) return;

    const request = ++this.#request;
    this.#open.set(true);
    this.semantics({ expanded: true });
    void import("../menu-engine.ts").then(({ openMenu }) => {
      if (request !== this.#request || !this.#open.get()) return;
      const items: MenuItem[] = entries.map((entry) =>
        isSelectOption(entry)
          ? {
              label: entry.label,
              trailingIconName: entry.trailingIcon?.replace(/^px-/, ""),
              current:
                this.#popupStyle === "select" ? entry.value === this.#value.get() : undefined,
              action: () => {
                this.#pick(entry.value);
              },
            }
          : { header: entry.header },
      );
      this.#handle = openMenu(
        {
          anchor:
            this.#popupStyle === "context" ? { ...bounds, bottom: bounds.bottom + 2 } : bounds,
          matchWidth: this.#popupStyle === "select",
          items,
          onClose: () => {
            if (request !== this.#request) return;
            this.#handle = null;
            this.#open.set(false);
            this.semantics({ expanded: false });
          },
        },
        this.requireEnvironment(),
      );
    });
  }

  #pick(value: string): void {
    if (value === this.#value.get()) return;
    this.#value.set(value);
    this.control({ value });
    if (this.#optionsWired)
      this.#options.set(selectIndex(this.#optionsNow(), Number(value), "Select.onChange"));
    for (const handler of this.#changeHandlers) handler(value);
  }

  // ── The classic string-options face ──────────────────────────────────────

  #optionsNow(): StringListState {
    return untrack(() => this.#options.get());
  }

  #applyOptions(next: StringListState): this {
    if (!this.#optionsWired) {
      this.#optionsWired = true;
      this.own(
        effect(() => {
          const state = this.#options.get();
          untrack(() => {
            this.entries(state.items.map((label, index) => ({ value: String(index), label })));
            this.value(state.selectedIndex === null ? "" : String(state.selectedIndex));
          });
        }),
      );
    }
    this.#options.set(next);
    return this;
  }

  /**
   * Replaces the options with one-line texts (the selection is cleared); an
   * option's value is its index.
   *
   * @wren-design row=list
   */
  options(options: string[]): this {
    return this.#applyOptions(replaceItems(this.#optionsNow(), options, "Select.options"));
  }

  /** The options, in the order shown. */
  getOptions(): string[] {
    return [...this.#optionsNow().items];
  }

  /** How many options there are. */
  getOptionCount(): number {
    return this.#optionsNow().items.length;
  }

  /** The option at an index. */
  getOption(index: number): string {
    const items = this.#optionsNow().items;
    if (!Number.isInteger(index) || index < 0 || index >= items.length)
      throw new RangeError(`Select.getOption: no option at ${String(index)}.`);
    return requiredItem(items, index);
  }

  /** The index of an option, or -1. */
  indexOfOption(option: string): number {
    return this.#optionsNow().items.indexOf(option);
  }

  /** Adds an option at the end (in order, when sorted). */
  addOption(option: string): this {
    return this.#applyOptions(addItem(this.#optionsNow(), option, "Select.addOption"));
  }

  /** Adds an option at an index. */
  insertOption(index: number, option: string): this {
    return this.#applyOptions(insertItem(this.#optionsNow(), index, option, "Select.insertOption"));
  }

  /** Changes the option at an index. */
  setOption(index: number, option: string): this {
    return this.#applyOptions(setItem(this.#optionsNow(), index, option, "Select.setOption"));
  }

  /** Removes the option at an index. */
  removeOptionAt(index: number): this {
    return this.#applyOptions(removeItemAt(this.#optionsNow(), index, "Select.removeOptionAt"));
  }

  /** Removes every option. */
  clearOptions(): this {
    return this.#applyOptions(replaceItems(this.#optionsNow(), [], "Select.clearOptions"));
  }

  /**
   * Shows the options in alphabetical order.
   *
   * @wren-design
   */
  sorted(value = true): this {
    return this.#applyOptions(setSorted(this.#optionsNow(), value));
  }

  /** Whether the options are shown sorted. */
  isSorted(): boolean {
    return this.#optionsNow().sorted;
  }

  /** Selects the option at an index (null for none). */
  selectedIndex(index: number | null): this {
    return this.#applyOptions(selectIndex(this.#optionsNow(), index, "Select.selectedIndex"));
  }

  /** The selected option's index, or null. */
  getSelectedIndex(): number | null {
    return this.#optionsNow().selectedIndex;
  }

  /** Selects an option by its text (null for none). */
  selectedOption(option: string | null): this {
    return this.#applyOptions(selectItem(this.#optionsNow(), option, "Select.selectedOption"));
  }

  /** The selected option's text, or null. */
  getSelectedOption(): string | null {
    const state = this.#optionsNow();
    return state.selectedIndex === null ? null : (state.items[state.selectedIndex] ?? null);
  }
}
