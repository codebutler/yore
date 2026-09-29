// Retained ToolButton widget (#950).

import { Style } from "../style.ts";
import type { MenuHandle, MenuItem } from "../../menu.ts";
import type { Bounds } from "../floating-layer.ts";
import { Button } from "./button.ts";
import { MENU_CARET_TRAILING } from "../../../platform/renderer/widget-defaults.ts";
import { Icon } from "./icon.ts";
import { accentColor, transparentColor } from "./widget.ts";

export type MenuButtonItems = readonly MenuItem[] | Promise<readonly MenuItem[]>;

/**
 * A toolbar button. `icon(name)` makes it the borderless icon face; a menu
 * makes pressing it open an anchored menu, and the renderer draws the menu
 * caret on it. `shortcut(hint)` adds the key to the tooltip.
 *
 * @example
 * ```wren
 * import "gui/toolkit" for ToolButton
 * var run = ToolButton.new().icon("play").tooltip("Start").shortcut("F5")
 * run.onClick {|e| System.print("run") }
 * ```
 *
 * @wren-control icon=square-cursor size=24x22 min=16x16 event=Click
 * @wren-category Bars
 */
export class ToolButton extends Button {
  #label: string | null = null;
  #shortcut: string | null = null;
  #iconName: string | null = null;
  #items: (() => MenuButtonItems) | null = null;
  #handle: MenuHandle | null = null;
  #open = false;
  #request = 0;

  /** Makes a toolbar button, with a text label if one is given. */
  constructor(label?: string) {
    super("tool-button");
    if (label !== undefined) this.text(label);
  }

  override icon(name: string): this {
    this.#iconName = name;
    return this.w(24)
      .h(22)
      .p(0)
      .border(transparentColor())
      .bg(transparentColor())
      .hover(new Style().bg(accentColor(0.12)).border(accentColor(0.55)).color(accentColor()))
      .child(new Icon(name).w(14).h(14));
  }

  /** The tooltip, followed by the shortcut hint when one is set. */
  override tooltip(value: string): this {
    this.#label = value;
    return super.tooltip(this.#shortcut ? `${value} (${this.#shortcut})` : value);
  }

  /** The keyboard shortcut that runs the same command, as display text
   *  ("F5", "Ctrl+Shift+F8") — derive it from the app's keymap rather than
   *  writing it by hand. The tooltip reads "Start (F5)"; the accessible name
   *  stays the bare label. A hint only: the key is bound by the keymap. */
  shortcut(hint: string | null): this {
    this.#shortcut = hint || null;
    if (this.#label !== null) this.tooltip(this.#label);
    return this;
  }

  /** Pressing the button (click, Enter, Space or Down) opens this menu,
   *  anchored under it; pressing it again closes it. The items are read on
   *  every open, so their state is current. */
  menu(items: () => MenuButtonItems): this {
    const first = this.#items === null;
    this.#items = items;
    if (!first) return this;
    this.semantics({ hasPopup: "menu", expanded: false });
    this.onClick((event) => void this.#toggle(event.bounds));
    this.onKeyStroke((key) => {
      if (key.kind !== "down" || key.key !== "ArrowDown" || this.#open) return;
      if (key.shift || key.ctrl || key.alt || key.meta) return;
      void this.#toggle(this.measure());
      return { type: "consume" };
    });
    this.own(() => this.#close());
    return this;
  }

  /** A LABELED menu button that picks a value ("Run: Form1", a
   *  configuration): the renderer draws a caret after the label, in right
   *  padding this reserves. Pair with `.menu(…)`. An icon-only menu button
   *  needs no call (its corner caret is automatic), and a menubar item
   *  (`MenuButton`: File, Help) stays without one. */
  dropdown(): this {
    return this.paint({ menuCaret: "trailing" }).padR(MENU_CARET_TRAILING.padRight);
  }

  /** An icon menu button whose glyph already says "menu" (a ⋯) draws no
   *  corner caret. */
  noMenuCaret(): this {
    return this.paint({ menuCaret: "none" });
  }

  #setOpen(open: boolean): void {
    this.#open = open;
    this.semantics({ expanded: open });
  }

  #close(): void {
    this.#request += 1;
    const handle = this.#handle;
    this.#handle = null;
    this.#setOpen(false);
    handle?.close();
  }

  async #toggle(anchor: Bounds): Promise<void> {
    if (this.#open) {
      this.#close();
      return;
    }
    if (!this.#items || !this.isEnabled()) return;

    const request = ++this.#request;
    const items = await this.#items();
    if (request !== this.#request || items.length === 0) return;

    this.#setOpen(true);
    const { openMenu } = await import("../../menu.ts");
    if (request !== this.#request || !this.#open) return;
    this.#handle = openMenu(
      {
        anchor,
        items: [...items],
        onClose: () => {
          if (request !== this.#request) return;
          this.#handle = null;
          this.#setOpen(false);
        },
      },
      this.requireEnvironment(),
    );
  }

  /** This button as a menu row — how a Toolbar lists it in its overflow
   *  menu. A menu button becomes a submenu of its own items. */
  asMenuRow(): MenuItem {
    const label = this.#label ?? this.state.semantics.label ?? this.state.content.text ?? "";
    const items = this.#items;
    return {
      label,
      ...(this.#iconName ? { iconName: this.#iconName } : {}),
      ...(this.#shortcut ? { shortcut: this.#shortcut } : {}),
      disabled: !this.isEnabled(),
      ...(items
        ? { items: async () => [...(await items())] }
        : {
            ...(this.state.semantics.pressed !== undefined
              ? { indicator: "check" as const, current: this.state.semantics.pressed }
              : {}),
            action: () => void this.activate(),
          }),
    };
  }
}
