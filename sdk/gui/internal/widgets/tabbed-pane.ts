// Retained TabbedPane widget (#950).

import { effect, signal, type ReadSignal, type Signal } from "../../../std/signal.ts";
import { Box } from "./box.ts";
import { EmptyNote } from "./empty-note.ts";
import { tabStripRecipe } from "./tab.ts";
import { fillTabStrip, type TabStripFill } from "./tab-strip-fill.ts";
import type { TabOption, TabsOptions, TabsVariant } from "./tabs-types.ts";
import type { Widget } from "./widget.ts";

/** A strip of tabs over a host that holds their panes.
 *
 * The widget itself is only the STRIP — placing it is how a caller decides
 * whether the tabs sit above a body, inside a rail header, or beside
 * something else. `panes` is the body: `pane()` parents into it as well as
 * binding visibility, so a caller places two children and never repeats the
 * pane list. It is an ordinary Box, styled per caller when the majority
 * column shape is not what this surface wants (Spin's dev panes lay out in a
 * row, Help's rail scrolls).
 *
 * By default the strip is the flat tinted bar (`variant: "strip"`) and
 * `panes` is unframed: the look of a fixed option strip over a body (Help's
 * Contents/Index/Search rail). `variant: "subtle"` is the lighter strip for
 * sub-panels.
 *
 * `variant: "connected"` opts into the classic CONNECTED tab control, for
 * property sheets and dialogs (Wrench's New Project, the settings panels):
 * the strip draws the frame's top rule, `panes` draws the other three sides
 * on the window colour, and the selected tab shares that colour and breaks
 * the rule under it. So place `panes` directly under the strip — no `gap`
 * between them, or the join opens — and pad inside `panes`, not around the
 * strip. When the control fills a window or rail edge to edge, inset the
 * pair from that edge so the frame does not double the window's own
 * border.
 *
 * @example
 * ```wren
 * import "gui/toolkit" for TabbedPane, Label, Column
 * var tabs = TabbedPane.new([{"value": "a", "label": "General"}, {"value": "b", "label": "Advanced"}])
 * tabs.pane("a", Label.new("General settings")).pane("b", Label.new("Advanced settings"))
 * var sheet = Column.new().child(tabs).child(tabs.panes)
 * System.print(tabs.value) //> a
 * ```
 *
 * @wren-control icon=tab-sharp size=280x180 min=60x40 event=Change
 * @wren-category Layout
 */
export class TabbedPane<T extends string = string> extends Box {
  /** The pane host. Place it where the body goes. Defaults to the shape every caller had built by hand: a
   *  column that claims the remaining space and may shrink below its content;
   *  framed when the tabs are connected. */
  readonly panes: Box;

  readonly #current: Signal<T>;
  readonly #changeCallbacks: Array<(value: T) => void> = [];
  readonly #fill: TabStripFill<T>;
  /** Whether it was made with no tabs. */
  readonly #none = signal(false);
  /** "No tabs" while it has none. */
  readonly #emptyNote = new EmptyNote(
    () => this.#none.get(),
    (note) => this.relative().child(note),
  );

  /** Makes a strip of the tabs `options`, the first selected, and its empty pane host. */
  constructor(options: readonly TabOption<NoInfer<T>>[] = [], opts: TabsOptions = {}) {
    const variant: TabsVariant = opts.subtle === true ? "subtle" : (opts.variant ?? "strip");
    super(tabStripRecipe(variant));
    this.panes = new Box(variant === "connected" ? "tab-panel" : "plain").flexCol().grow().minH(0);
    const current = signal<T>((options[0]?.value ?? "") as T);
    this.#current = current;
    this.semantics({ role: "tablist" });
    this.#fill = fillTabStrip(this, options, current, variant, (value) => {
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

  /** Adds `widget` to the pane host, shown while the tab `value` is selected. */
  pane(value: T, widget: Widget): this {
    widget.bindVisible({ get: () => this.#current.get() === value });
    this.panes.child(widget);
    return this;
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
