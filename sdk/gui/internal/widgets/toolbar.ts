// Retained Toolbar widget (#950).
//
// Overflow: when the toolbar is too narrow for its controls, overflowable
// items move from right to left into a » menu button at its end (the
// menu-caret standard) and come back when there is room again. Overflowable
// controls are `Button` (a menu row, or a submenu when it has a menu of its
// own), `Segmented` (radio menu items for each segment), and
// `ToolbarSeparator` (a menu separator). Non-overflowable controls (`Select`,
// `Input`, `PathField`, `SearchField`) stay on the bar while overflowable
// items before or after them continue to overflow into `»`. A `Spacer` takes
// no room when the toolbar is short of it, so it is skipped over.
//
// When remaining non-overflowable controls still exceed the toolbar's width,
// the bar enables horizontal scrolling (`overflowX: "auto"`) with a thin
// scrollbar so controls are never clipped off-screen on narrow/mobile
// viewports.
//
// Overflowed items are re-parented into a hidden holder rather than hidden
// themselves: an app's own `bindVisible` on a button (Wrench's debug row)
// keeps writing `hidden` without the two fighting over it.

import { requiredValue } from "../invariant.ts";
import { flagLog } from "../../../platform/perf-debug.ts";
import type { MenuItem } from "../menu-engine.ts";
import type { WidgetNode } from "../../widget-kernel.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { Box } from "./box.ts";
import { Icon } from "./icon.ts";
import { Segmented } from "./segmented.ts";
import { Spacer } from "./spacer.ts";
import { toolButtonMenuRow, toolButtonRows, Button } from "./button.ts";
import { ToolbarSeparator } from "./toolbar-separator.ts";
import { Widget } from "./widget.ts";
import { requiredItem } from "../../../std/array.ts";

/** `localStorage["yore.toolbar.overflowDebug"]="1"` traces every reflow:
 *  why it ran, what it measured, what moved (`[toolbar-overflow]`). */
export const TOOLBAR_OVERFLOW_DEBUG = "yore.toolbar.overflowDebug";
const dbg = (...values: unknown[]) => {
  flagLog(TOOLBAR_OVERFLOW_DEBUG, "toolbar-overflow", ...values);
};

/** Rounding room when deciding what still fits beside the » button. */
const SLACK_PX = 1;

function isOverflowableSegmented(item: Widget): item is Segmented {
  if (!(item instanceof Segmented)) return false;
  const variant = item.getVariant();
  if (variant === "strip" || variant === "subtle") return false;
  return item.childNodes.some((child) => child instanceof Button);
}

function isOverflowable(item: Widget): boolean {
  return (
    item instanceof Button || item instanceof ToolbarSeparator || isOverflowableSegmented(item)
  );
}

function segmentedMenuRows(segmented: Segmented, run: (button: Button) => void): MenuItem[] {
  const labels = segmented.getSegmentLabels();
  const buttons = segmented.childNodes.filter((child): child is Button => child instanceof Button);
  const rows: MenuItem[] = [];
  buttons.forEach((button, index) => {
    if (button.isHidden()) return;
    const kernel = widgetKernel(button);
    const label =
      labels[index] ||
      button.getText() ||
      kernel.state.semantics.label ||
      kernel.state.content.tooltip ||
      "";
    if (!label) return;
    const iconChild = button.childNodes.find((child): child is Icon => child instanceof Icon);
    const iconName = iconChild?.getName() || undefined;
    rows.push({
      label,
      ...(iconName ? { iconName } : {}),
      indicator: "radio",
      current: kernel.state.semantics.pressed === true,
      disabled: !button.isEnabled(),
      action: () => {
        run(button);
      },
    });
  });
  return rows;
}

/**
 * A row of tool buttons along the top of a window. When the window is too
 * narrow, the trailing buttons move into a » menu at its end and come back
 * when there is room.
 *
 * @example
 * ```wren
 * import "gui/bars" for Toolbar, ToolbarSeparator
 * import "gui/toolkit" for Button
 * var bar = Toolbar.new()
 *   .child(Button.new().look("tool").icon("play").tooltip("Run"))
 *   .child(ToolbarSeparator.new())
 *   .child(Button.new("Stop").look("tool"))
 * ```
 *
 * @wren-control icon=tool-case size=240x30 min=40x20 event=Click
 * @wren-category Bars
 * @wren-container flow row own
 */
