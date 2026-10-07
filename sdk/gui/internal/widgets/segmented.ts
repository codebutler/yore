// Segmented widget: one control for picking one of a few values (toolkit
// consolidation PR 5 folded Tabs and ViewToggle in). The look is a variant:
// filter buttons ("tabs", "pill"), a tab strip over a body the caller owns
// ("strip", "subtle"; the tab strip TabbedPane also draws), or icon buttons
// that switch a list between views ("icons").

import { Style } from "../style.ts";
import { effect, signal, type ReadSignal, type Signal } from "../../../std/signal.ts";
import type { WidgetNode } from "../../widget-kernel.ts";
import { Box } from "./box.ts";
import { EmptyNote } from "./empty-note.ts";
import { Button, setButtonRecipe } from "./button.ts";
import { Icon } from "./icon.ts";
import { tabStripRecipe } from "./tab.ts";
import { fillTabStrip, type TabStripFill } from "./tab-strip-fill.ts";
import { accentColor, foregroundColor } from "./widget.ts";

/** How a segmented control is drawn: filter buttons on a flat bar ("tabs",
 *  the default) or as pills ("pill"); a tab strip over a body ("strip", or
 *  the lighter "subtle"); or a bordered row of icon buttons that switch a
 *  list between views ("icons"). */
export type SegmentedVariant = "tabs" | "pill" | "strip" | "subtle" | "icons";

/** How a segmented control is drawn. */
export interface SegmentedOptions {
  /** The look (see `SegmentedVariant`); "tabs" by default. */
  readonly variant?: SegmentedVariant;
}

/** One segment: the value it selects, its label, and (for some looks) a
 *  glyph or a widget after the label. */
export interface SegmentedOption<T extends string> {
  /** What selecting the segment makes the control's value. */
  readonly value: T;
  /** The segment's text (an icon segment's tooltip and name). */
  readonly label: string;
  /** The segment's glyph: what an "icons" segment shows. */
  readonly icon?: string;
  /** A widget after a tab's label, such as a count badge ("strip"/"subtle"). */
  readonly trailing?: WidgetNode;
}

/** The usual pair of views: a list and icons. */
const LIST_AND_ICONS: readonly SegmentedOption<string>[] = [
  { value: "list", icon: "bulletlist", label: "List view" },
  { value: "icons", icon: "grid-2x2", label: "Icon view" },
];

/**
 * A control that picks one of a few values: filter buttons (All / Active /
 * Completed), a tab strip over a body the caller owns, or the icon buttons
 * that switch a list between views. Its `value` is the selected segment's; a
 * click (or, on a tab strip, an arrow key) changes it and reports the new one
 * through `onChange`. A strip over panes that should read as one framed
 * control is a `TabbedPane`.
 *
 * @example
 * ```wren
 * import "gui/bars" for Segmented
 * var filter = Segmented.new([{"value": "all", "label": "All"}, {"value": "done", "label": "Done"}])
 * System.print(filter.value) //> all
 * var views = Segmented.new([{"value": "all", "label": "All"}, {"value": "mine", "label": "Mine"}], {"variant": "strip"})
 * views.value = "mine"
 * System.print(views.value) //> mine
 * ```
 *
 * @example
 * ```ts
 * import { Segmented } from "../../sdk/gui/toolkit.ts";
 * import { signal } from "../../sdk/std/signal.ts";
 * const view = signal("list");
 * const toggle = new Segmented(
 *   [
 *     { value: "list", icon: "bulletlist", label: "List view" },
 *     { value: "icons", icon: "grid-2x2", label: "Icon view" },
 *   ],
 *   { variant: "icons" },
 * )
 *   .bindValue(view)
 *   .onChange((value) => view.set(value));
 * ```
 *
 * @wren-control icon=view-columns size=200x26 min=40x18 event=Change
 * @wren-category Bars
 */
