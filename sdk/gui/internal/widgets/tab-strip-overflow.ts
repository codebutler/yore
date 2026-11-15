// Tab strip overflow: the » button every tab strip gets (Tabs, TabbedPane,
// DocumentTabs).
//
// When the tabs do not fit, the strip shows one contiguous run of them and a
// » menu button (the Toolbar's overflow glyph and the menu-caret standard)
// lists the rest; choosing one selects it, and the run scrolls to bring it in.
// The selected tab is always in the run, so arrow keys past the edge slide it.
// Which run is pure logic (`../tab-overflow.ts`); this measures and applies it.
//
// Tabs outside the run are hidden in place, not re-parented as Toolbar does:
// no app hides a tab itself, and DocumentTabs' keyed rows are re-placed by
// their reconciler on every list change. Nothing here is renderer code — a
// hidden widget, `measure()` and a menu button are realized by every renderer.
// A connected strip keeps its shrink-and-ellipsize behaviour: tabs overflow
// only once they are at their minimum width and still do not fit.

import { flagLog } from "../../../platform/perf-debug.ts";
import type { MenuItem } from "../menu-engine.ts";
import { hiddenTabs, tabOverflow, type TabOverflowResult } from "../tab-overflow.ts";
import { toolButtonRows, Button } from "./button.ts";
import type { Widget } from "./widget.ts";

/** `localStorage["yore.tabs.overflowDebug"]="1"` traces every reflow: why it
 *  ran, what it measured, which tabs it hid (`[tabs-overflow]`). */
export const TABS_OVERFLOW_DEBUG = "yore.tabs.overflowDebug";
const dbg = (...values: unknown[]) => {
  flagLog(TABS_OVERFLOW_DEBUG, "tabs-overflow", ...values);
};

function requiredAt<T>(items: readonly T[], index: number, label: string): T {
  const item = items[index];
  if (item === undefined) throw new RangeError(`${label} ${String(index)} is missing`);
  return item;
}

export interface OverflowTab {
  readonly widget: Widget;
  readonly label: string;
  /** Shown beside the label in the » menu. */
  readonly icon?: string;
}

export interface TabStripOverflowOptions {
  /** The box the tabs are laid out in; they fit into its width. */
  readonly strip: Widget;
  /** Puts the » button in place, the first time the strip overflows (so a
   *  strip that never does holds only its tabs): inside the strip after the
   *  tabs, or next to it. */
  readonly place: (button: Button) => void;
  /** The tabs, in strip order. */
  readonly tabs: () => readonly OverflowTab[];
  /** The selected tab's index, -1 for none. */
  readonly selected: () => number;
  /** Selects a tab — the strip's own path, so its change callbacks run. */
  readonly activate: (index: number) => void;
}

export class TabStripOverflow {
  readonly #opts: TabStripOverflowOptions;
  #button: Button | null = null;
  /** The first tab the last reflow showed: the strip's kept scroll position. */
  #first = 0;
  #measuring = false;
  #disposed = false;

  constructor(opts: TabStripOverflowOptions) {
    this.#opts = opts;
    // Resize events bubble: the strip hears its own and every watched tab's.
    opts.strip.onResize(() => {
      if (!this.#measuring) this.reflow("resize");
    });
  }

  /** Stops reflowing and removes the » button: the strip no longer lays
   *  these tabs out (a Segmented that changed its look). */
  dispose(): void {
    this.#disposed = true;
    this.#button?.dispose();
    this.#button = null;
  }

  /** The » menu button, once the strip has overflowed. */
  get button(): Button | null {
    return this.#button;
  }

  /** Reflow when this tab's size changes (a live title, a badge, a font that
   *  finished loading). */
  watch(tab: Widget): void {
    tab.onResize(() => {});
  }

  /** Measure the tabs and show the run that fits. Synchronous, so a caller
   *  that selects a tab and then focuses it finds it on screen. */
  reflow(why = "reflow"): void {
    const { strip } = this.#opts;
    if (this.#disposed || this.#measuring || strip.lifecycle !== "mounted") return;
    const tabs = this.#opts.tabs();
    this.#measuring = true;
    try {
      for (const tab of tabs) tab.widget.hidden(false);
      this.#button?.hidden(true);
      if (!tabs.length) return;
      // Measure from the start: a strip the focus scrolled would shift the
      // first tab off its inset. Best effort: a renderer that cannot scroll
      // this node still measures it.
      try {
        strip.scrollTo(0, 0);
      } catch {
        // not a scroll container
      }
      const host = strip.measure();
      const rects = tabs.map((tab) => tab.widget.measure());
      const firstRect = requiredAt(rects, 0, "Measured tab rectangle");
      const inset = Math.max(0, firstRect.left - host.left);
      const gap =
        rects.length > 1
          ? Math.max(0, requiredAt(rects, 1, "Measured tab rectangle").left - firstRect.right)
          : 0;
      const available = host.right - inset - firstRect.left;
      const base = {
        widths: rects.map((rect) => rect.width),
        gap,
        available,
        more: 0,
        selected: this.#opts.selected(),
        first: this.#first,
      };
      let result: TabOverflowResult = tabOverflow(base);
      if (result.overflowing) {
        const button = this.#ensureButton();
        button.hidden(false);
        // Inside the strip the » takes its width and a gap from the tabs;
        // beside it, the strip itself has shrunk by the button's room.
        const more =
          button.parent === strip
            ? button.measure().width + gap
            : Math.max(0, host.right - strip.measure().right);
        result = tabOverflow({ ...base, more });
      }
      this.#first = result.overflowing ? result.first : 0;
      const hidden = hiddenTabs(result, tabs.length);
      for (const index of hidden) requiredAt(tabs, index, "Overflow tab").widget.hidden(true);
      dbg(strip.id, why, {
        available,
        widths: base.widths,
        selected: base.selected,
        shown: [result.first, result.last],
        hidden,
      });
    } catch {
      // A renderer that cannot measure (headless, not laid out) shows every
      // tab and no » button.
      for (const tab of tabs) tab.widget.hidden(false);
      this.#button?.hidden(true);
    } finally {
      this.#measuring = false;
    }
  }

  #ensureButton(): Button {
    if (this.#button) return this.#button;
    const button = toolButtonRows(
      new Button()
        .look("tool")
        .icon("overflow")
        .tooltip("More tabs")
        .ariaLabel("More tabs")
        .flexNone()
        .alignSelf("center"),
      () => this.#menuItems(),
    );
    this.#button = button;
    this.#opts.place(button);
    return button;
  }

  #menuItems(): MenuItem[] {
    const tabs = this.#opts.tabs();
    return tabs
      .filter((tab) => tab.widget.isHidden())
      .map((tab) => ({
        label: tab.label,
        ...(tab.icon ? { iconName: tab.icon } : {}),
        action: () => {
          // Read the index when chosen: the list may have changed since.
          const index = this.#opts.tabs().findIndex((each) => each.widget === tab.widget);
          if (index < 0) return;
          this.#opts.activate(index);
          this.reflow("menu row");
        },
      }));
  }
}