export class Toolbar extends Widget {
  /** The hidden box overflowed buttons wait in, and the » button — made the
   *  first time the toolbar overflows, so one that never does holds exactly
   *  the app's children. */
  #holder: Box | null = null;
  #more: Button | null = null;
  /** Overflowed children with the index each came from, in toolbar order. */
  #overflowed: { widget: Widget; index: number }[] = [];
  /** What the last reflow laid out for: the toolbar's width and which of
   *  the app's children it showed. A resize that changes neither — the
   *  churn of the reflow's own moves — does not reflow again. */
  #laidOut = { width: -1, shown: "" };
  #measuring = false;
  #scrollFallback = false;

  /** Makes an empty toolbar. */
  constructor() {
    super("box", "toolbar");
    this.flexRow();
    this.semantics({ role: "toolbar" });
    // Resize events bubble: this hears its own and its children's.
    this.onResize((e) => {
      this.#resized(e.id === this.id ? e.width : null);
    });
  }

  override insert(child: WidgetNode, index: number): this {
    if (this.#measuring) return super.insert(child, index);
    // Put overflowed buttons back first, so the index means what the caller
    // meant; the next reflow moves out what no longer fits.
    this.#restore();
    // App children always sit before the holder and the » button.
    const limit = this.#holder ? this.childNodes.indexOf(this.#holder) : -1;
    const at = Math.min(index, limit < 0 ? this.childNodes.length : limit);
    super.insert(child, at);
    // Observe the child's size so the app showing or hiding it reaches the
    // toolbar (the event bubbles to #resized); the toolbar's own size may not
    // change when it does.
    if (isOverflowable(child as Widget)) (child as Widget).onResize(() => {});
    // A toolbar button acts on what the keyboard is on and never takes the
    // focus from it (Win32's toolbars, a Mac's): a game's Pause clicked and
    // then Space pressed would otherwise press Pause again.
    if (child instanceof Button) child.focusOnPress(false);
    return this;
  }

  /** The app's children in toolbar order — overflowed ones included. */
  #items(): Widget[] {
    const shown = this.childNodes.filter(
      (node) => node !== this.#holder && node !== this.#more,
    ) as Widget[];
    const all = [...shown];
    for (const { widget, index } of this.#overflowed) all.splice(index, 0, widget);
    return all;
  }

  /** The holder and the » button, made (and put at the end) on first use. */
  #overflowChrome(): { holder: Box; more: Button } {
    if (!this.#holder || !this.#more) {
      this.#holder = new Box().hidden();
      this.#more = toolButtonRows(
        new Button()
          .look("tool")
          .icon("overflow")
          .tooltip("More")
          .ariaLabel("More")
          // Its rows act on the focused editor, as the buttons they stand for do.
          .focusOnPress(false)
          .hidden(),
        () => this.#overflowItems(),
      );
      super.insert(this.#holder, this.childNodes.length);
      super.insert(this.#more, this.childNodes.length);
    }
    return { holder: this.#holder, more: this.#more };
  }

  #restore(): void {
    const back = this.#overflowed;
    this.#overflowed = [];
    for (const { widget, index } of back) super.insert(widget, index);
  }

  #setScrollFallback(active: boolean): void {
    if (this.#scrollFallback === active) return;
    this.#scrollFallback = active;
    if (active) {
      this.layout({ overflowX: "auto" }).paint({ scrollbar: "thin" });
    } else {
      this.layout({ overflowX: undefined }).paint({ scrollbar: undefined });
    }
  }

  /** Remove separators that would now lead, trail, or double up on the bar. */
  #pruneSeparators(items: readonly Widget[], outSet: Set<Widget>): void {
    let changed = true;
    while (changed) {
      changed = false;
      const kept = items.filter((item) => !(item instanceof Spacer) && !outSet.has(item));
      for (let i = 0; i < kept.length; i++) {
        const item = requiredItem(kept, i);
        if (!(item instanceof ToolbarSeparator)) continue;
        const prev = i > 0 ? kept[i - 1] : null;
        const next = i + 1 < kept.length ? kept[i + 1] : null;
        if (!prev || !next || prev instanceof ToolbarSeparator) {
          outSet.add(item);
          changed = true;
          break;
        }
      }
    }
  }

