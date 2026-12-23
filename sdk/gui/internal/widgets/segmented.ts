// Segmented widget: one control for picking one of a few values (toolkit
// consolidation PR 5 folded Tabs and ViewToggle in). The look is a variant:
// filter buttons ("tabs", "pill", "pill-xs"), a tab strip over a body the caller owns
// ("strip", "subtle"; the tab strip TabbedPane also draws), or icon buttons
// that switch a list between views ("icons").

import { Style } from "../style.ts";
import { effect, root, signal, type ReadSignal, type Signal } from "../../../std/signal.ts";
import type { LayoutState, PaintRecipe, PaintState } from "../../../platform/renderer/types.ts";
import type { WidgetNode } from "../../widget-kernel.ts";
import { Badge } from "./badge.ts";
import { EmptyNote } from "./empty-note.ts";
import { Button, setButtonRecipe } from "./button.ts";
import { Icon } from "./icon.ts";
import { tabStripRecipe } from "./tab.ts";
import { fillTabStrip, type TabStripFill } from "./tab-strip-fill.ts";
import { structuralLimit } from "./structural-input-limit-error.ts";
import { Widget, accentColor, foregroundColor, windowColor } from "./widget.ts";
import { Listeners } from "../listeners.ts";

/** How a segmented control is drawn: filter buttons on a flat bar ("tabs",
 *  the default) or as pills ("pill", "pill-xs" for a toolbar); a tab strip over a body ("strip", or
 *  the lighter "subtle"); or a bordered row of icon buttons that switch a
 *  list between views ("icons"). */
export type SegmentedVariant = "tabs" | "pill" | "pill-xs" | "strip" | "subtle" | "icons";

/** How a segmented control is drawn. */
export interface SegmentedOptions {
  /** The look (see `SegmentedVariant`); "tabs" by default. */
  readonly variant?: SegmentedVariant;
  /** Narrower strip tabs, for a strip in a small window ("strip"/"subtle"). */
  readonly compact?: boolean;
}

/** One segment: the value it selects, its label, and (for some looks) a
 *  glyph or a widget after the label. */
export interface SegmentedOption<T extends string> {
  /** What selecting the segment makes the control's value. */
  readonly value: T;
  /** The segment's text (an icon segment's tooltip and name). */
  readonly label: string;
  /** The segment's glyph: what an "icons" segment shows, and a strip tab's
   *  glyph before its label ("strip"/"subtle"). */
  readonly icon?: string;
  /** A strip tab that shows only its glyph; the label is its tooltip and
   *  name ("strip"/"subtle"). */
  readonly iconOnly?: boolean;
  /** A strip tab that sits at the strip's far end, apart from the tabs before
   *  it, such as a Find tab ("strip"/"subtle"). */
  readonly end?: boolean;
  /** A widget after a tab's label, such as a count badge ("strip"/"subtle"). */
  readonly trailing?: WidgetNode;
}

/** The paint recipe each look starts from. */
function recipeOf(variant: SegmentedVariant): PaintRecipe {
  return variant === "strip" || variant === "subtle"
    ? tabStripRecipe(variant)
    : variant === "pill" || variant === "pill-xs"
      ? "segmented-pill-bar"
      : variant === "icons"
        ? "plain"
        : "segmented-bar";
}

/** The fields of `before` that differ in `after`, with their `before`
 *  values (undefined clears a field the change added). */
