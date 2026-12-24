// Retained system backdrop for the full-screen saver takeover: a black sheet
// over the whole desktop that fades in while a saver runs and takes the
// pointer then, so a click dismisses the saver instead of reaching a window.

import { Color } from "../../../std/color.ts";
import { Z_LAYERS } from "../../../platform/z-bands.ts";
import { Widget } from "./widget.ts";

/** The black backdrop behind a running screensaver. */
export class ScreensaverBackdrop extends Widget {
  constructor() {
    super("box");
    this.fixed()
      .inset(0)
      .layout({ zIndex: Z_LAYERS.saver })
      .paintBackground(Color.black)
      .motion(["opacity"], 200, "ease")
      .showing(false);
  }

  /** Shows it (a saver is running) or hides it. */
  showing(on: boolean): this {
    this.#showing = on;
    return this.opacity(on ? 1 : 0).pointerEvents(on ? "auto" : "none");
  }

  /** Whether it shows (a saver is running). */
  isShowing(): boolean {
    return this.#showing;
  }

  #showing = false;
}
