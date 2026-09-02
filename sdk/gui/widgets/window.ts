// Retained Window widget (#950).

import type { WindowChrome } from "../window-chrome.ts";
import { Widget } from "./widget.ts";

export class Window extends Widget {
  constructor(private readonly chrome: WindowChrome) {
    super("application-window", "window");
    this.flexCol();
  }

  title(value: string): this {
    this.chrome.setTitle(value);
    return this;
  }

  paperSkin(): this {
    return this.paint({ recipe: "paper-window" });
  }

  onKey(handler: Parameters<WindowChrome["onKey"]>[0]): this {
    this.chrome.onKey(handler);
    return this;
  }
}
