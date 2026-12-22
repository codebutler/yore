// Retained TabbedPane widget (#950).

import { effect, signal, type ReadSignal, type Signal } from "../../../std/signal.ts";
import { Box } from "./box.ts";
import { EmptyNote } from "./empty-note.ts";
import { tabStripRecipe } from "./tab.ts";
import { fillTabStrip, type TabStripFill } from "./tab-strip-fill.ts";
import { structuralLimit } from "./structural-input-limit-error.ts";
import type { TabOption, TabsOptions, TabsVariant } from "./tabs-types.ts";
import { Widget } from "./widget.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { Listeners } from "../listeners.ts";

/** A tab control: a strip of tabs over the pages they show, one widget.
 *
 * Sizes to the visible page in a content-sized parent, or fills the space
 * a sized parent gives it. The tab strip keeps its height; the page area
 * can shrink below its content.
 *
 * `pane(value, widget)` adds a page, shown while tab `value` is selected. A
 * placed TabbedPane in a designer holds the form's controls in its pages:
 * each tab's page is a slot named after the tab (`@wren-slot`, keyed by the
 * Tabs row), so a control dropped on a page stays on it.
 *
 * `strip` and `panes` are its two parts, for a caller whose surface wants
 * them shaped differently (Spin's dev panes lay out in a row, Help's rail
 * strip does not grow). By default the strip is the flat tinted bar
 * (`variant: "strip"`) and the pages are unframed: a fixed option strip over
 * a body (Help's Contents/Index/Search rail). `variant: "subtle"` is the
 * lighter strip for sub-panels.
 *
 * `variant: "connected"` is the classic CONNECTED tab control, for property
 * sheets and dialogs (Wrench's New Project, the settings panels): the strip
 * draws the frame's top rule, the pages draw the other three sides on the
 * window colour, and the selected tab shares that colour and breaks the
 * rule under it. Pad inside `panes`, not around the control. When it fills
 * a window or rail edge to edge, inset it from that edge so the frame does
 * not double the window's own border.
 * `variant: "connected-bottom"` reverses that frame for tabs below the page.
 *
 * @example
 * ```wren
 * import "gui/toolkit" for Text
 * import "gui/layout" for TabbedPane
 * var tabs = TabbedPane.new([{"value": "a", "label": "General"}, {"value": "b", "label": "Advanced"}])
 * tabs.pane("a", Text.new("General settings")).pane("b", Text.new("Advanced settings"))
 * System.print(tabs.value) //> a
 * ```
 *
 * @wren-control icon=tab-sharp size=280x180 min=60x40 event=Change
 * @wren-category Layout
 * @wren-container
 */
export class TabbedPane<T extends string = string> extends Widget {
  /** The tabs. */
  readonly strip: Box;
  /** The pages: a column that claims the remaining space and may shrink
   *  below its content; framed when the tabs are connected. */
  readonly panes: Box;

  readonly #current: Signal<T | "">;
  readonly #changeCallbacks = new Listeners<(value: T) => void>();
  readonly #fill: TabStripFill<T>;
  /** Whether it was made with no tabs. */
  readonly #none = signal(false);
  /** "No tabs" while it has none. */
  readonly #emptyNote = new EmptyNote(
    () => this.#none.get(),
    (note) => this.relative().child(note),
  );

  /** Makes a strip of the tabs `options`, the first selected, over their empty pages. */
  constructor(options: readonly TabOption<NoInfer<T>>[] = [], opts: TabsOptions = {}) {
    const variant: TabsVariant = opts.subtle === true ? "subtle" : (opts.variant ?? "strip");
    super("box");
    structuralLimit("TabbedPane", options.length, 128);
    this.strip = new Box(tabStripRecipe(variant)).flexNone();
    this.panes = new Box(
      variant === "connected"
        ? "tab-panel"
        : variant === "connected-bottom"
          ? "tab-panel-bottom"
          : "plain",
    )
      .flexCol()
      .growAuto()
      .minH(0);
    const current = signal<T | "">(options[0]?.value ?? "");
    this.#current = current;
    widgetKernel(this.strip).semantics({ role: "tablist" });
    this.#fill = fillTabStrip(this.strip, options, current, variant, (value) => {
      for (const callback of this.#changeCallbacks.values()) callback(value);
    });
    this.#none.set(options.length === 0);
    // Keep the page's intrinsic size when the parent sizes itself from its
    // content (dialogs), while still filling/shrinking in a sized window.
    // A zero flex basis erases this contribution in the browser.
    this.flexCol().items("stretch").growAuto().minW(0).minH(0).children([this.strip, this.panes]);
  }

  /**
   * Replaces the tabs with one per label (its value is the label). The
   * selected tab stays when a label still carries its value, else the first
   * is selected.
   *
   * @wren-design label=Tabs
   */
  tabLabels(labels: readonly string[]): this {
    structuralLimit("TabbedPane", labels.length, 128);
    const options = labels.map((label) => ({ value: label as T, label }));
    this.#fill.set(options);
    this.#none.set(options.length === 0);
    if (!options.some((option) => option.value === this.#current.get()))
      this.#current.set(options[0]?.value ?? "");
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

  /**
   * Adds `widget` as the page of tab `value`, shown while that tab is
   * selected.
   *
   * @wren-slot widget value=tabLabels Page
   */
  pane(value: T, widget: Widget): this {
    structuralLimit("TabbedPane pages", this.panes.childNodes.length + 1, 128);
    widget.bindVisible({ get: () => this.#current.get() === value });
    this.panes.child(widget);
    return this;
  }

  /**
   * Selects the tab whose value is `value` (in a designer, the page shown);
   * "" selects the first.
   *
   * @wren-design label=Selected_Tab
   */
  value(value: T): this {
    this.#current.set(value === "" ? (this.#fill.options[0]?.value ?? value) : value);
    return this;
  }

  /** The selected tab's value.
   *  @wren-type String */
  getValue(): T | "" {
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
    this.#changeCallbacks.add(callback);
    return this;
  }
}