  /** The app's children the app shows, in order (overflowed ones included). */
  #shownKey(): string {
    return this.#items()
      .filter((item) => !item.isHidden())
      .map((item) => item.id)
      .join(",");
  }

  #resized(width: number | null): void {
    if (this.#measuring) return;
    const next = { width: width ?? this.#laidOut.width, shown: this.#shownKey() };
    if (next.width === this.#laidOut.width && next.shown === this.#laidOut.shown) return;
    this.#reflow(`width ${String(next.width)}, shown ${next.shown}`);
    this.#laidOut = next;
  }

  #reflow(why = "row"): void {
    dbg(this.id, "reflow", why, this.#measuring ? "(re-entrant, skipped)" : "");
    if (this.#measuring || this.lifecycle !== "mounted") return;
    this.#measuring = true;
    try {
      this.#restore();
      this.#more?.hidden(true);
      const items = this.#items().filter((item) => !item.isHidden());
      const last = items.at(-1);
      if (!last) {
        this.#setScrollFallback(false);
        return;
      }
      let host = this.measure();
      if (last.measure().right <= host.right + 0.5) {
        this.#setScrollFallback(false);
        return;
      }

      // The » button goes at the end, past the clipped edge for now: keep
      // room for it plus the toolbar's own inset and gap, measured off the
      // first two items (the toolbar's padding is the renderer's business).
      const { holder, more } = this.#overflowChrome();
      more.hidden(false);
      host = this.measure();
      const firstItem = items[0];
      if (!firstItem) return;
      const rects = items.map((item) => item.measure());
      const first = requiredItem(rects, 0);
      const inset = Math.max(0, first.left - host.left);
      const second = rects[1];
      const gap = second ? Math.max(0, second.left - first.right) : 0;
      const widths = new Map<Widget, number>();
      items.forEach((item, i) => widths.set(item, requiredItem(rects, i).width));
      const available = host.right - first.left - inset - more.measure().width - gap - SLACK_PX;

      const outSet = new Set<Widget>();
      const keptWidth = (): number => {
        let total = 0;
        let count = 0;
        for (const item of items) {
          if (item instanceof Spacer || outSet.has(item)) continue;
          total += widths.get(item) ?? 0;
          count += 1;
        }
        return total + gap * Math.max(0, count - 1);
      };

      dbg(this.id, "overflowing", {
        host: host.right,
        last: last.measure().right,
        available,
      });

      for (let i = items.length - 1; i >= 0; i--) {
        const item = items[i];
        if (!item || item instanceof Spacer) continue;
        if (keptWidth() <= available) break;
        if (item instanceof ToolbarSeparator) continue;
        if (!isOverflowable(item)) continue;
        outSet.add(item);
        this.#pruneSeparators(items, outSet);
      }
      this.#pruneSeparators(items, outSet);

      const out = items.filter((item) => outSet.has(item));
      if (!out.length) {
        more.hidden(true);
        // Non-overflowable items alone exceed the bar width: allow touch scroll
        // instead of clipping controls off-screen.
        this.#setScrollFallback(true);
        return;
      }
      const all = this.#items();
      this.#overflowed = out.map((widget) => ({ widget, index: all.indexOf(widget) }));
      for (const { widget } of this.#overflowed) holder.append(widget);
      // If remaining non-overflowable items + » still exceed available width,
      // enable horizontal scroll so nothing is clipped off-screen.
      this.#setScrollFallback(keptWidth() > available);
      dbg(
        this.id,
        "moved",
        this.#overflowed.map(({ widget }) => widget.id),
      );
    } catch {
      // A renderer that cannot measure (headless, not laid out) keeps
      // everything in the toolbar.
      this.#restore();
      this.#more?.hidden(true);
      this.#setScrollFallback(false);
    } finally {
      this.#measuring = false;
    }
  }

  #overflowItems(): MenuItem[] {
    const rows: MenuItem[] = [];
    const pushSeparator = () => {
      if (
        rows.length &&
        !requiredValue(rows.at(-1), "toolbar.ts: expected rows.at(-1)").separator
      ) {
        rows.push({ separator: true });
      }
    };
    const runButton = (button: Button) => {
      this.#restore();
      button.activate();
      this.#reflow("menu row");
    };
    for (const { widget } of this.#overflowed) {
      if (widget.isHidden()) continue;
      if (widget instanceof ToolbarSeparator) {
        pushSeparator();
      } else if (widget instanceof Button) {
        const row = toolButtonMenuRow(widget);
        // Shared button policy only activates a button that is on screen, so
        // the row puts its button back, presses it, and lets the toolbar
        // reflow — one executor, the button's own.
        rows.push(
          row.action
            ? {
                ...row,
                action: () => {
                  runButton(widget);
                },
              }
            : row,
        );
      } else if (isOverflowableSegmented(widget)) {
        const segmentRows = segmentedMenuRows(widget, runButton);
        if (segmentRows.length) {
          pushSeparator();
          rows.push(...segmentRows);
          pushSeparator();
        }
      }
    }
    while (rows.at(-1)?.separator) rows.pop();
    return rows;
  }
}
