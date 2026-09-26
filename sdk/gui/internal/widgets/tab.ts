// Retained tab item infrastructure (#950).

import type { ReadSignal, Signal } from "../../../std/signal.ts";
import { effect } from "../../../std/signal.ts";
import { Box } from "./box.ts";
import { Span } from "./span.ts";
import type { TabOption, TabsVariant } from "./tabs-types.ts";

const STRIP_RECIPE = {
  strip: "tabs",
  subtle: "tabs-subtle",
  connected: "tabs-connected",
} as const satisfies Record<TabsVariant, string>;

const TAB_RECIPE = {
  strip: "tab",
  subtle: "tab-subtle",
  connected: "tab-connected",
} as const satisfies Record<TabsVariant, string>;

export function tabStripRecipe(variant: TabsVariant): (typeof STRIP_RECIPE)[TabsVariant] {
  return STRIP_RECIPE[variant];
}

export class Tab<T extends string> extends Box {
  constructor(
    option: TabOption<T>,
    current: Signal<T>,
    variant: TabsVariant,
    onActivate?: (value: T) => void,
  ) {
    super(TAB_RECIPE[variant]);
    const selected: ReadSignal<boolean> = { get: () => current.get() === option.value };
    // A connected tab shrinks when the strip runs out of room, so its label
    // needs a box of its own to ellipsize in (text-overflow does not apply to
    // the tab's own flex container).
    if (variant === "connected") this.child(new Span(option.label).ellipsis().minW(0));
    else this.text(option.label);
    this.semantics({ role: "tab", focusable: true })
      .selected(selected, () => {})
      .onClick(() => {
        current.set(option.value);
        onActivate?.(option.value);
      });
    if (option.trailing) this.child(option.trailing);
  }
}

/** Fills a tablist with one tab per option. The strip is ONE Tab stop, the
 *  selected tab (WAI-ARIA tabs pattern): Left/Right move to the neighbouring
 *  tab (wrapping), Home/End to the first/last, and moving selects — the pane
 *  follows the focus. Enter and Space select the focused tab. */
export function fillTabStrip<T extends string>(
  strip: Box,
  options: readonly TabOption<T>[],
  current: Signal<T>,
  variant: TabsVariant,
  onActivate?: (value: T) => void,
): void {
  const tabs = options.map((option) => new Tab(option, current, variant, onActivate));
  const activate = (index: number) => {
    const value = options[index].value;
    if (current.get() !== value) {
      current.set(value);
      onActivate?.(value);
    }
  };
  tabs.forEach((tab, index) => {
    tab.onKeyEvent((event) => {
      if (event.kind !== "down" || event.composing) return;
      const { ctrl, meta, alt } = event.modifiers;
      if (ctrl || meta || alt) return;
      if (event.key === "Enter" || event.key === " ") {
        activate(index);
        return { type: "consume" };
      }
      const last = tabs.length - 1;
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
      activate(next);
      tabs[next].focus();
      return { type: "consume" };
    });
    strip.child(tab);
  });
  strip.own(
    effect(() => {
      const value = current.get();
      // A value no tab carries leaves the first tab as the stop, so the strip
      // is never unreachable from the keyboard.
      const at = Math.max(
        0,
        options.findIndex((option) => option.value === value),
      );
      tabs.forEach((tab, index) => tab.tabIndex(index === at ? 0 : -1));
    }),
  );
}
