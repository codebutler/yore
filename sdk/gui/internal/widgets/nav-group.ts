// Retained NavGroup widget (#950).

import { effect, type ReadSignal } from "../../../std/signal.ts";
import { Box } from "./box.ts";
import { Icon } from "./icon.ts";
import { ToolButton } from "./tool-button.ts";

/** One button of the cluster: its tooltip and, optionally, another glyph. */
export interface NavGroupButton {
  /** The tooltip and accessible name ("Back (Alt+←)"). */
  readonly tooltip: string;
  /** The glyph, instead of the default arrow or house. */
  readonly icon?: string;
}

/** Which buttons the cluster has and how it is drawn. */
export interface NavGroupOptions {
  /** The Back button (default: an arrow left, "Back"). */
  readonly back?: NavGroupButton;
  /** The Forward button (default: an arrow right, "Forward"). */
  readonly forward?: NavGroupButton;
  /** A Home button, when there is one. */
  readonly home?: NavGroupButton;
  /** "bordered" (the default) or "icon", for an all-icon toolbar. */
  readonly variant?: "bordered" | "icon";
  /** The gap between the buttons in pixels (4 by default). */
  readonly gap?: number;
}

/**
 * The back/forward (and home) cluster of a browsing toolbar. Its buttons
 * report `onBack`, `onForward` and `onHome`; `backEnabled` and
 * `forwardEnabled` grey them out when there is nowhere to go.
 *
 * @example
 * ```wren
 * import "gui/toolkit" for NavGroup
 * var nav = NavGroup.new({"home": {"tooltip": "Home"}})
 * nav.backEnabled = false
 * nav.onForward {|e| System.print("forward") }
 * System.print(nav.backEnabled) //> false
 * ```
 *
 * @wren-control icon=arrow-left size=80x24 min=40x18 event=Back
 * @wren-category Bars
 */
export class NavGroup extends Box {
  /** The Back button. */
  readonly backBtn: ToolButton;
  /** The Forward button. */
  readonly forwardBtn: ToolButton;
  /** The Home button, or null. */
  readonly homeBtn: ToolButton | null;

  /** Makes the cluster. */
  constructor(opts: NavGroupOptions = {}) {
    super();
    this.flexRow()
      .items("center")
      .gap(opts.gap ?? 4);
    const variant = opts.variant ?? "bordered";
    this.backBtn = this.#button(opts.back ?? { tooltip: "Back" }, "arrow-left", variant);
    this.forwardBtn = this.#button(opts.forward ?? { tooltip: "Forward" }, "arrow-right", variant);
    this.homeBtn = opts.home ? this.#button(opts.home, "home", variant) : null;
    this.child(this.backBtn).child(this.forwardBtn);
    if (this.homeBtn) this.child(this.homeBtn);
  }

  /**
   * Runs when Back is pressed.
   *
   * @wren-design
   */
  onBack(handler: () => void): this {
    this.backBtn.onClick(() => handler());
    return this;
  }

  /**
   * Runs when Forward is pressed.
   *
   * @wren-design
   */
  onForward(handler: () => void): this {
    this.forwardBtn.onClick(() => handler());
    return this;
  }

  /**
   * Runs when Home is pressed (a cluster made with a Home button).
   *
   * @wren-design
   */
  onHome(handler: () => void): this {
    this.homeBtn?.onClick(() => handler());
    return this;
  }

  /** Enables or greys out Back. */
  backEnabled(on = true): this {
    this.backBtn.enabled(on);
    return this;
  }

  /** Whether Back is enabled. */
  isBackEnabled(): boolean {
    return this.backBtn.isEnabled();
  }

  /** `backEnabled()` that follows a signal. */
  bindBackEnabled(value: ReadSignal<boolean>): this {
    return this.own(effect(() => this.backEnabled(value.get())));
  }

  /** Enables or greys out Forward. */
  forwardEnabled(on = true): this {
    this.forwardBtn.enabled(on);
    return this;
  }

  /** Whether Forward is enabled. */
  isForwardEnabled(): boolean {
    return this.forwardBtn.isEnabled();
  }

  /** `forwardEnabled()` that follows a signal. */
  bindForwardEnabled(value: ReadSignal<boolean>): this {
    return this.own(effect(() => this.forwardEnabled(value.get())));
  }

  #button(action: NavGroupButton, defaultIcon: string, variant: "bordered" | "icon"): ToolButton {
    const icon = action.icon ?? defaultIcon;
    const button = new ToolButton().tooltip(action.tooltip).ariaLabel(action.tooltip);
    if (variant === "icon") button.icon(icon);
    else button.child(new Icon(icon));
    return button;
  }
}
