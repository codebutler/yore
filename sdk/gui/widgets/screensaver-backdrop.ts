// Retained system backdrop for the full-screen saver takeover. The renderer
// owns its compatibility identity for the existing saver stylesheet.

import { Widget } from "./widget.ts";

export class ScreensaverBackdrop extends Widget {
  constructor() {
    super("screensaver-backdrop");
  }
}
