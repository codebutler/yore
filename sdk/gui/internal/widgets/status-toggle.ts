// Retained StatusToggle widget (#950).

import { Style } from "../style.ts";
import { Button } from "./button.ts";
import { Icon } from "./icon.ts";
import { accentColor, foregroundColor, transparentColor } from "./widget.ts";
import { Listeners } from "../listeners.ts";

/** What a status-bar toggle shows: its glyph (and, optionally, another while
 *  it is off) and the tooltip for each state, which says what a click does. */
export interface StatusToggleLook {
  /** The glyph while the toggle is on (and while it is off, without `offIcon`). */
  readonly icon: string;
  /** The glyph while the toggle is off. */
  readonly offIcon?: string;
  /** The tooltip while it is on ("Hide sidebar"). */
  readonly tipOn: string;
  /** The tooltip while it is off ("Show sidebar"). */
  readonly tipOff: string;
}

/**
 * A small icon toggle for a status bar — show or hide a sidebar, mute. A
 * click flips it and reports the new state through `onToggle`; `pressed`
 * (or `bindPressed`) sets it from the app's own state.
 *
 * @example
 * ```wren
 * import "gui/bars" for StatusToggle
 * var sidebar = StatusToggle.new({"icon": "sidebar", "tipOn": "Hide sidebar", "tipOff": "Show sidebar"})
 * sidebar.pressed = true
 * System.print(sidebar.pressed) //> true
 * ```
 *
 * @example
 * ```ts
 * import { StatusToggle } from "../../sdk/gui/toolkit.ts";
 * import { signal } from "../../sdk/std/signal.ts";
 * const shown = signal(true);
 * const toggle = new StatusToggle({ icon: "sidebar", tipOn: "Hide sidebar", tipOff: "Show sidebar" })
 *   .bindPressed(shown)
 *   .onToggle((on) => shown.set(on));
 * ```
 *
 * @wren-control icon=square-dashed-cursor size=22x18 min=16x14 omit=text,defaultButton,cancelButton event=Toggle
 * @wren-category Bars
 */
export class StatusToggle extends Button {
  #look: StatusToggleLook;
  #icon: Icon;
  readonly #handlers = new Listeners<(on: boolean) => void>();

  /** Makes a toggle, off, with its glyphs and tooltips (a sidebar's, when none are given). */
  constructor(look: StatusToggleLook = { icon: "sidebar", tipOn: "Hide", tipOff: "Show" }) {
    super();
    this.look("ghost");
    this.#look = look;
    this.#icon = new Icon(look.offIcon ?? look.icon).w(15).h(15);
    this.inlineFlex()
      .justify("center")
      .flexNone()
      .padY(1)
      .padX(3)
      .noBorder()
      .paintBackground(transparentColor())
      .paintForeground(foregroundColor(0.5))
      .paintState("hover", new Style().foreground(foregroundColor(0.85)))
      .paintState("selected", new Style().foreground(accentColor()))
      .onClick(() => {
        const on = !this.isPressed();
        this.pressed(on);
        for (const handler of this.#handlers.values()) handler(on);
      })
      .child(this.#icon);
    this.pressed(false);
  }

  /** Turns the toggle on or off (its glyph and tooltip follow). */
  override pressed(on = true): this {
    super.pressed(on);
    const look = this.#look;
    this.#icon.name(on ? look.icon : (look.offIcon ?? look.icon));
    const tip = on ? look.tipOn : look.tipOff;
    return this.tooltip(tip).semantics({ label: tip });
  }

  /**
   * Runs when a click flips the toggle, with its new state.
   *
   * @wren-design
   */
  onToggle(handler: (on: boolean) => void): this {
    this.#handlers.add(handler);
    return this;
  }
}
