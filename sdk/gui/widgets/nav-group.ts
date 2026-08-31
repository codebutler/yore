// Retained NavGroup widget (#950).

import type { ReadSignal } from "../reactive.ts";
import { RBox } from "./box.ts";
import { RIcon } from "./icon.ts";
import { RToolButton } from "./tool-button.ts";

export interface RNavGroupAction {
  readonly onClick: () => void;
  readonly tooltip: string;
  readonly enabled?: ReadSignal<boolean> | (() => boolean);
  readonly icon?: string;
}

export interface RNavGroupOptions {
  readonly back: RNavGroupAction;
  readonly forward: RNavGroupAction;
  readonly home?: RNavGroupAction;
  readonly variant?: "bordered" | "icon";
  readonly gap?: number;
}

/** Back/forward/home toolbar cluster composed solely from retained buttons. */
export class RNavGroup extends RBox {
  readonly backBtn: RToolButton;
  readonly forwardBtn: RToolButton;
  readonly homeBtn: RToolButton | null;

  constructor(opts: RNavGroupOptions) {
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

  #button(action: RNavGroupAction, defaultIcon: string, variant: "bordered" | "icon"): RToolButton {
    const icon = action.icon ?? defaultIcon;
    const button = new RToolButton()
      .tooltip(action.tooltip)
      .ariaLabel(action.tooltip)
      .onClick(action.onClick);
    if (variant === "icon") button.icon(icon);
    else button.child(new RIcon(icon));
    if (action.enabled) {
      const enabled = action.enabled;
      const read = typeof enabled === "function" ? enabled : () => enabled.get();
      button.bindDisabled({ get: () => !read() });
    }
    return button;
  }
}
