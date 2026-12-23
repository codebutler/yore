// Retained Button widget: every button the toolkit draws, in one of a closed
// set of looks (toolkit consolidation PR 2; it replaced GhostButton,
// ToolButton, MenuButton, IconButton and LabeledToolButton).

import type { StyledContent } from "../../styled-text.ts";
import type { LayoutState, PaintRecipe, PaintState } from "../../../platform/renderer/types.ts";
import type { MenuHandle, MenuItem } from "../menu-engine.ts";
import type { Menu } from "../menu-tree.ts";
import type { Font } from "../../../std/font.ts";
import type { Color } from "../../../std/color.ts";
import type { Bounds } from "../floating-layer.ts";
import {
  recipeDefaults,
  MENU_CARET_TRAILING,
  MOBILE_CONTROL_DEFAULTS,
} from "../../../platform/renderer/widget-defaults.ts";
import { captionContent } from "../mnemonic.ts";
import { Icon } from "./icon.ts";
import { Text } from "./text.ts";
import { Style, styleOf, styleRefinement } from "../style.ts";
import { colorThemeValue } from "../../../platform/renderer/color-value.ts";
import { Widget, accentColor, foregroundColor, transparentColor } from "./widget.ts";
import type { KeyInput } from "../../../platform/keyboard.ts";

/** A button's look: its face and how its glyph and caption are laid out. */
export type ButtonLook = "standard" | "ghost" | "tool" | "icon" | "iconLabel";

/** Optional primary/default action and mobile sizing for a standard button. */
export interface DialogButtonOptions {
  /** Gives the accent face and makes Enter activate this window action.
   *  Chain `defaultButton(false)` to use only its appearance. */
  primary?: boolean;
  mobile?: boolean;
}

let menuRowOf: (button: Button) => MenuItem;
let rowsFor: (button: Button, rows: () => MenuItem[]) => void;
let recipeOf: (button: Button, recipe: PaintRecipe) => void;

/** Gives `button` one of the toolkit's own faces that no look names (a
 *  Segmented item, a tab). Toolkit plumbing. */
export function setButtonRecipe(button: Button, recipe: PaintRecipe): Button {
  recipeOf(button, recipe);
  return button;
}

/** A button as a menu row — how a Toolbar lists it in its overflow menu. A
 *  menu button becomes a submenu of its menu. Toolkit plumbing. */
export function toolButtonMenuRow(button: Button): MenuItem {
  return menuRowOf(button);
}

/** Makes `button` open engine rows built on each open — for toolkit chrome
 *  whose menu mirrors other widgets (a Toolbar's » lists its hidden
 *  buttons, a tab strip's its hidden tabs). Programs give a `Menu`. */
export function toolButtonRows(button: Button, rows: () => MenuItem[]): Button {
  rowsFor(button, rows);
  return button;
}

function recipeOfLook(look: ButtonLook): "button" | "ghost-button" | "tool-button" {
  if (look === "standard") return "button";
  return look === "tool" ? "tool-button" : "ghost-button";
}

/** `style` with its background change written as a wash: it paints over the
 *  button's fill (an author's tint included) rather than replacing it. */
const washed = (style: Style, color: Color): Style =>
  styleOf({ ...styleRefinement(style), overlay: colorThemeValue(color) });

const ICON_PX: Record<ButtonLook, number> = {
  standard: 14,
  ghost: 14,
  tool: 14,
  icon: 16,
  iconLabel: 22,
};

/** No text at all, whatever form it was given in. */
const isBlank = (content: StyledContent): boolean =>
  Array.isArray(content) ? content.length === 0 : content === "";

const same = (a: unknown, b: unknown): boolean =>
  a === b || (a !== undefined && b !== undefined && JSON.stringify(a) === JSON.stringify(b));

