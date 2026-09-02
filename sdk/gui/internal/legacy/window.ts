import type { KeyInfo, WindowChrome } from "../../window-chrome.ts";
import { Widget } from "./widget.ts";

/** Legacy DOM-backed application window. */
export class Window extends Widget {
  constructor(private chrome: WindowChrome) {
    super("div");
    this.flexCol().boxBorder();
    (chrome.root as Widget).child(this);
  }
  title(t: string): this {
    this.chrome.setTitle(t);
    return this;
  }
  onKey(handler: (e: KeyInfo) => boolean | void): this {
    this.chrome.onKey(handler);
    return this;
  }
}
