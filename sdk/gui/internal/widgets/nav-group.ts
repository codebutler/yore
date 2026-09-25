// Retained NavGroup widget (#950).

import type { ReadSignal } from "../../../std/signal.ts";
import { Box } from "./box.ts";
import { Icon } from "./icon.ts";
import { ToolButton } from "./tool-button.ts";

export interface NavGroupAction {
  readonly onClick: () => void;
  readonly tooltip: string;
  readonly enabled?: ReadSignal<boolean> | (() => boolean);
  readonly icon?: string;
}

export interface NavGroupOptions {
  readonly back: NavGroupAction;
  readonly forward: NavGroupAction;
  readonly home?: NavGroupAction;
  readonly variant?: "bordered" | "icon";
  readonly gap?: number;
}

/** Back/forward/home toolbar cluster composed solely from retained buttons. */
export class NavGroup extends Box {
  readonly backBtn: ToolButton;
  readonly forwardBtn: ToolButton;
  readonly homeBtn: ToolButton | null;

  constructor(opts: NavGroupOptions) {
    super();
    this.flexRow()
      .items("center")
      .gap(opts.gap ?? 4);
    const variant = opts.variant ?? "bordered";
    this.backBtn = this.#button(opts.back, "arrow-left", variant);
    this.forwardBtn = this.#button(opts.forward, "arrow-right", variant);
    this.homeBtn = opts.home ? this.#button(opts.home, "home", variant) : null;
    this.child(this.backBtn).child(this.forwardBtn);
    if (this.homeBtn) this.child(this.homeBtn);
  }

  #button(action: NavGroupAction, defaultIcon: string, variant: "bordered" | "icon"): ToolButton {
    const icon = action.icon ?? defaultIcon;
    const button = new ToolButton()
      .tooltip(action.tooltip)
      .ariaLabel(action.tooltip)
      .onClick(action.onClick);
    if (variant === "icon") button.icon(icon);
    else button.child(new Icon(icon));
    if (action.enabled) {
      const enabled = action.enabled;
      const read = typeof enabled === "function" ? enabled : () => enabled.get();
      button.bindDisabled({ get: () => !read() });
    }
    return button;
  }
}