/**
 * A push button: the user clicks it (or presses Enter or Space on it) to act.
 *
 * `look` picks its face: `standard` (the OS button, the default), `ghost`
 * (no chrome of its own: a row's inline action, a close glyph — pair it with
 * `reveal()` inside a `group()` row), `tool` (a toolbar button; `icon(name)`
 * gives it the borderless icon face, a `menu` makes it open one and the
 * renderer draws the caret; a labeled one with a menu is a menubar item),
 * `icon` (a standalone icon-only button: its text is its tooltip and
 * accessible name) and `iconLabel` (its glyph over its caption — Archiver's
 * Open/Extract strip). `iconName` sets the glyph in any look; `shortcut`
 * adds the key to the tooltip.
 *
 * @example
 * ```ts
 * import { Button } from "../../sdk/gui/toolkit.ts";
 * import { alertDialog } from "../../sdk/system/dialog.ts";
 * const hello = new Button("&Hello"); // Alt+H presses it too
 * hello.onClick(() => alertDialog("Hello!", { parent: window }));
 * const run = new Button("Start").look("tool").icon("play").shortcut("F5");
 * const close = new Button("Remove relay").look("icon").iconName("close");
 * window.children([hello, run, close]);
 * ```
 *
 * @example
 * ```wren
 * import "gui/toolkit" for Button
 * var run = Button.new("Start").look("tool").icon("play").shortcut("F5")
 * System.print(run.look) //> tool
 * run.onClick {|e| System.print("run") }
 * ```
 *
 * @wren-control icon=wrench-button size=100x30 min=20x20 heightSizing=hug rows=text,look:Look,iconName:Icon,verticalAlignment,rounded:Corner_Radius,padding,letterSpacing:Letter_Spacing,selected:Selected,focusOnPress:Focus_On_Press event=Click order=60
 * @wren-category Common
 * @wren-placed minW=0 minH=0 overflow=hidden nowrap
 */
export class Button extends Widget {
  override _keyDefault(sample: KeyInput): "replay" | "none" {
    return !sample.ctrl &&
      !sample.meta &&
      !sample.alt &&
      (sample.key === " " || sample.key === "Enter")
      ? "replay"
      : "none";
  }

  override _replayKey(_sample: KeyInput): void {
    if (!this.isEnabled()) return;
    this.focus();
    this.activate();
  }
  static {
    menuRowOf = (button) => button.#menuRow();
    recipeOf = (button, recipe) => void button.paint({ recipe });
    rowsFor = (button, rows) => {
      button.#rows = rows;
      if (!button.#popupWired) button.#wirePopup();
    };
  }
  #caption: string | null = null;
  /** The caption in whatever form it was set. */
  #content: StyledContent | null = null;
  /** Laid out as a glyph beside a caption. */
  #captioned = false;
  #look: ButtonLook = "standard";
  /** What the current look wrote (what a look change may take back). */
  #faced: { layout: Record<string, unknown>; paint: Record<string, unknown> } = {
    layout: {},
    paint: {},
  };
  #tooltipText: string | null = null;
  #shortcut: string | null = null;
  #iconName: string | null = null;
  #iconWidget: Icon | null = null;
  #iconPx: number | null = null;
  #labelWidget: Text | null = null;
  #menu: Menu | null = null;
  #rows: (() => MenuItem[]) | null = null;
  #handle: MenuHandle | null = null;
  #open = false;
  /** The right padding the button had before `dropdown()` reserved the
   *  caret's room (undefined while the trailing caret is off). */
  #padBeforeDropdown: { value: number | undefined } | undefined;
  #request = 0;

  /** Makes a button with a caption. */
  constructor(label?: string) {
    super("button", "button");
    this.control({ enabled: true, buttonType: "button" }).semantics({ role: "button" });
    if (label !== undefined) this.text(label);
  }

