// Retained system label for the native desktop-icon shell.

import { Widget } from "./widget.ts";

export class DesktopIconLabel extends Widget {
  constructor(text: string) {
    super("box");
    this.maxW(88).align("center").lineHeight(1.1).wordBreak("break-word").text(text);
  }
}
