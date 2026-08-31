// Retained system backdrop for the full-screen saver takeover. The renderer
// owns its compatibility identity for the existing saver stylesheet.

import { RWidget } from "./widget.ts";

export class RScreensaverBackdrop extends RWidget {
  constructor() {
    super("screensaver-backdrop");
  }
}