  /**
   * Sets the button's caption. An `&` before a letter or digit makes it the
   * access key: `&Save` shows Save with the S underlined, and Alt+S presses
   * the button. `&&` is an ampersand. In the `icon` look the caption is the
   * tooltip and accessible name; in `iconLabel` it is the label under the
   * glyph (and the tooltip).
   *
   * @example
   * ```wren
   * import "gui/toolkit" for Button
   * var save = Button.new("&Save")
   * System.print(save.text) //> &Save
   * ```
   *
   * @example
   * ```ts
   * import { Button } from "../../sdk/gui/toolkit.ts";
   * const save = new Button().text("&Save"); // Alt+S presses it
   * save.getText(); // "&Save"
   * ```
   *
   * @wren-default NAME
   */
  override text(value: StyledContent): this {
    this.#caption = typeof value === "string" ? value : null;
    this.#content = value;
    const { content, key } = captionContent(value);
    if (this.#look === "icon" || this.#look === "iconLabel") {
      const plain = typeof value === "string" ? value : captionContent(value).content;
      const name = typeof plain === "string" ? plain : "";
      super.text("");
      this.semantics({ accessKey: undefined });
      if (this.#look === "iconLabel") this.#label().text(content);
      if (name) this.tooltip(name).semantics({ label: name });
      return this;
    }
    // Beside a glyph the caption is a child after it: a widget's own text
    // comes before its children.
    if (this.#iconWidget && !isBlank(content)) {
      super.text("");
      this.#label().text(content);
      if (!this.#captioned) {
        this.#captioned = true;
        this.inlineFlex().items("center").justify("center").gap(5);
      }
    } else {
      this.#dropLabel();
      super.text(content);
    }
    return this.semantics({ accessKey: key ?? undefined });
  }

  /** The caption as it was set, its `&` included. */
  override getText(): string {
    return this.#caption ?? super.getText();
  }

  /**
   * Sets the button's look: "standard", "ghost", "tool", "icon" or
   * "iconLabel". A look's own face (padding, border, hover) applies unless
   * the caller has set that property; set the look before the caption and
   * the glyph.
   *
   * @wren-design
   * @wren-default standard
   */
  look(value: ButtonLook): this {
    // Take back what the old look wrote, where the caller left it alone.
    const layout = this.state.layout as Record<string, unknown>;
    const paint = this.#ownPaint();
    for (const [key, was] of Object.entries(this.#faced.layout))
      if (same(layout[key], was)) this.layout({ [key]: undefined });
    for (const [key, was] of Object.entries(this.#faced.paint))
      if (same(paint[key], was)) this.paint({ [key]: undefined });
    this.#look = value;
    this.#faced = { layout: {}, paint: {} };
    this.#record(() => {
      this.paint({ recipe: recipeOfLook(value) });
      this.#face(value);
    });
    this.#dropLabel();
    this.#syncChildren();
    if (this.#content !== null) this.text(this.#content);
    return this;
  }

  /** The button's paint as it wrote it: its own state styles, not them with
   *  the caller's looks over them (those stay through any face). */
  #ownPaint(): Record<string, unknown> {
    const own = this.ownPaintStates();
    return { ...this.state.paint, states: Object.keys(own).length ? own : undefined };
  }

  /** Runs `apply` (a look's face) and records what it wrote, so a later look
   *  change can take it back. What the caller set (anything already there)
   *  stays: the face writes only where there is nothing of theirs. */
  #record(apply: () => void): void {
    const before = { layout: { ...this.state.layout }, paint: this.#ownPaint() };
    apply();
    const keep: { layout: Record<string, unknown>; paint: Record<string, unknown> } = {
      layout: {},
      paint: {},
    };
    for (const [key, now] of Object.entries(this.state.layout)) {
      const was = (before.layout as Record<string, unknown>)[key];
      if (same(was, now)) continue;
      if (was !== undefined) keep.layout[key] = was;
      else this.#faced.layout[key] = now;
    }
    for (const [key, now] of Object.entries(this.#ownPaint())) {
      const was = before.paint[key];
      if (same(was, now)) continue;
      if (was !== undefined && key !== "recipe") keep.paint[key] = was;
      else this.#faced.paint[key] = now;
    }
    if (Object.keys(keep.layout).length) this.layout(keep.layout as Partial<LayoutState>);
    if (Object.keys(keep.paint).length) this.paint(keep.paint as Partial<PaintState>);
  }

  /** The button's look. */
  getLook(): ButtonLook {
    return this.#look;
  }

  #face(look: ButtonLook): void {
    switch (look) {
      case "icon":
        this.inlineFlex()
          .justify("center")
          .minW(28)
          .padX(4)
          .padY(3)
          .border(transparentColor())
          .rounded(3)
          .paintForeground(foregroundColor(0.9))
          .paintState("hover", washed(new Style(), foregroundColor(0.08)))
          .paintState("pressed", washed(new Style(), accentColor(0.18)));
        return;
      case "iconLabel":
        this.flexCol()
          .items("center")
          .justify("center")
          .gap(3)
          .minW(56)
          .padX(8)
          .padY(5)
          .rounded(4)
          .paintForeground(foregroundColor(0.9))
          .cursor("pointer")
          .lineHeight(1)
          .paintState(
            "hover",
            washed(new Style().border(foregroundColor(0.2)), foregroundColor(0.06)),
          )
          .paintState("pressed", washed(new Style().border(accentColor(0.4)), accentColor(0.18)));
        return;
      case "tool":
        if (this.#iconName) this.#toolIconFace();
        return;
      default:
        return;
    }
  }

  /** The borderless icon face of a tool button that shows a glyph. Pressed
   *  in (a toggle that is on: Bold, Align Left), the recipe's held wash
   *  paints over its clear fill. */
  #toolIconFace(): void {
    this.p(0)
      .border(transparentColor())
      .paintBackground(transparentColor())
      .paintState(
        "hover",
        washed(new Style().border(accentColor(0.55)).foreground(accentColor()), accentColor(0.12)),
      );
  }

  /** The caption as a child: iconLabel's under the glyph, any other look's
   *  after it. */
  #label(): Text {
    if (!this.#labelWidget) {
      this.#labelWidget = new Text().style("inline");
      if (this.#look === "iconLabel") this.#labelWidget.size(12);
      this.append(this.#labelWidget);
    }
    return this.#labelWidget;
  }

  #dropLabel(): void {
    this.#labelWidget?.dispose();
    this.#labelWidget = null;
  }

  /** Places the glyph (and the iconLabel caption) as the look lays them out. */
  #syncChildren(): void {
    if (this.#iconWidget) {
      const px = this.#iconPx ?? ICON_PX[this.#look];
      this.#iconWidget.w(px).h(px);
      if (this.#iconWidget.parent !== this) this.insert(this.#iconWidget, 0);
    }
    if (this.#look === "iconLabel") this.#label();
  }

  /**
   * The glyph the button shows ("" for none). In the `tool` look it is the
   * borderless icon face; `icon` and `iconLabel` are the glyph's own looks;
   * a `standard` button shows it before its caption.
   *
   * @wren-design label=Icon format=icon
   */
  iconName(name: string): this {
    this.#iconName = name || null;
    if (!name) {
      this.#iconWidget?.dispose();
      this.#iconWidget = null;
      if (this.#content !== null) this.text(this.#content);
      return this;
    }
    if (this.#iconWidget) {
      this.#iconWidget.name(name);
      return this;
    }
    this.#iconWidget = new Icon(name);
    // A glyph given after the look: its face is the tool look's, recorded
    // with it so a later look change takes it back too.
    if (this.#look === "tool")
      this.#record(() => {
        this.#toolIconFace();
      });
    this.#syncChildren();
    if (this.#content !== null) this.text(this.#content);
    return this;
  }

  /**
   * Makes the button its window's default button: Enter presses it when
   * nothing else took the key (a button or a multi-line field with the
   * focus keeps its own Enter). One per window; the first one wins.
   *
   * @wren-design label=Default exclusive=window
   * @example
   * ```wren
   * import "gui/toolkit" for Button
   * var ok = Button.new("OK").defaultButton(true)
   * System.print(ok.defaultButton) //> true
   * ```
   */
  defaultButton(on: boolean): this {
    return this.#windowAction("default", on);
  }

  /** Whether Enter presses the button (`defaultButton`). */
  isDefaultButton(): boolean {
    return this.state.control.windowAction === "default";
  }

  /**
   * Makes the button its window's cancel button: Escape presses it when
   * nothing else took the key. One per window; the first one wins.
   *
   * @wren-design label=Cancel exclusive=window
   */
  cancelButton(on: boolean): this {
    return this.#windowAction("cancel", on);
  }

  /** Whether Escape presses the button (`cancelButton`). */
  isCancelButton(): boolean {
    return this.state.control.windowAction === "cancel";
  }

  #windowAction(action: "default" | "cancel", on: boolean): this {
    const current = this.state.control.windowAction;
    if (on) return this.control({ windowAction: action });
    return current === action ? this.control({ windowAction: undefined }) : this;
  }

  /** The glyph it shows ("" for none). */
  getIconName(): string {
    return this.#iconName ?? "";
  }

  /** Sets the glyph's size in pixels (the look's own size by default). */
  iconSize(px: number | null): this {
    this.#iconPx = px;
    const size = px ?? ICON_PX[this.#look];
    this.#iconWidget?.w(size).h(size);
    return this;
  }

  /** The glyph's size in pixels, or null where the look's own size applies. */
  getIconSize(): number | null {
    return this.#iconPx;
  }

  /** Puts a glyph on the button. A `tool` button takes the 24×22 icon face;
   *  a `standard` one becomes a tinted row of the glyph and `label`. */
  icon(name: string, label?: string): this {
    if (this.#look === "tool") return this.w(24).h(22).iconName(name);
    if (this.#look === "standard") {
      this.tint().flexRow().gap(6);
      this.child(new Icon(name));
      if (label !== undefined) this.child(new Text(label).style("inline"));
      return this;
    }
    return this.iconName(name);
  }

  /** The tooltip, followed by the shortcut hint when one is set. */
  override tooltip(value: string): this {
    this.#tooltipText = value;
    return super.tooltip(this.#shortcut ? `${value} (${this.#shortcut})` : value);
  }

  /** The keyboard shortcut that runs the same command, as display text
   *  ("F5", "Ctrl+Shift+F8") — derive it from the app's keymap rather than
   *  writing it by hand. The tooltip reads "Start (F5)"; the accessible name
   *  stays the bare label. A hint only: the key is bound by the keymap. */
  shortcut(hint: string | null): this {
    this.#shortcut = hint || null;
    if (this.#tooltipText !== null) this.tooltip(this.#tooltipText);
    return this;
  }

  /** The keyboard shortcut hint the tooltip shows, or null for none. */
  getShortcut(): string | null {
    return this.#shortcut;
  }

  /**
   * Pressing the button (click, Enter, Space or Down) opens this menu's items,
   * anchored under it; pressing it again closes it. The menu is live: bind
   * its items' state, or fill it from its `onOpen`, and the open menu shows
   * the change. An icon-only tool button gets the renderer's corner caret; a
   * labeled one (a menubar's File, Help) draws no arrow.
   *
   * @example
   * ```wren
   * import "gui/toolkit" for Button, Menu
   * var order = Menu.new()
   * order.add(Menu.new("Bring to Front").onClick {|e| System.print("front") })
   * var button = Button.new().look("tool").icon("menu").tooltip("Order").menu(order)
   * System.print(button.getMenu().items().count) //> 1
   * ```
   *
   * @wren-type menu = Menu
   */
  menu(menu: Menu | null): this {
    if (menu === null) {
      // No menu: pressing opens nothing. The press and key handlers stay
      // wired (inert) for a later menu.
      if (this.#menu === null) return this;
      this.#close();
      this.#menu = null;
      if (this.#rows === null) this.semantics({ hasPopup: undefined, expanded: undefined });
      return this;
    }
    this.#menu = menu;
    if (!this.#popupWired) this.#wirePopup();
    else this.semantics({ hasPopup: "menu", expanded: this.#open });
    return this;
  }

  #popupWired = false;

  #wirePopup(): void {
    this.#popupWired = true;
    this.semantics({ hasPopup: "menu", expanded: false });
    this.onClick((event) => void this.#toggle(event.bounds));
    this.onKeyStroke((key) => {
      if (key.kind !== "down" || key.key !== "ArrowDown" || this.#open) return;
      if (key.shift || key.ctrl || key.alt || key.meta) return;
      void this.#toggle(this.measure());
      return { type: "consume" };
    });
    this.own(() => {
      this.#close();
    });
  }

  /** The menu the button opens, or null. */
  getMenu(): Menu | null {
    return this.#menu;
  }

  /** A LABELED menu button that picks a value ("Run: Form1", a
   *  configuration): the renderer draws a caret after the label, in right
   *  padding this reserves. Pair with `.menu(…)`. An icon-only menu button
   *  needs no call (its corner caret is automatic), and a menubar item
   *  (File, Help) stays without one. `dropdown(false)` takes it back off,
   *  restoring the right padding the button had before. */
  dropdown(on = true): this {
    if (on) {
      this.#padBeforeDropdown ??= { value: this.state.layout.paddingRight };
      return this.paint({ menuCaret: "trailing" }).padR(MENU_CARET_TRAILING.padRight);
    }
    const before = this.#padBeforeDropdown;
    this.#padBeforeDropdown = undefined;
    this.paint({ menuCaret: undefined });
    return before ? this.layout({ paddingRight: before.value }) : this;
  }

  /** Whether the button draws a caret after its label (`dropdown`). */
  isDropdown(): boolean {
    return this.state.paint.menuCaret === "trailing";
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

  #menuIsOpen(): boolean {
    return this.#open;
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
    if (request !== this.#request || !this.#menuIsOpen()) return;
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
    const label = this.#tooltipText ?? this.state.semantics.label ?? this.getText();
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

  /** Sets the button's font; when omitted, its look supplies the font.
   * @wren-design
   * @wren-default auto
   */
  override font(value: Font | string): this {
    return super.font(value);
  }

  /** The authored font, or the current button look's font. */
  override getFont(): Font {
    const font = super.getFont();
    const size =
      this.state.paint.typography?.size ??
      recipeDefaults(this.state.paint.recipe)?.paint.typography?.size;
    return typeof size === "number" ? font.withSize(size) : font;
  }

  /** Where the caption sits between the top and bottom ("middle" where none
   *  was set: a push button centres its caption). */
  override getVerticalAlignment(): "top" | "middle" | "bottom" {
    return this.state.layout.verticalAlignment ?? "middle";
  }

  /** Sets what the button does in a form: "button" (nothing more), "submit" or "reset". */
  type(value: "button" | "submit" | "reset"): this {
    return this.control({ buttonType: value });
  }

  /** What the button does in a form: "button", "submit" or "reset". */
  getType(): "button" | "submit" | "reset" {
    return this.state.control.buttonType ?? "button";
  }

  /** Gives the button the tinted face of a secondary action. */
  tint(): this {
    return this.paint({ recipe: "tint-button" });
  }

  /** Adds a primary/default action or mobile sizing to the standard face.
   *  `primary` gives the accent face and registers the window's Enter action;
   *  focused buttons and multiline editors keep their own Enter behavior.
   *  Chain `defaultButton(false)` for the accent face alone. */
  dialog(opts: DialogButtonOptions = {}): this {
    if (opts.primary !== undefined) this.defaultButton(opts.primary);
    if (opts.primary) {
      this.paintBackground(accentColor(0.18))
        .border(accentColor(0.7))
        .paintForeground(accentColor(0.95))
        .paintState(
          "hover",
          new Style()
            .background(accentColor(0.28))
            .border(accentColor(0.7))
            .foreground(accentColor(0.95)),
        )
        .paintState(
          "pressed",
          new Style()
            .background(accentColor(0.28))
            .border(accentColor(0.7))
            .foreground(accentColor(0.95)),
        );
    }
    if (opts.mobile) {
      const { layout, paint } = MOBILE_CONTROL_DEFAULTS.dialogButton;
      this.flex("1 1 auto")
        .minW(0)
        .size(paint.typography.size)
        .padY(layout.padding.top)
        .padX(layout.padding.left)
        .minH(layout.minHeight.value);
    }
    return this;
  }
}
