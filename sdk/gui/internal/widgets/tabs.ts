// Retained Tabs widget (#950).

import { effect, signal, type ReadSignal } from "../../../std/signal.ts";
import { Box } from "./box.ts";
import { EmptyNote } from "./empty-note.ts";
import { tabStripRecipe } from "./tab.ts";
import { fillTabStrip, type TabStripFill } from "./tab-strip-fill.ts";
import type { TabOption, TabsOptions } from "./tabs-types.ts";

/**
 * A bare tab strip over a body the caller owns. Its `value` is the selected
 * tab's value; a click or an arrow key changes it and reports the new one
 * through `onChange`. It has no panel to connect to, so it draws `strip` (or
 * `subtle`); a strip over panes that should read as one framed control is a
 * `TabbedPane`.
 *
 * @example
 * ```wren
 * import "gui/bars" for Tabs
 * var views = Tabs.new([{"value": "all", "label": "All"}, {"value": "mine", "label": "Mine"}])
 * System.print(views.value) //> all
 * views.value = "mine"
 * System.print(views.value) //> mine
 * ```
 *
 * @example
 * ```ts
 * import { Tabs } from "../../sdk/gui/toolkit.ts";
 * import { signal } from "../../sdk/std/signal.ts";
 * const view = signal("all");
 * const tabs = new Tabs([{ value: "all", label: "All" }, { value: "mine", label: "Mine" }])
 *   .bindValue(view)
 *   .onChange((value) => view.set(value));
 * ```
 *
 * @wren-control icon=tab size=240x28 min=40x20 event=Change
 * @wren-category Bars
 */
export class Tabs<T extends string = string> extends Box {
  readonly #current;
  readonly #changeCallbacks: Array<(value: T) => void> = [];
  readonly #fill: TabStripFill<T>;
  /** Whether it was made with nothing to show. */
  readonly #none = signal(false);
  /** "No tabs" while it has nothing to show. */
  readonly #emptyNote = new EmptyNote(
    () => this.#none.get(),
    (note) => this.relative().child(note),
  );

  /** Makes a strip of the tabs `options`, the first selected. */
  constructor(options: readonly TabOption<NoInfer<T>>[] = [], opts: TabsOptions = {}) {
    const variant = opts.variant === "subtle" || opts.subtle === true ? "subtle" : "strip";
    super(tabStripRecipe(variant));
    this.#current = signal<T>((options[0]?.value ?? "") as T);
    this.semantics({ role: "tablist" });
    this.#fill = fillTabStrip(this, options, this.#current, variant, (value) => {
      for (const callback of this.#changeCallbacks) callback(value);
    });
    this.#none.set(options.length === 0);
  }

  /**
   * Replaces the tabs with one per label (its value is the label). The
   * selected tab stays when a label still carries its value, else the first
   * is selected.
   *
   * @wren-design label=Tabs
   */
  tabLabels(labels: readonly string[]): this {
    const options = labels.map((label) => ({ value: label as T, label }));
    this.#fill.set(options);
    this.#none.set(options.length === 0);
    if (!options.some((option) => option.value === this.#current.get()))
      this.#current.set((options[0]?.value ?? "") as T);
    return this;
  }

  /** The tabs' labels, in order. */
  getTabLabels(): readonly string[] {
    return this.#fill.options.map((option) => option.label);
  }

  /**
   * The note shown while it has no tabs ("" shows none).
   *
   * @wren-design label=Empty_Text
   * @wren-default "No tabs"
   */
  empty(text: string): this {
    this.#emptyNote.set(text);
    return this;
  }

  /** The note shown while it has no tabs. */
  getEmpty(): string {
    return this.#emptyNote.get();
  }

  /** Follows a signal of the note shown while it has no tabs (see `empty`). */
  bindEmpty(text: ReadSignal<string>): this {
    return this.own(effect(() => this.empty(text.get())));
  }

  /** Selects the tab whose value is `value`. */
  value(value: T): this {
    this.#current.set(value);
    return this;
  }

  /** The selected tab's value. */
  getValue(): T {
    return this.#current.get();
  }

  /** `value()` that follows a signal. */
  bindValue(value: ReadSignal<T>): this {
    return this.own(effect(() => this.value(value.get())));
  }

  /**
   * Runs when the user selects another tab, with its value.
   *
   * @wren-design
   */
  onChange(callback: (value: T) => void): this {
    this.#changeCallbacks.push(callback);
    return this;
  }
}
