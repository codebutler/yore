// A tablist's tabs, rebuildable: one Tab per option, the strip's keyboard
// (one Tab stop, arrows move and select), and the » overflow (#950, G2).

import type { Signal } from "../../../std/signal.ts";
import { effect, signal, untrack } from "../../../std/signal.ts";
import type { Widget } from "./widget.ts";
import { Tab } from "./tab.ts";
import { TabStripOverflow } from "./tab-strip-overflow.ts";
import type { TabOption, TabsVariant } from "./tabs-types.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { requiredItem } from "../../../std/array.ts";

/** Fills a tablist with one tab per option. The strip is ONE Tab stop, the
 *  selected tab (WAI-ARIA tabs pattern): Left/Right move to the neighbouring
 *  tab (wrapping), Home/End to the first/last, and moving selects — the pane
 *  follows the focus. Enter and Space select the focused tab.
 *
 *  When the tabs do not fit, the ones that do not are listed in a » menu
 *  button at the strip's end (`TabStripOverflow`); the selected tab always
 *  shows, so stepping past the edge brings the next tab in.
 *
 *  `set` replaces the tabs (a strip whose tabs are a list the user edits:
 *  a Wrench Tabs control's Tabs row); the overflow and the strip's effects
 *  are made once and follow the current tabs. */
export class TabStripFill<T extends string> {
  readonly #strip: Widget;
  readonly #current: Signal<T | "">;
  readonly #variant: TabsVariant;
  readonly #onActivate: ((value: T) => void) | undefined;
  readonly #compact: boolean;
  readonly #overflow: TabStripOverflow;
  /** Bumped when the tabs are replaced, so the effects re-run. */
  readonly #version = signal(0);
  #options: readonly TabOption<T>[] = [];
  #tabs: Tab<T>[] = [];
  /** Whether the strip is enabled: its tabs follow, rebuilt ones too. */
  #enabled = true;
  readonly #effects: (() => void)[] = [];

  constructor(
    strip: Widget,
    current: Signal<T | "">,
    variant: TabsVariant,
    onActivate?: (value: T) => void,
    compact = false,
  ) {
    this.#strip = strip;
    this.#current = current;
    this.#variant = variant;
    this.#onActivate = onActivate;
    this.#compact = compact;
    this.#overflow = new TabStripOverflow({
      strip,
      // After the tabs, centred across the strip (a connected strip sits its
      // tabs on the rule; the » is not a tab).
      place: (button) => strip.child(button),
      tabs: () =>
        this.#tabs.map((widget, index) => ({
          widget,
          label: requiredItem(this.#options, index).label,
          icon: requiredItem(this.#options, index).icon,
        })),
      selected: () => this.#options.findIndex((option) => option.value === current.get()),
      activate: (index) => {
        this.#activate(index);
      },
      scrollOnNarrow: variant === "connected" || variant === "connected-bottom",
    });
    // Synchronous, so a key that selects a tab past the edge can focus it.
    this.#own(
      effect(() => {
        current.get();
        this.#version.get();
        this.#overflow.reflow("selected");
      }),
    );
    this.#own(
      effect(() => {
        const value = current.get();
        this.#version.get();
        // A value no tab carries leaves the first tab as the stop, so the strip
        // is never unreachable from the keyboard.
        const at = Math.max(
          0,
          this.#options.findIndex((option) => option.value === value),
        );
        this.#tabs.forEach((tab, index) => tab.tabIndex(index === at ? 0 : -1));
      }),
    );
  }

  #own(dispose: () => void): void {
    this.#effects.push(dispose);
    this.#strip.own(dispose);
  }

  /** Takes the tabs, the » button and the strip's effects out: the strip
   *  is something else now (a Segmented that changed its look). */
  dispose(): void {
    for (const stop of this.#effects.splice(0)) stop();
    this.#overflow.dispose();
    for (const tab of this.#tabs) tab.dispose();
    this.#tabs = [];
    this.#options = [];
  }

  /** The tabs shown. */
  get options(): readonly TabOption<T>[] {
    return this.#options;
  }

  /** Enables or disables every tab (a disabled one dims and takes no press). */
  enabled(on: boolean): void {
    this.#enabled = on;
    for (const tab of this.#tabs) tab.enabled(on);
  }

  /** Replaces the tabs (in front of the strip's other children). */
  set(options: readonly TabOption<T>[]): void {
    for (const tab of this.#tabs) tab.dispose();
    this.#options = options;
    this.#tabs = options.map(
      (option) => new Tab(option, this.#current, this.#variant, this.#onActivate, this.#compact),
    );
    if (!this.#enabled) for (const tab of this.#tabs) tab.enabled(false);
    this.#tabs.forEach((tab, index) => {
      widgetKernel(tab).onKeyEvent((event) => {
        if (event.kind !== "down" || event.composing) return;
        const { ctrl, meta, alt } = event.modifiers;
        if (ctrl || meta || alt) return;
        if (event.key === "Enter" || event.key === " ") {
          this.#activate(index);
          return { type: "consume" };
        }
        const last = this.#tabs.length - 1;
        const next =
          event.key === "ArrowRight"
            ? index === last
              ? 0
              : index + 1
            : event.key === "ArrowLeft"
              ? index === 0
                ? last
                : index - 1
              : event.key === "Home"
                ? 0
                : event.key === "End"
                  ? last
                  : null;
        if (next === null) return;
        this.#activate(next);
        requiredItem(this.#tabs, next).focus();
        return { type: "consume" };
      });
      this.#strip.insert(tab, index);
      this.#overflow.watch(tab);
    });
    this.#version.set(untrack(() => this.#version.get()) + 1);
  }

  #activate(index: number): void {
    const value = requiredItem(this.#options, index).value;
    if (this.#current.get() !== value) {
      this.#current.set(value);
      this.#onActivate?.(value);
    }
  }
}

/** A tablist of `options` (see `TabStripFill`). */
export function fillTabStrip<T extends string>(
  strip: Widget,
  options: readonly TabOption<T>[],
  current: Signal<T | "">,
  variant: TabsVariant,
  onActivate?: (value: T) => void,
  compact = false,
): TabStripFill<T> {
  const fill = new TabStripFill(strip, current, variant, onActivate, compact);
  fill.set(options);
  return fill;
}
