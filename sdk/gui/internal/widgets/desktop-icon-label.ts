// Retained system label for the native desktop-icon shell. Its compatibility
// role is renderer-owned so rename behavior can find it without a node handoff.

import { Widget } from "./widget.ts";

export class DesktopIconLabel extends Widget {
  constructor(text: string) {
    super("desktop-icon-label");
    this.maxW(88).align("center").lineHeight(1.1).wordBreak("break-word").text(text);
  }
}
