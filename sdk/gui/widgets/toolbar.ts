// Retained Toolbar widget (#950).
//
// Overflow: when the toolbar is too narrow for its buttons, the trailing ones
// move into a » menu button at its end (the menu-caret standard), and come
// back when there is room again. Only toolkit toolbar items can overflow — a
// ToolButton (a menu row, or a submenu when it has a menu of its own) and a
// ToolbarSeparator (a menu separator). Anything else (a Select, a field) has
// no menu form, so overflow stops before it. A Spacer takes no room when the
// toolbar is short of it, so it is skipped over.
//
// Overflowed buttons are re-parented into a hidden holder rather than hidden
// themselves: an app's own `bindVisible` on a button (Wrench's debug row)
// keeps writing `hidden` without the two fighting over it.

import type { MenuItem } from "../menu.ts";
import type { WidgetNode } from "../widget-kernel.ts";
import { Box } from "./box.ts";
import { Spacer } from "./spacer.ts";
import { ToolButton } from "./tool-button.ts";
import { ToolbarSeparator } from "./toolbar-separator.ts";
import type { Widget } from "./widget.ts";

/** Rounding room when deciding what still fits beside the » button. */
const SLACK_PX = 1;

export class Toolbar extends Box {
  readonly #holder: Box;
  readonly #more: ToolButton;
  /** Overflowed children with the index each came from, in toolbar order. */
  #overflowed: { widget: Widget; index: number }[] = [];
  #building = true;
  #measuring = false;

  constructor() {
    super("toolbar");
    this.semantics({ role: "toolbar" });
    this.#holder = new Box().hidden();
    this.#more = new ToolButton()
      .icon("chevron-right-2")
      .tooltip("More")
      .ariaLabel("More")
      .hidden()
      .menu(() => this.#overflowItems());
    this.append(this.#holder).append(this.#more);
    this.#building = false;
    this.onResize(() => this.#reflow());
  }

  override insert(child: WidgetNode, index: number): this {
    if (this.#building || this.#measuring) return super.insert(child, index);
    // Put overflowed buttons back first, so the index means what the caller
    // meant; the next reflow moves out what no longer fits.
    this.#restore();
    // App children always sit before the holder and the » button.
    const limit = this.childNodes.indexOf(this.#holder);
    const at = Math.min(index, limit < 0 ? this.childNodes.length : limit);
    super.insert(child, at);
    // A child that shows, hides or changes width moves what fits; the
    // toolbar's own size may not change when it does.
    if (child instanceof ToolButton || child instanceof ToolbarSeparator)
      (child as Widget).onResize(() => this.#reflow());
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

  #restore(): void {
    const back = this.#overflowed;
    this.#overflowed = [];
    for (const { widget, index } of back) super.insert(widget, index);
  }

  #reflow(): void {
    if (this.#measuring || this.lifecycle !== "mounted") return;
    this.#measuring = true;
    try {
      this.#restore();
      this.#more.hidden(true);
      const items = this.#items().filter((item) => !item.isHidden());
      const last = items.at(-1);
      if (!last) return;
      let host = this.measure();
      if (last.measure().right <= host.right + 0.5) return;

      // The » button goes at the end, past the clipped edge for now: keep
      // room for it plus the toolbar's own inset and gap, measured off the
      // first two items (the toolbar's padding is the renderer's business).
      this.#more.hidden(false);
      host = this.measure();
      const first = items[0].measure();
      const inset = Math.max(0, first.left - host.left);
      const gap = items.length > 1 ? Math.max(0, items[1].measure().left - first.right) : 0;
      const limit = host.right - inset - this.#more.measure().width - gap - SLACK_PX;
      const out: Widget[] = [];
      for (let i = items.length - 1; i >= 0; i--) {
        const item = items[i];
        if (item instanceof Spacer) continue;
        const overflowable = item instanceof ToolButton || item instanceof ToolbarSeparator;
        const kept = items.slice(0, i + 1).filter((w) => !(w instanceof Spacer));
        const edge = kept.at(-1);
        const fits = edge ? edge.measure().right <= limit : true;
        // Never leave a separator dangling at the end.
        if (fits && !(item instanceof ToolbarSeparator)) break;
        if (!overflowable) break;
        out.unshift(item);
      }
      if (!out.length) {
        this.#more.hidden(true);
        return;
      }
      const all = this.#items();
      this.#overflowed = out.map((widget) => ({ widget, index: all.indexOf(widget) }));
      for (const { widget } of this.#overflowed) this.#holder.append(widget);
    } catch {
      // A renderer that cannot measure (headless, not laid out) keeps
      // everything in the toolbar.
      this.#restore();
      this.#more.hidden(true);
    } finally {
      this.#measuring = false;
    }
  }

  #overflowItems(): MenuItem[] {
    const rows: MenuItem[] = [];
    for (const { widget } of this.#overflowed) {
      if (widget.isHidden()) continue;
      if (widget instanceof ToolbarSeparator) {
        if (rows.length && !rows.at(-1)!.separator) rows.push({ separator: true });
      } else if (widget instanceof ToolButton) {
        const row = widget.asMenuRow();
        // Shared button policy only activates a button that is on screen, so
        // the row puts its button back, presses it, and lets the toolbar
        // reflow — one executor, the button's own.
        rows.push(
          row.action
            ? {
                ...row,
                action: () => {
                  this.#restore();
                  widget.activate();
                  this.#reflow();
                },
              }
            : row,
        );
      }
    }
    while (rows.at(-1)?.separator) rows.pop();
    return rows;
  }
}
