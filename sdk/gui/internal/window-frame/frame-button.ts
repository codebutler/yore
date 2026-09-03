import { Widget } from "../legacy/widget.ts";
import { adoptWhenRooted } from "./support.ts";

const BUTTON_TAG: Record<"close" | "min" | "max" | "collapse", string> = {
  close: "yore-close",
  min: "yore-minimize",
  max: "yore-maximize",
  collapse: "yore-collapse",
};

/** Titlebar/window-control square used by WindowSurface's native frame. */
export class WinButton extends Widget {
  constructor(kind: "close" | "min" | "max" | "collapse", size: number, frameCss: string) {
    super(BUTTON_TAG[kind]);
    this.w(size).h(size);
    this.border("rgb(var(--c-fg) / 0.7)");
    this.bg("var(--bg-button)");
    this.color("rgb(var(--c-fg) / 0.7)");
    this.disposers.push(adoptWhenRooted(this.node, frameCss));
  }
}
