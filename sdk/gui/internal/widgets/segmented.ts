// Segmented widget infrastructure (#950).

import { effect, signal, type ReadSignal, type Signal } from "../../../std/signal.ts";
import { Box } from "./box.ts";
import { EmptyNote } from "./empty-note.ts";
import { Button, setButtonRecipe } from "./button.ts";

/** How a segmented control is drawn. */
export interface SegmentedOptions {
  /** "tabs" (the default: a flat bar of filter tabs) or "pill". */
  readonly variant?: "tabs" | "pill";
}

/** One segment: the value it selects and its label. */
export interface SegmentedOption<T extends string> {
  /** What selecting the segment makes the control's value. */
  readonly value: T;
  /** The segment's text. */
  readonly label: string;
}

/**
 * A row of mutually exclusive filter buttons (All / Active / Completed). Its
 * `value` is the selected segment's; a click changes it and reports the new
 * one through `onChange`.
 *
 * @example
 * ```wren
 * import "gui/bars" for Segmented
 * var filter = Segmented.new([{"value": "all", "label": "All"}, {"value": "done", "label": "Done"}])
 * System.print(filter.value) //> all
 * ```
 *
 * @wren-control icon=view-columns size=200x26 min=40x18 event=Change
 * @wren-category Bars
 */
export class Segmented<T extends string = string> extends Box {
  readonly #current: Signal<T>;
  readonly #changeCallbacks: Array<(value: T) => void> = [];
  /** Whether it was made with nothing to show. */
  readonly #none = signal(false);
  /** "No options" while it has nothing to show. */
  readonly #emptyNote = new EmptyNote(
    () => this.#none.get(),
    (note) => this.relative().child(note),
  );

  readonly #pill: boolean;
  #options: readonly SegmentedOption<T>[] = [];
  #buttons: Button[] = [];

  /** Makes the control over `options`, the first selected. */
  constructor(options: readonly SegmentedOption<NoInfer<T>>[] = [], opts: SegmentedOptions = {}) {
    const pill = opts.variant === "pill";
    super(pill ? "segmented-pill-bar" : "segmented-bar");
    this.#pill = pill;
    this.#current = signal<T>((options[0]?.value ?? "") as T);
    this.#build(options);
  }

  #build(options: readonly SegmentedOption<T>[]): void {
    const current = this.#current;
    for (const button of this.#buttons) button.dispose();
    this.#options = options;
    this.#buttons = options.map((option) => {
      const selected: ReadSignal<boolean> = { get: () => current.get() === option.value };
      return setButtonRecipe(new Button(), this.#pill ? "segmented-pill-item" : "segmented-item")
        .text(option.label)
        .bindPressed(selected)
        .onClick(() => {
          if (current.get() === option.value) return;
          current.set(option.value);
          for (const callback of this.#changeCallbacks) callback(option.value);
        });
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