function changedFrom<S extends object>(before: S, after: S): Partial<S> {
  const out: Record<string, unknown> = {};
  const a = after as Record<string, unknown>;
  const b = before as Record<string, unknown>;
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)]))
    if (a[key] !== b[key]) out[key] = b[key];
  return out as Partial<S>;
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
export class Segmented<T extends string = string> extends Widget {
  readonly #current: Signal<T | "">;
  readonly #changeCallbacks = new Listeners<(value: T) => void>();
  #variant: SegmentedVariant;
  /** The layout and paint an "icons" row replaced (to restore). */
  #iconFrame: { layout: Partial<LayoutState>; paint: Partial<PaintState> } | null = null;
  /** Whether it has nothing to show. */
  readonly #none = signal(false);
  /** The note shown while it has nothing to show. */
  readonly #emptyNote = new EmptyNote(
    () => this.#none.get(),
    (note) => this.relative().child(note),
  );
  #options: readonly SegmentedOption<T>[] = [];
  /** The glyphs given apart from the segments (`segmentIcons`). */
  #icons: readonly string[] = [];
  /** What each segment's badge says, in their order (`segmentBadges`). */
  readonly #badges = signal<readonly string[]>([]);
  /** Whether badges were ever given: only then do the tabs carry them. */
  #badged = false;
  /** How many of the last segments are glyphs at the strip's far end. */
  #endIcons = 0;
  #buttons: Button[] = [];
  #strip: TabStripFill<T> | null = null;
  #compact = false;

  /** Makes the control over `options` (for "icons", List and Icons when none
   *  are given), the first selected. */
  constructor(options?: readonly SegmentedOption<NoInfer<T>>[], opts: SegmentedOptions = {}) {
    const variant = opts.variant ?? "tabs";
    super("box", recipeOf(variant));
    this.#variant = variant;
    this.#compact = opts.compact ?? false;
    const given =
      options ?? (variant === "icons" ? (LIST_AND_ICONS as readonly SegmentedOption<T>[]) : []);
    structuralLimit("Segmented", given.length, 128);
    this.#current = signal<T | "">(given[0]?.value ?? "");
    this.#look(given);
  }

  /**
   * Sets how the control is drawn (see `SegmentedVariant`). Its segments and
   * value stay; an "icons" control with no segments gets List and Icons.
   *
   * @wren-design
   * @wren-default tabs
   */
  variant(value: SegmentedVariant): this {
    if (value === this.#variant) return this;
    this.#clearLook();
    this.#variant = value;
    this.paint({ recipe: recipeOf(value) });
    const options =
      value === "icons" && this.#options.length === 0
        ? (LIST_AND_ICONS as readonly SegmentedOption<T>[])
        : this.#options;
    if (!options.some((option) => option.value === this.#current.get()) && options[0])
      this.#current.set(options[0].value);
    this.#look(options);
    return this;
  }

  /** Takes the look out: its tab strip, its buttons, and the frame an icon
   *  row draws. */
  #clearLook(): void {
    if (this.#strip) {
      this.#strip.dispose();
      this.#strip = null;
      this.semantics({ role: undefined });
    }
    for (const button of this.#buttons) button.dispose();
    this.#buttons = [];
    if (this.#iconFrame) {
      this.layout(this.#iconFrame.layout).paint(this.#iconFrame.paint);
      this.#iconFrame = null;
    }
  }

  /**
   * Draws a tab strip's tabs narrower, for a strip in a small window
   * ("strip" or "subtle").
   *
   * @wren-design label=Compact_Tabs
   */
  compact(on = true): this {
    if (on === this.#compact) return this;
    this.#compact = on;
    if (!this.#strip) return this;
    this.#clearLook();
    this.#look(this.#options);
    return this;
  }

  /** Whether a tab strip's tabs are drawn narrower. */
  isCompact(): boolean {
    return this.#compact;
  }

  /** The look (`variant`). */
  getVariant(): SegmentedVariant {
    return this.#variant;
  }

  /** Builds the current variant's look over `options`, in a root of its own:
   *  a segment's bindings end with the segment. A setter often runs in a
   *  caller's effect (`bindSegmentBadges`), whose next run would otherwise
   *  stop them. */
  #look(options: readonly SegmentedOption<T>[]): void {
    root(() => {
      this.#buildLook(options);
    });
  }

  #buildLook(options: readonly SegmentedOption<T>[]): void {
    structuralLimit("Segmented", options.length, 128);
    const variant = this.#variant;
    if (variant === "strip" || variant === "subtle") {
      this.semantics({ role: "tablist" });
      this.#strip = fillTabStrip(
        this,
        this.#drawn(options),
        this.#current,
        variant,
        (value) => {
          this.#report(value);
        },
        this.#compact,
      );
      if (!this.isEnabled()) this.#strip.enabled(false);
      this.#options = options;
      this.#none.set(options.length === 0);
      return;
    }
    if (variant === "icons") {
      // What the row's frame replaces, so another look can put it back.
      const layout = { ...this.state.layout };
      const paint = { ...this.state.paint };
      // As tall as a toolbar field (24px, the path bar's toolbar size): the
      // segments stretch to it, so they are not pinched to their 16px glyph.
      this.flexRow()
        .items("stretch")
        .flexNone()
        .minH(24)
        .border(accentColor(0.35))
        .paintBackground(accentColor(0.06));
      this.#iconFrame = {
        layout: changedFrom(layout, this.state.layout),
        paint: changedFrom(paint, this.state.paint),
      };
    }
    this.#buildSegments(options);
  }

  /** The segments as drawn: one with no glyph of its own has its
   *  `segmentIcons` one, and a strip's tabs their badges and places. */
  #drawn(options: readonly SegmentedOption<T>[]): readonly SegmentedOption<T>[] {
    const strip = this.#strip !== null || this.#variant === "strip" || this.#variant === "subtle";
    const firstEnd = options.length - this.#endIcons;
    return options.map((option, index) => {
      const icon = option.icon ?? this.#icons[index];
      const atEnd = strip && index >= firstEnd;
      return {
        ...option,
        ...(icon ? { icon } : {}),
        // Only the first of them is pushed away: the rest follow it.
        ...(atEnd && index === Math.max(0, firstEnd) ? { end: true } : {}),
        ...(atEnd && icon ? { iconOnly: true } : {}),
        ...(strip && this.#badged && !option.trailing ? { trailing: this.#badge(index) } : {}),
      };
    });
  }

  /** Segment `index`'s badge: hidden while it says nothing. */
  #badge(index: number): Badge {
    const text = { get: () => this.#badges.get()[index] ?? "" };
    return new Badge()
      .background(accentColor(0.9))
      .foreground(windowColor())
      .bindText(text)
      .bindVisible({ get: () => text.get() !== "" });
  }

  #report(value: T): void {
    for (const callback of this.#changeCallbacks.values()) callback(value);
  }

  #pick(value: T): void {
    if (this.#current.get() === value) return;
    this.#current.set(value);
    this.#report(value);
  }

  /** Rebuilds the segments of the look it has (in a root: see `#look`). */
  #build(options: readonly SegmentedOption<T>[]): void {
    root(() => {
      this.#buildSegments(options);
    });
  }

  #buildSegments(options: readonly SegmentedOption<T>[]): void {
    structuralLimit("Segmented", options.length, 128);
    const current = this.#current;
    for (const button of this.#buttons) button.dispose();
    this.#options = options;
    if (this.#strip) {
      this.#buttons = [];
      this.#strip.set(this.#drawn(options));
      this.#none.set(options.length === 0);
      return;
    }
    const icons = this.#variant === "icons";
    this.#buttons = this.#drawn(options).map((option, index) => {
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
            this.#variant === "pill" || this.#variant === "pill-xs"
              ? "segmented-pill-item"
              : "segmented-item",
          ).text(option.label);
      if (this.#variant === "pill-xs") button.size(11).lineHeight(1);
      if (icons && index > 0) button.borderLeft(accentColor(0.35));
      // A disabled control's segments are disabled too: each dims and takes
      // no press (its recipe's disabled look).
      if (!this.isEnabled()) button.enabled(false);
      return button.bindPressed(selected).onClick(() => {
        this.#pick(option.value);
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
      this.#current.set(this.#options[0]?.value ?? "");
    return this;
  }

  /** The segments' labels, in order. */
  getSegmentLabels(): readonly string[] {
    return this.#options.map((option) => option.label);
  }

  /**
   * The segments' glyphs, a `px-` icon name each, in their order: what an
   * "icons" control shows for each (its label is then the tooltip), and a
   * strip tab's glyph before its label. A segment with a glyph of its own
   * keeps it.
   *
   * @wren-design label=Segment_Icons
   */
  segmentIcons(names: readonly string[]): this {
    this.#icons = [...names];
    this.#build(this.#options);
    return this;
  }

  /** The glyphs given with `segmentIcons`. */
  getSegmentIcons(): readonly string[] {
    return this.#icons;
  }

  /**
   * What the badge after each segment's label says, in their order ("" shows
   * none): how many things are new behind a tab. For a tab strip ("strip"
   * or "subtle").
   *
   * @wren-design label=Segment_Badges
   */
  segmentBadges(texts: readonly string[]): this {
    this.#badges.set([...texts]);
    if (!this.#badged && texts.some((text) => text !== "")) {
      this.#badged = true;
      this.#build(this.#options);
    }
    return this;
  }

  /** What the segments' badges say. */
  getSegmentBadges(): readonly string[] {
    return this.#badges.get();
  }

  /** `segmentBadges()` that follows a signal. */
  bindSegmentBadges(texts: ReadSignal<readonly string[]>): this {
    return this.own(effect(() => this.segmentBadges(texts.get())));
  }

  /**
   * How many segments, counted from the last, sit at a tab strip's far end
   * as their glyphs alone (each one's label is its tooltip), such as Find.
   * For a tab strip ("strip" or "subtle").
   *
   * @wren-design label=End_Icons
   */
  endIcons(count: number): this {
    this.#endIcons = Math.max(0, Math.floor(count));
    this.#build(this.#options);
    return this;
  }

  /** How many segments sit at the strip's far end as glyphs. */
  getEndIcons(): number {
    return this.#endIcons;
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

  /**
   * Selects the segment whose value is `value`.
   *
   * @wren-design label=Selected row=text
   * @wren-default ""
   */
  value(value: T): this {
    this.#current.set(value);
    return this;
  }

  /** Enables or disables the control and every segment (a disabled one
   *  dims). */
  override enabled(value = true): this {
    super.enabled(value);
    for (const button of this.#buttons) button.enabled(value);
    this.#strip?.enabled(value);
    return this;
  }

  /** The selected segment's value.
   *  @wren-type String */
  getValue(): T | "" {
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
    this.#changeCallbacks.add(callback);
    return this;
  }
}
