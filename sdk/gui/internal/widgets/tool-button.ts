// Retained ToolButton widget (#950).

import { Style } from "../style.ts";
import type { MenuHandle, MenuItem } from "../menu-engine.ts";
import type { Menu } from "../menu-tree.ts";
import type { Bounds } from "../floating-layer.ts";
import { Button } from "./button.ts";
import { MENU_CARET_TRAILING } from "../../../platform/renderer/widget-defaults.ts";
import { Icon } from "./icon.ts";
import { accentColor, transparentColor } from "./widget.ts";

let menuRowOf: (button: ToolButton) => MenuItem;
let rowsFor: (button: ToolButton, rows: () => MenuItem[]) => void;

/** A button as a menu row — how a Toolbar lists it in its overflow menu. A
 *  menu button becomes a submenu of its menu. Toolkit plumbing. */
export function toolButtonMenuRow(button: ToolButton): MenuItem {
  return menuRowOf(button);
}

/** Makes `button` open engine rows built on each open — for toolkit chrome
 *  whose menu mirrors other widgets (a Toolbar's » lists its hidden
 *  buttons, a tab strip's its hidden tabs). Programs give a `Menu`. */
export function toolButtonRows(button: ToolButton, rows: () => MenuItem[]): ToolButton {
  rowsFor(button, rows);
  return button;
}

/**
 * A toolbar button. `icon(name)` makes it the borderless icon face; a menu
 * makes pressing it open an anchored menu, and the renderer draws the menu
 * caret on it. `shortcut(hint)` adds the key to the tooltip.
 *
 * @example
 * ```wren
 * import "gui/bars" for ToolButton
 * var run = ToolButton.new().icon("play").tooltip("Start").shortcut("F5")
 * run.onClick {|e| System.print("run") }
 * ```
 *
 * @wren-control icon=square-cursor size=80x22 min=16x16 event=Click
 * @wren-category Bars
 */
export class ToolButton extends Button {
  static {
    menuRowOf = (button) => button.#menuRow();
    rowsFor = (button, rows) => {
      const first = button.#menu === null && button.#rows === null;
      button.#rows = rows;
      if (first) button.#wirePopup();
    };
  }
  #label: string | null = null;
  #shortcut: string | null = null;
  #iconName: string | null = null;
  #iconWidget: Icon | null = null;
  #menu: Menu | null = null;
  #rows: (() => MenuItem[]) | null = null;
  #handle: MenuHandle | null = null;
  #open = false;
  #request = 0;

  /** Makes a toolbar button, with a text label if one is given. */
  constructor(label?: string) {
    super("tool-button");
    if (label !== undefined) this.text(label);
  }

  override icon(name: string): this {
    return this.w(24).h(22).iconName(name);
  }

  /**
   * The glyph it shows, on the borderless icon face ("" for none). Unlike
   * `icon`, it leaves the button's size alone.
   *
   * @wren-design label=Icon
   */
  iconName(name: string): this {
    this.#iconName = name || null;
    if (!name) {
      this.#iconWidget?.dispose();
      this.#iconWidget = null;
      return this;
    }
    if (this.#iconWidget) {
      this.#iconWidget.name(name);
      return this;
    }
    this.#iconWidget = new Icon(name).w(14).h(14);
    return this.p(0)
      .border(transparentColor())
      .paintBackground(transparentColor())
      .hover(
        new Style()
          .background(accentColor(0.12))
          .border(accentColor(0.55))
          .foreground(accentColor()),
      )
      .child(this.#iconWidget);
  }

  /** The glyph it shows ("" for none). */
  getIconName(): string {
    return this.#iconName ?? "";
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

  /**
   * Pressing the button (click, Enter, Space or Down) opens this menu's items,
   * anchored under it; pressing it again closes it. The menu is live: bind
   * its items' state, or fill it from its `onOpen`, and the open menu shows
   * the change.
   *
   * @example
   * ```wren
   * import "gui/bars" for ToolButton
   * import "gui/toolkit" for Menu
   * var order = Menu.new()
   * order.add(Menu.new("Bring to Front").onClick {|e| System.print("front") })
   * var button = ToolButton.new().icon("menu").tooltip("Order").menu(order)
   * System.print(button.getMenu().items().count) //> 1
   * ```
   */
  menu(menu: Menu): this {
    const first = this.#menu === null && this.#rows === null;
    this.#menu = menu;
    if (first) this.#wirePopup();
    return this;
  }

  #wirePopup(): void {
    this.semantics({ hasPopup: "menu", expanded: false });
    this.onClick((event) => void this.#toggle(event.bounds));
    this.onKeyStroke((key) => {
      if (key.kind !== "down" || key.key !== "ArrowDown" || this.#open) return;
      if (key.shift || key.ctrl || key.alt || key.meta) return;
      void this.#toggle(this.measure());
      return { type: "consume" };
    });
    this.own(() => this.#close());
  }

  /** The menu the button opens, or null. */
  getMenu(): Menu | null {
    return this.#menu;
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
    const menu = this.#menu ?? this.#rows;
    if (!menu || !this.isEnabled()) return;

    const request = ++this.#request;
    this.#setOpen(true);
    const { openMenu } = await import("../menu-engine.ts");
    if (request !== this.#request || !this.#open) return;
    this.#handle = openMenu(
      {
        anchor,
        items: menu,
        onClose: () => {
          if (request !== this.#request) return;
          this.#handle = null;
          this.#setOpen(false);
        },
      },
      this.requireEnvironment(),
    );
  }

  #menuRow(): MenuItem {
    const label = this.#label ?? this.state.semantics.label ?? this.state.content.text ?? "";
    const menu = this.#menu ?? this.#rows;
    return {
      label,
      ...(this.#iconName ? { iconName: this.#iconName } : {}),
      ...(this.#shortcut ? { shortcut: this.#shortcut } : {}),
      disabled: !this.isEnabled(),
      ...(menu
        ? { items: menu }
        : {
            ...(this.state.semantics.pressed !== undefined
              ? { indicator: "check" as const, current: this.state.semantics.pressed }
              : {}),
            action: () => void this.activate(),
          }),
    };
  }
}