export class Segmented<T extends string = string> extends Box {
  readonly #current: Signal<T>;
  readonly #changeCallbacks: Array<(value: T) => void> = [];
  readonly #variant: SegmentedVariant;
  /** Whether it has nothing to show. */
  readonly #none = signal(false);
  /** The note shown while it has nothing to show. */
  readonly #emptyNote = new EmptyNote(
    () => this.#none.get(),
    (note) => this.relative().child(note),
  );
  #options: readonly SegmentedOption<T>[] = [];
  #buttons: Button[] = [];
  #strip: TabStripFill<T> | null = null;

  /** Makes the control over `options` (for "icons", List and Icons when none
   *  are given), the first selected. */
  constructor(options?: readonly SegmentedOption<NoInfer<T>>[], opts: SegmentedOptions = {}) {
    const variant = opts.variant ?? "tabs";
    super(
      variant === "strip" || variant === "subtle"
        ? tabStripRecipe(variant)
        : variant === "pill"
          ? "segmented-pill-bar"
          : variant === "icons"
            ? "plain"
            : "segmented-bar",
    );
    this.#variant = variant;
    const given =
      options ?? (variant === "icons" ? (LIST_AND_ICONS as readonly SegmentedOption<T>[]) : []);
    this.#current = signal<T>((given[0]?.value ?? "") as T);
    if (variant === "strip" || variant === "subtle") {
      this.semantics({ role: "tablist" });
      this.#strip = fillTabStrip(this, given, this.#current, variant, (value) =>
        this.#report(value),
      );
      this.#options = given;
      this.#none.set(given.length === 0);
    } else if (variant === "icons") {
      this.flexRow()
        .items("stretch")
        .flexNone()
        .border(accentColor(0.35))
        .paintBackground(accentColor(0.06));
      this.#build(given);
    } else this.#build(given);
    this.#emptyNote.set(variant === "strip" || variant === "subtle" ? "No tabs" : "No options");
  }

  /** The look it was made with. */
  getVariant(): SegmentedVariant {
    return this.#variant;
  }

  #report(value: T): void {
    for (const callback of this.#changeCallbacks) callback(value);
  }

  #pick(value: T): void {
    if (this.#current.get() === value) return;
    this.#current.set(value);
    this.#report(value);
  }

  #build(options: readonly SegmentedOption<T>[]): void {
    const current = this.#current;
    for (const button of this.#buttons) button.dispose();
    this.#options = options;
    if (this.#strip) {
      this.#buttons = [];
      this.#strip.set(options);
      this.#none.set(options.length === 0);
      return;
    }
    const icons = this.#variant === "icons";
    this.#buttons = options.map((option, index) => {
      const selected: ReadSignal<boolean> = { get: () => current.get() === option.value };
      const button = icons
        ? new Button()
            .look("ghost")
            .inlineFlex()
            .flexNone()
            .justify("center")
            .minW(0)
            .w(28)
            .p(0)
            .rounded(0)
            .noBorder()
            .lineHeight(1)
            .foreground(foregroundColor())
            .hover(new Style().background(accentColor(0.12)))
            .tooltip(option.label)
            .ariaLabel(option.label)
            .selectedStyle(new Style().background(accentColor(0.22)).foreground(accentColor()))
            .child(new Icon(option.icon ?? "image").w(16).h(16))
        : setButtonRecipe(
            new Button(),
            this.#variant === "pill" ? "segmented-pill-item" : "segmented-item",
          ).text(option.label);
      if (icons && index > 0) button.borderLeft(accentColor(0.35));
      return button.bindPressed(selected).onClick(() => this.#pick(option.value));
    });
    this.#buttons.forEach((button, index) => this.insert(button, index));
    this.#none.set(options.length === 0);
  }

  /**
   * Replaces the segments with one per label (its value is the label). The
   * selected segment stays when a label still carries its value, else the
   * first is selected.
   *
   * @wren-design label=Segments
   */
  segmentLabels(labels: readonly string[]): this {
    this.#build(labels.map((label) => ({ value: label as T, label })));
    if (!this.#options.some((option) => option.value === this.#current.get()))
      this.#current.set((this.#options[0]?.value ?? "") as T);
    return this;
  }

  /** The segments' labels, in order. */
  getSegmentLabels(): readonly string[] {
    return this.#options.map((option) => option.label);
  }

  /**
   * The note shown while it has no segments ("" shows none).
   *
   * @wren-design label=Empty_Text
   * @wren-default "No options"
   */
  empty(text: string): this {
    this.#emptyNote.set(text);
    return this;
  }

  /** The note shown while it has no segments. */
  getEmpty(): string {
    return this.#emptyNote.get();
  }

  /** Follows a signal of the note shown while it has no segments (see `empty`). */
  bindEmpty(text: ReadSignal<string>): this {
    return this.own(effect(() => this.empty(text.get())));
  }

  /** Selects the segment whose value is `value`. */
  value(value: T): this {
    this.#current.set(value);
    return this;
  }

  /** The selected segment's value. */
  getValue(): T {
    return this.#current.get();
  }

  /** `value()` that follows a signal. */
  bindValue(value: ReadSignal<T>): this {
    return this.own(effect(() => this.value(value.get())));
  }

  /**
   * Runs when the user selects another segment, with its value.
   *
   * @wren-design
   */
  onChange(callback: (value: T) => void): this {
    this.#changeCallbacks.push(callback);
    return this;
  }
}
