import { Widget } from "../legacy/widget.ts";

/** Native body host that can hold semantic widgets and raw compatibility nodes. */
export class WindowBodyContent extends Widget {
  constructor() {
    super("div");
    this.set("display", "contents");
  }

  appendNative(node: unknown): void {
    this.node.appendChild(node as Node);
  }

  mountIn(root: ShadowRoot): void {
    root.appendChild(this.node);
  }
}
