// toolbar-item.ts — ToolbarItem, a widget an app offers for its window's
// toolbar beside its commands (a search field, a zoom picker), and the
// vocabulary of toolbar arrangements.

/**
 * A widget an app offers for its window's toolbar beside its commands: a
 * search field, a zoom picker, anything that is not one button.
 *
 * Give the window the item with `addToolbarItem`, then name its id in the
 * toolbar's arrangement as you would a command's. Its label and glyph say
 * what it is wherever the item is offered rather than shown (the Customize
 * sheet); on the toolbar the item shows its content.
 *
 * @example
 * ```wren
 * import "gui/toolbar-item" for ToolbarItem
 * import "gui/toolkit" for SearchField, Window
 * var search = ToolbarItem.new("search", "Search").icon("search").content(SearchField.new())
 * var win = Window.new().title("Notes").addToolbarItem(search).toolbar(["search"], {"id": "main"})
 * System.print(win.toolbarItems().count) //> 1
 * ```
 *
 * @example
 * ```ts
 * import { SearchField, ToolbarItem } from "../../sdk/gui/toolkit.ts";
 * const search = new ToolbarItem("search", "Search").icon("search").content(new SearchField());
 * window.addToolbarItem(search).toolbar(["search"], { id: "main" });
 * ```
 *
 * @wren-service
 */

import { signal } from "../std/signal.ts";
import type { Widget } from "./internal/widgets/widget.ts";

/** One place on a toolbar: a command id, a toolbar item's id, "separator",
 *  "space" (a fixed gap) or "flexible-space" (a gap that takes up the room
 *  left). */
export type ToolbarEntry = string;

/** How a toolbar's command buttons look: "icons", or "icons-and-text" (each
 *  glyph over its label). */
export type ToolbarLabels = "icons" | "icons-and-text";

/** How a window's toolbar is declared: its id (what its arrangement is saved
 *  under) and its default labels style. */
export interface WindowToolbarOptions {
  /** The toolbar's id; the user's arrangement is saved per app and per id. */
  readonly id: string;
  /** How its buttons look until the user picks: "icons" (the default) or
   *  "icons-and-text". */
  readonly labels?: ToolbarLabels;
}

/**
 * A widget an app offers for its window's toolbar, under an id its
 * arrangement names.
 */
export class ToolbarItem {
  /** The id the toolbar's arrangement names it by. */
  readonly id: string;
  readonly #label = signal("");
  readonly #icon = signal<string | null>(null);
  readonly #content = signal<Widget | null>(null);

  /** Makes an item with an id and the label that says what it is. */
  constructor(id: string, label: string) {
    this.id = id;
    this.#label.set(label);
  }

  /** Sets the label that says what the item is. */
  label(value: string): this {
    this.#label.set(value);
    return this;
  }

  /** The label that says what the item is. */
  getLabel(): string {
    return this.#label.get();
  }

  /** Sets the glyph that stands for the item where it is offered ("" or null
   *  for none). */
  icon(name: string | null): this {
    this.#icon.set(name || null);
    return this;
  }

  /** The glyph that stands for the item, or null. */
  getIcon(): string | null {
    return this.#icon.get();
  }

  /** Sets the widget the item shows on the toolbar. The item owns it: the
   *  toolbar moves it rather than making it again when the arrangement
   *  changes, and it is disposed when another content replaces it or the
   *  item leaves its window. */
  content(widget: Widget | null): this {
    const old = this.#content.get();
    this.#content.set(widget);
    if (old && old !== widget && old.lifecycle !== "disposed") old.dispose();
    return this;
  }

  /** The widget the item shows on the toolbar, or null. */
  getContent(): Widget | null {
    return this.#content.get();
  }
}
